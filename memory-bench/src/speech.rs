//! The speech phase: load the tier's speech model as the app does, then
//! transcribe a recording in the segments the live pipeline's voice detection
//! cuts, one segment at a time, while sampling this process's memory.

use std::path::Path;
use std::time::Instant;

use anyhow::{anyhow, Context, Result};
use serde::Serialize;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::acceleration::{whisper_context_acceleration_for, WhisperCompiledBackend};
use crate::audio::HardwareProfile;
use crate::memory::{self, Reading, Sampler};
use crate::parakeet_model::ParakeetModel;
use crate::tiers::Speech;
use crate::vad::ContinuousVadProcessor;

/// `VAD_REDEMPTION_TIME_MS` in `audio/pipeline.rs` (the live path).
const LIVE_VAD_REDEMPTION_MS: u32 = 500;
/// The pipeline drops segments shorter than this many samples (`send_segment`).
const MIN_SEGMENT_SAMPLES: usize = 800;
const SAMPLE_RATE: u32 = 16_000;
/// Audio handed to voice detection at a time, as a capture callback would.
const FEED_SAMPLES: usize = 1_600;

enum Engine {
    Whisper { ctx: WhisperContext, beam_size: i32, temperature: f32 },
    Parakeet(ParakeetModel),
}

impl Engine {
    fn load(speech: Speech, models: &Path) -> Result<Self> {
        match speech {
            Speech::Whisper(name) => {
                let path = models.join(format!("ggml-{name}.bin"));
                // As `WhisperEngine::load_model`.
                let hardware = HardwareProfile::detect();
                let config = hardware.get_whisper_config();
                let acceleration = whisper_context_acceleration_for(
                    WhisperCompiledBackend::current(),
                    hardware.gpu_type,
                    hardware.performance_tier,
                );
                let params = WhisperContextParameters {
                    use_gpu: acceleration.use_gpu,
                    gpu_device: acceleration.gpu_device,
                    flash_attn: acceleration.flash_attn,
                    ..Default::default()
                };
                let ctx = WhisperContext::new_with_params(&path.to_string_lossy(), params)
                    .map_err(|e| anyhow!("could not load {}: {e}", path.display()))?;
                Ok(Engine::Whisper {
                    ctx,
                    beam_size: config.beam_size as i32,
                    temperature: config.temperature,
                })
            }
            Speech::Parakeet(name) => {
                let dir = models.join(name);
                // As `ParakeetEngine::load_model` for an int8 model.
                let model = ParakeetModel::new(&dir, true)
                    .map_err(|e| anyhow!("could not load {}: {e}", dir.display()))?;
                Ok(Engine::Parakeet(model))
            }
        }
    }

