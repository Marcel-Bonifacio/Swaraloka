use super::ffmpeg::find_ffmpeg_path; // Correct path to encode module
use super::AudioDevice;
use std::io::Write;
use std::sync::{Arc, OnceLock};
use std::{
    path::PathBuf,
    process::{Command, Stdio},
};
use log::{debug, error, info, warn};

pub struct AudioInput {
    pub data: Arc<Vec<f32>>,
    pub sample_rate: u32,
    pub channels: u16,
    pub device: Arc<AudioDevice>,
}

/// Codec for saved recordings. Opus speech at 32 kbps is about a sixth of the
/// size of the AAC at 192 kbps used before, at similar quality for meetings.
/// Both go in an MP4 file, so recordings keep the name `audio.mp4`, older AAC
/// recordings read as before, and checkpoints join without re-encoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordingCodec {
    Opus,
    Aac,
}

impl RecordingCodec {
    fn ffmpeg_args(self) -> &'static [&'static str] {
        match self {
            RecordingCodec::Opus => &["-c:a", "libopus", "-b:a", "32k"],
            RecordingCodec::Aac => &["-c:a", "aac", "-b:a", "192k", "-profile:a", "aac_low"],
        }
    }
}

static RECORDING_CODEC: OnceLock<RecordingCodec> = OnceLock::new();

/// Opus when the bundled FFmpeg has the libopus encoder, AAC otherwise. Asked
/// once per run, so every checkpoint of a recording uses the same codec.
pub fn recording_codec() -> RecordingCodec {
    *RECORDING_CODEC.get_or_init(|| {
        let Some(ffmpeg_path) = find_ffmpeg_path() else {
            return RecordingCodec::Aac;
        };
        let mut command = Command::new(ffmpeg_path);
        command
            .args(["-hide_banner", "-encoders"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let codec = match command.output() {
            Ok(output) if lists_libopus(&String::from_utf8_lossy(&output.stdout)) => {
                RecordingCodec::Opus
            }
            Ok(_) => RecordingCodec::Aac,
            Err(e) => {
                warn!("Could not list FFmpeg encoders ({}); saving recordings as AAC", e);
                RecordingCodec::Aac
            }
        };
        info!("Recordings are saved as {:?}", codec);
        codec
    })
}

/// True when `ffmpeg -encoders` output lists the libopus encoder.
fn lists_libopus(encoders: &str) -> bool {
    encoders
        .lines()
        .any(|line| line.split_whitespace().nth(1) == Some("libopus"))
}

pub fn encode_single_audio(
    data: &[u8],
    sample_rate: u32,
    channels: u16,
    output_path: &PathBuf,
) -> anyhow::Result<()> {
    debug!("Starting FFmpeg process for {} bytes of audio data", data.len());

    if data.is_empty() {
        return Err(anyhow::anyhow!("No audio data provided for encoding"));
    }

    let ffmpeg_path = find_ffmpeg_path().ok_or_else(|| {
        anyhow::anyhow!("FFmpeg not found. Please install FFmpeg to save recordings.")
    })?;

    debug!("Using FFmpeg at: {:?}", ffmpeg_path);

    let mut command = Command::new(ffmpeg_path);
    command
        .args([
            "-f",
            "f32le",
            "-ar",
            &sample_rate.to_string(),
            "-ac",
            &channels.to_string(),
            "-i",
            "pipe:0",
        ])
        .args(recording_codec().ffmpeg_args())
        .args([
            "-movflags",
            "+faststart", // Optimize for web streaming
            "-f",
            "mp4",
            output_path.to_str().unwrap(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // Hide console window on Windows to prevent CMD popup during recording
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    debug!("FFmpeg command: {:?}", command);

    #[allow(clippy::zombie_processes)]
    let mut ffmpeg = command.spawn().expect("Failed to spawn FFmpeg process");
    debug!("FFmpeg process spawned");
    let mut stdin = ffmpeg.stdin.take().expect("Failed to open stdin");

    stdin.write_all(data)?;

    debug!("Dropping stdin");
    drop(stdin);
    debug!("Waiting for FFmpeg process to exit");
    let output = ffmpeg.wait_with_output().unwrap();
    let status = output.status;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    debug!("FFmpeg process exited with status: {}", status);
    debug!("FFmpeg stdout: {}", stdout);
    debug!("FFmpeg stderr: {}", stderr);

    if !status.success() {
        error!("FFmpeg process failed with status: {}", status);
        error!("FFmpeg stderr: {}", stderr);
        return Err(anyhow::anyhow!(
            "FFmpeg process failed with status: {}",
            status
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_libopus_in_the_encoder_list() {
        let with = " A....D aac                  AAC (Advanced Audio Coding)\n A..X.D opus                 Opus\n A....D libopus              libopus Opus (codec opus)\n";
        let without = " A....D aac                  AAC (Advanced Audio Coding)\n A..X.D opus                 Opus\n";
        assert!(lists_libopus(with));
        assert!(!lists_libopus(without));
        assert!(!lists_libopus(""));
    }
}
