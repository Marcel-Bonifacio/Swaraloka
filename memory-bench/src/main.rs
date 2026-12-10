//! Measures the memory Swaraloka's speech and summary models use for one
//! meeting, per memory tier.
//!
//! - Speech: loads the tier's speech model the way the app does and transcribes
//!   a recording in the segments the live pipeline's voice detection cuts. The
//!   voice detection, hardware detection and Parakeet code are the app's own
//!   files; the Whisper calls are copied from `whisper_engine.rs`.
//! - Summary: runs the app's summary helper (`llama-helper`) with the requests
//!   the app sends for the tier.
//!
//! The app's window, web view and database are not included; see the memory
//! log the app writes for whole-app numbers.
//!
//! Usage:
//!   memory-bench script [--minutes 60]
//!   memory-bench run --tier lite|standard|max --models DIR --helper PATH
//!                    (--audio FILE.wav | --transcript FILE.txt) [--out DIR]

#![allow(dead_code)]

#[path = "../../frontend/src-tauri/src/audio/hardware_detector.rs"]
mod hardware_detector;
#[path = "../../frontend/src-tauri/src/audio/vad.rs"]
mod vad;
#[path = "../../frontend/src-tauri/src/whisper_engine/acceleration.rs"]
mod acceleration;
#[path = "../../frontend/src-tauri/src/parakeet_engine/model.rs"]
mod parakeet_model;

mod memory;
mod script;
mod speech;
mod summary;
mod tiers;

/// What the included app files import from `crate::audio`.
mod audio {
    pub use crate::hardware_detector::{GpuType, HardwareProfile, PerformanceTier};
}

use std::path::PathBuf;

use anyhow::{anyhow, Context, Result};
use serde::Serialize;

use memory::Reading;

/// The app checks that ONNX Runtime loaded on Windows; nothing to check here.
pub(crate) fn ensure_onnx_runtime_available() -> anyhow::Result<()> {
    Ok(())
}

/// Speaking rate used to turn minutes into words for `script`.
const WORDS_PER_MINUTE: usize = 150;

#[derive(Serialize)]
struct Report {
    tier: &'static str,
    target_mb: u32,
    machine: Machine,
    speech: Option<speech::SpeechResult>,
    summary: summary::SummaryResult,
    /// The larger of the two phases, which never run together in the app.
    peak_footprint_mb: Option<f64>,
    peak_resident_mb: f64,
}

#[derive(Serialize)]
struct Machine {
    os: &'static str,
    arch: &'static str,
    cpu: String,
    ram_gb: f64,
}

fn machine() -> Machine {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.refresh_cpu_all();
    Machine {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        cpu: sys
            .cpus()
            .first()
            .map(|c| c.brand().trim().to_string())
            .unwrap_or_default(),
        ram_gb: (sys.total_memory() as f64 / 1024f64.powi(3) * 10.0).round() / 10.0,
    }
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
}

fn mb(value: f64) -> String {
    format!("{value:.0} MB")
}

fn reading(r: Reading) -> String {
    match r.footprint_mb {
        Some(f) => format!("{} footprint, {} resident", mb(f), mb(r.resident_mb)),
        None => format!("{} resident", mb(r.resident_mb)),
    }
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("script") => {
            let minutes: usize = arg(&args, "--minutes")
                .map(|m| m.parse())
                .transpose()?
                .unwrap_or(60);
            print!("{}", script::meeting_text(minutes * WORDS_PER_MINUTE));
            Ok(())
        }
        Some("run") => run(&args),
        _ => Err(anyhow!(
            "usage: memory-bench script [--minutes N] | memory-bench run --tier T --models DIR --helper PATH (--audio WAV | --transcript TXT) [--out DIR]"
        )),
    }
}

fn run(args: &[String]) -> Result<()> {
    let tier_name = arg(args, "--tier").context("--tier is required")?;
    let tier = tiers::by_name(&tier_name).ok_or_else(|| anyhow!("unknown tier {tier_name}"))?;
    let models = PathBuf::from(arg(args, "--models").context("--models is required")?);
    let helper = PathBuf::from(arg(args, "--helper").context("--helper is required")?);
    let out = PathBuf::from(arg(args, "--out").unwrap_or_else(|| ".".into()));
    std::fs::create_dir_all(&out)?;

    let (speech, transcript) = match (arg(args, "--audio"), arg(args, "--transcript")) {
        (Some(audio), _) => {
            eprintln!("{}: transcribing {audio}", tier.name);
            let result = speech::run(tier.speech, &models, audio.as_ref())?;
            let transcript = result.transcript.clone();
            std::fs::write(out.join(format!("transcript-{}.txt", tier.name)), &transcript)?;
            (Some(result), transcript)
        }
        (None, Some(path)) => (None, std::fs::read_to_string(&path)?),
        (None, None) => return Err(anyhow!("give --audio or --transcript")),
    };

    eprintln!("{}: summarizing with {}", tier.name, tier.summary_file);
    let summary = summary::run(&tier, &models, &helper, &transcript, &out)?;

    let speech_peak = speech.as_ref().map(|s| s.peak).unwrap_or_default();
    let report = Report {
        tier: tier.name,
        target_mb: tier.ceiling_mb,
        machine: machine(),
        peak_footprint_mb: match (speech_peak.footprint_mb, summary.peak.footprint_mb) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        },
        peak_resident_mb: speech_peak.resident_mb.max(summary.peak.resident_mb),
        speech,
        summary,
    };
    let json_path = out.join(format!("memory-{}.json", tier.name));
    std::fs::write(&json_path, serde_json::to_string_pretty(&report)?)?;

    println!("Tier {} (target {})", report.tier, mb(report.target_mb as f64));
    if let Some(s) = &report.speech {
        println!(
            "  Speech  {}: {:.0} min of audio, {} segments (mean {:.1} s, longest {:.1} s), {} words, loaded in {:.1} s, transcribed in {:.0} s",
            s.model, s.audio_minutes, s.segments, s.mean_segment_seconds, s.longest_segment_seconds,
            s.words, s.load_seconds, s.transcribe_seconds
        );
        println!("          peak {}", reading(s.peak));
        println!("          model and transcription added {}", reading(s.added));
        println!("          after unloading {}", reading(s.after_unload));
    }
    let m = &report.summary;
    println!(
        "  Summary {}: {} transcript tokens, {} chunks, {} requests, largest prompt {} tokens, {:.0} s",
        m.model, m.transcript_tokens, m.chunks, m.requests, m.largest_prompt_tokens, m.seconds
    );
    println!("          helper peak {}", reading(m.helper_peak));
    println!("          with this process {}", reading(m.peak));
    println!(
        "  Highest of the two phases: {} resident{}",
        mb(report.peak_resident_mb),
        report
            .peak_footprint_mb
            .map(|f| format!(", {} footprint", mb(f)))
            .unwrap_or_default()
    );
    println!("  Written to {}", json_path.display());
    Ok(())
}