    fn transcribe(&mut self, samples: Vec<f32>) -> Result<String> {
        match self {
            Engine::Whisper { ctx, beam_size, temperature } => {
                // The parameters of `transcribe_audio_with_confidence`, with no
                // custom vocabulary and automatic language.
                let mut params = FullParams::new(SamplingStrategy::BeamSearch {
                    beam_size: *beam_size,
                    patience: 1.0,
                });
                params.set_language(None);
                params.set_translate(false);
                params.set_no_timestamps(true);
                params.set_token_timestamps(true);
                params.set_print_special(false);
                params.set_print_progress(false);
                params.set_print_realtime(false);
                params.set_print_timestamps(false);
                params.set_suppress_blank(true);
                params.set_suppress_non_speech_tokens(true);
                params.set_temperature(*temperature);
                params.set_max_initial_ts(1.0);
                params.set_entropy_thold(2.4);
                params.set_logprob_thold(-1.0);
                params.set_no_speech_thold(0.55);
                params.set_max_len(200);
                params.set_single_segment(false);
                // A new state for every segment, as the app makes.
                let mut state = ctx.create_state()?;
                state.full(params, &samples)?;
                let mut text = String::new();
                for i in 0..state.full_n_segments()? {
                    if let Ok(part) = state.full_get_segment_text_lossy(i) {
                        text.push_str(part.trim());
                        text.push(' ');
                    }
                }
                Ok(text.trim().to_string())
            }
            Engine::Parakeet(model) => Ok(model
                .transcribe_samples(samples)
                .map_err(|e| anyhow!("Parakeet transcription failed: {e}"))?
                .text),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct SpeechResult {
    pub model: String,
    pub audio_minutes: f64,
    pub segments: usize,
    pub mean_segment_seconds: f64,
    pub longest_segment_seconds: f64,
    pub words: usize,
    pub load_seconds: f64,
    pub transcribe_seconds: f64,
    /// This process before the model was loaded.
    pub before: Reading,
    /// Highest reading while loading and transcribing.
    pub peak: Reading,
    /// What the model and transcription added (`peak - before`).
    pub added: Reading,
    /// This process after the model was dropped.
    pub after_unload: Reading,
    #[serde(skip)]
    pub transcript: String,
}

fn speech_name(speech: Speech) -> String {
    match speech {
        Speech::Whisper(name) => format!("Whisper {name}"),
        Speech::Parakeet(name) => name.to_string(),
    }
}

/// Reads a 16 kHz mono WAV file a piece at a time, as audio arrives while
/// recording, so the whole file is never held in memory.
pub fn run(speech: Speech, models: &Path, audio: &Path) -> Result<SpeechResult> {
    let mut reader =
        hound::WavReader::open(audio).with_context(|| format!("could not open {}", audio.display()))?;
    let spec = reader.spec();
    if spec.sample_rate != SAMPLE_RATE || spec.channels != 1 {
        anyhow::bail!(
            "{} must be 16 kHz mono (it is {} Hz, {} channels)",
            audio.display(),
            spec.sample_rate,
            spec.channels
        );
    }
    let total_samples = reader.duration() as usize;

    // Voice detection runs during every recording, so it counts as "before".
    let mut vad = ContinuousVadProcessor::new(SAMPLE_RATE, LIVE_VAD_REDEMPTION_MS)?;
    let pid = std::process::id();
    let before = memory::read(pid).unwrap_or_default();
    let sampler = Sampler::start(vec![pid]);

    let started = Instant::now();
    let mut engine = Engine::load(speech, models)?;
    let load_seconds = started.elapsed().as_secs_f64();

    let mut transcript = String::new();
    let mut segments = 0usize;
    let mut segment_samples = 0usize;
    let mut longest_samples = 0usize;
    let mut piece = Vec::with_capacity(FEED_SAMPLES);
    let started = Instant::now();
    let mut handle = |found: Vec<crate::vad::SpeechSegment>, engine: &mut Engine| -> Result<()> {
        for segment in found {
            if segment.samples.len() < MIN_SEGMENT_SAMPLES {
                continue;
            }
            segments += 1;
            segment_samples += segment.samples.len();
            longest_samples = longest_samples.max(segment.samples.len());
            let text = engine.transcribe(segment.samples)?;
            if !text.is_empty() {
                transcript.push_str(&text);
                transcript.push('\n');
            }
            if segments % 50 == 0 {
                eprintln!("  {segments} segments transcribed");
            }
        }
        Ok(())
    };

    match spec.sample_format {
        hound::SampleFormat::Int => {
            let scale = (1i64 << (spec.bits_per_sample - 1)) as f32;
            for sample in reader.samples::<i32>() {
                piece.push(sample? as f32 / scale);
                if piece.len() == FEED_SAMPLES {
                    handle(vad.process_audio(&piece)?, &mut engine)?;
                    piece.clear();
                }
            }
        }
        hound::SampleFormat::Float => {
            for sample in reader.samples::<f32>() {
                piece.push(sample?);
                if piece.len() == FEED_SAMPLES {
                    handle(vad.process_audio(&piece)?, &mut engine)?;
                    piece.clear();
                }
            }
        }
    }
    if !piece.is_empty() {
        handle(vad.process_audio(&piece)?, &mut engine)?;
    }
    handle(vad.flush()?, &mut engine)?;
    let transcribe_seconds = started.elapsed().as_secs_f64();

    let peak = sampler.stop();
    drop(engine);
    std::thread::sleep(std::time::Duration::from_millis(500));
    let after_unload = memory::read(pid).unwrap_or_default();

    let words = transcript.split_whitespace().count();
    Ok(SpeechResult {
        model: speech_name(speech),
        audio_minutes: total_samples as f64 / SAMPLE_RATE as f64 / 60.0,
        segments,
        mean_segment_seconds: segment_samples as f64 / segments.max(1) as f64 / SAMPLE_RATE as f64,
        longest_segment_seconds: longest_samples as f64 / SAMPLE_RATE as f64,
        words,
        load_seconds,
        transcribe_seconds,
        before,
        added: peak.minus(before),
        peak,
        after_unload,
        transcript,
    })
}
