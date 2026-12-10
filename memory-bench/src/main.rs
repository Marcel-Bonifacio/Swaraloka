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
//!   memory-bench run --tier lite|standard|max|all --models DIR --helper PATH
//!                    (--audio FILE.wav | --transcript FILE.txt) [--out DIR]
//!   memory-bench gate --results DIR [--baseline FILE] [--tiers lite,standard,max]
//!                     [--app-allowance-mb 300] [--tolerance-percent 10]
//!                     [--update-baseline]

#![allow(dead_code)]

#[path = "../../frontend/src-tauri/src/audio/hardware_detector.rs"]
mod hardware_detector;
#[path = "../../frontend/src-tauri/src/audio/vad.rs"]
mod vad;
#[path = "../../frontend/src-tauri/src/whisper_engine/acceleration.rs"]
mod acceleration;
#[path = "../../frontend/src-tauri/src/parakeet_engine/model.rs"]
mod parakeet_model;

mod gate;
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
        Some("run") if arg(&args, "--tier").as_deref() == Some("all") => run_all(&args),
        Some("run") => run(&args),
        Some("gate") => run_gate(&args),
        _ => Err(anyhow!(
            "usage: memory-bench script [--minutes N] | memory-bench run --tier lite|standard|max|all --models DIR --helper PATH (--audio WAV | --transcript TXT) [--out DIR] | memory-bench gate --results DIR [--baseline FILE] [--tiers T,T] [--app-allowance-mb N] [--tolerance-percent P] [--update-baseline]"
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

/// Runs every tier, each in a process of its own so one tier's leftover
/// memory does not count against the next.
fn run_all(args: &[String]) -> Result<()> {
    let exe = std::env::current_exe()?;
    for tier in tiers::TIERS {
        let tier_args: Vec<String> = args
            .iter()
            .enumerate()
            .map(|(i, a)| {
                if i > 0 && args[i - 1] == "--tier" {
                    tier.name.to_string()
                } else {
                    a.clone()
                }
            })
            .collect();
        let status = std::process::Command::new(&exe).args(&tier_args).status()?;
        if !status.success() {
            return Err(anyhow!("the {} tier failed", tier.name));
        }
    }
    Ok(())
}

/// Today's date as YYYY-MM-DD (UTC), for the baseline.
fn today() -> String {
    let days = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() / 86_400)
        .unwrap_or(0) as i64;
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

fn run_gate(args: &[String]) -> Result<()> {
    let results_dir = PathBuf::from(arg(args, "--results").context("--results is required")?);
    let baseline_path = PathBuf::from(
        arg(args, "--baseline").unwrap_or_else(|| concat!(env!("CARGO_MANIFEST_DIR"), "/baseline.json").into()),
    );
    let tier_list = arg(args, "--tiers").unwrap_or_else(|| "lite,standard,max".into());
    let tier_names: Vec<&str> = tier_list.split(',').map(str::trim).collect();
    for name in &tier_names {
        tiers::by_name(name).ok_or_else(|| anyhow!("unknown tier {name}"))?;
    }
    let options = gate::Options {
        app_allowance_mb: arg(args, "--app-allowance-mb")
            .map(|v| v.parse())
            .transpose()?
            .unwrap_or(gate::DEFAULT_APP_ALLOWANCE_MB),
        tolerance_percent: arg(args, "--tolerance-percent")
            .map(|v| v.parse())
            .transpose()?
            .unwrap_or(gate::DEFAULT_TOLERANCE_PERCENT),
    };
    let results = gate::read_results(&results_dir, &tier_names)?;

    if args.iter().any(|a| a == "--update-baseline") {
        let baseline = gate::baseline_from(&results, today())?;
        std::fs::write(&baseline_path, serde_json::to_string_pretty(&baseline)? + "\n")?;
        println!("Baseline written to {}", baseline_path.display());
        return Ok(());
    }

    let baseline: Option<gate::Baseline> = match std::fs::read_to_string(&baseline_path) {
        Ok(text) => Some(serde_json::from_str(&text).with_context(|| format!("could not read {}", baseline_path.display()))?),
        Err(_) => {
            println!("No baseline at {}; checking the targets only.", baseline_path.display());
            None
        }
    };
    let (checks, note) = gate::evaluate(&results, baseline.as_ref(), &options);
    for check in &checks {
        println!("{}  {:<8} {}", if check.passed { "pass" } else { "FAIL" }, check.tier, check.what);
    }
    if let Some(note) = note {
        println!("{note}");
    }
    let failed = checks.iter().filter(|c| !c.passed).count();
    if failed > 0 {
        return Err(anyhow!("{failed} of {} memory checks failed", checks.len()));
    }
    println!("All {} memory checks passed.", checks.len());
    Ok(())
}
