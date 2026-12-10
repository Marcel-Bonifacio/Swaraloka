//! The memory gate: reads `memory-<tier>.json` results and fails when a tier
//! goes over its target, or uses noticeably more than the recorded baseline
//! from the same machine.
//!
//! The benchmark leaves out the app's own process (window bridge, database,
//! audio capture), so a tier passes only if its highest phase plus
//! `app_allowance_mb` fits the target.

use std::path::Path;

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Room kept for the app's own process, in MB. An estimate until the memory
/// log reports real numbers.
pub const DEFAULT_APP_ALLOWANCE_MB: f64 = 300.0;
/// How much a phase may grow over the baseline before the gate fails.
pub const DEFAULT_TOLERANCE_PERCENT: f64 = 10.0;

/// The figures the gate uses from one tier's results.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TierFigures {
    pub target_mb: f64,
    /// Highest resident memory of the speech phase.
    pub speech_mb: f64,
    /// Highest resident memory of the summary phase (helper and the
    /// benchmark process together).
    pub summary_mb: f64,
}

impl TierFigures {
    pub fn peak_mb(&self) -> f64 {
        self.speech_mb.max(self.summary_mb)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Machine {
    pub os: String,
    pub arch: String,
    pub cpu: String,
    pub ram_gb: f64,
}

/// Results of one tier as `memory-bench run` writes them.
#[derive(Debug, Clone, PartialEq)]
pub struct TierResult {
    pub tier: String,
    pub machine: Machine,
    pub figures: TierFigures,
}

/// The recorded results the gate compares against, kept in the repository.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Baseline {
    pub machine: Machine,
    /// When it was measured (YYYY-MM-DD).
    pub measured: String,
    pub tiers: std::collections::BTreeMap<String, TierFigures>,
}

pub fn parse_result(json: &Value) -> Result<TierResult> {
    let num = |v: &Value, what: &str| v.as_f64().ok_or_else(|| anyhow!("{what} is missing"));
    let tier = json["tier"].as_str().context("tier is missing")?.to_string();
    let speech = &json["speech"];
    if speech.is_null() {
        anyhow::bail!("{tier} has no speech phase; run it with --audio, not --transcript");
    }
    let m = &json["machine"];
    Ok(TierResult {
        machine: Machine {
            os: m["os"].as_str().unwrap_or_default().to_string(),
            arch: m["arch"].as_str().unwrap_or_default().to_string(),
            cpu: m["cpu"].as_str().unwrap_or_default().to_string(),
            ram_gb: m["ram_gb"].as_f64().unwrap_or_default(),
        },
        figures: TierFigures {
            target_mb: num(&json["target_mb"], "target_mb")?,
            speech_mb: num(&speech["peak"]["resident_mb"], "speech peak")?,
            summary_mb: num(&json["summary"]["peak"]["resident_mb"], "summary peak")?,
        },
        tier,
    })
}

/// Reads each tier's results from `dir`.
pub fn read_results(dir: &Path, tiers: &[&str]) -> Result<Vec<TierResult>> {
    tiers
        .iter()
        .map(|tier| {
            let path = dir.join(format!("memory-{tier}.json"));
            let text = std::fs::read_to_string(&path)
                .with_context(|| format!("{} is missing; run the {tier} tier first", path.display()))?;
            parse_result(&serde_json::from_str(&text)?)
                .with_context(|| format!("could not read {}", path.display()))
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub tier: String,
    pub what: String,
    pub passed: bool,
}

pub struct Options {
    pub app_allowance_mb: f64,
    pub tolerance_percent: f64,
}

/// The gate's checks. Returns the checks and a note when the baseline was
/// measured on another machine (then only the targets are checked).
pub fn evaluate(results: &[TierResult], baseline: Option<&Baseline>, options: &Options) -> (Vec<Check>, Option<String>) {
    let mut checks = Vec::new();
    let mut note = None;
    for r in results {
        let f = &r.figures;
        let total = f.peak_mb() + options.app_allowance_mb;
        checks.push(Check {
            tier: r.tier.clone(),
            what: format!(
                "highest phase {:.0} MB + {:.0} MB for the app = {:.0} MB, target {:.0} MB",
                f.peak_mb(),
                options.app_allowance_mb,
                total,
                f.target_mb
            ),
            passed: total <= f.target_mb,
        });

        let Some(base) = baseline else { continue };
        if base.machine != r.machine {
            note = Some(format!(
                "The baseline was measured on {} ({} GB); these results are from {} ({} GB), so only the targets were checked.",
                base.machine.cpu, base.machine.ram_gb, r.machine.cpu, r.machine.ram_gb
            ));
            continue;
        }
        let Some(b) = base.tiers.get(&r.tier) else {
            note = Some(format!("The baseline has no {} tier.", r.tier));
            continue;
        };
        let factor = 1.0 + options.tolerance_percent / 100.0;
        for (phase, now, before) in [("speech", f.speech_mb, b.speech_mb), ("summary", f.summary_mb, b.summary_mb)] {
            checks.push(Check {
                tier: r.tier.clone(),
                what: format!(
                    "{phase} {now:.0} MB, baseline {before:.0} MB, limit {:.0} MB (+{:.0}%)",
                    before * factor,
                    options.tolerance_percent
                ),
                passed: now <= before * factor,
            });
        }
    }
    (checks, note)
}

/// A baseline from these results, for `gate --update-baseline`.
pub fn baseline_from(results: &[TierResult], measured: String) -> Result<Baseline> {
    let first = results.first().context("no results")?;
    if results.iter().any(|r| r.machine != first.machine) {
        anyhow::bail!("the results come from different machines");
    }
    Ok(Baseline {
        machine: first.machine.clone(),
        measured,
        tiers: results.iter().map(|r| (r.tier.clone(), r.figures.clone())).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn machine(cpu: &str) -> Machine {
        Machine { os: "macos".into(), arch: "aarch64".into(), cpu: cpu.into(), ram_gb: 32.0 }
    }

    fn result(tier: &str, cpu: &str, target: f64, speech: f64, summary: f64) -> TierResult {
        TierResult {
            tier: tier.into(),
            machine: machine(cpu),
            figures: TierFigures { target_mb: target, speech_mb: speech, summary_mb: summary },
        }
    }

    const OPTIONS: Options = Options { app_allowance_mb: 300.0, tolerance_percent: 10.0 };

    #[test]
    fn reads_the_benchmark_output() {
        let json = json!({
            "tier": "lite", "target_mb": 2000,
            "machine": {"os": "macos", "arch": "aarch64", "cpu": "Apple M5", "ram_gb": 32.0},
            "speech": {"peak": {"resident_mb": 511.2, "footprint_mb": 517.0}},
            "summary": {"peak": {"resident_mb": 1679.4, "footprint_mb": 437.0}},
        });
        let r = parse_result(&json).unwrap();
        assert_eq!(r.figures, TierFigures { target_mb: 2000.0, speech_mb: 511.2, summary_mb: 1679.4 });
        assert_eq!(r.machine.cpu, "Apple M5");
    }

    #[test]
    fn a_result_without_the_speech_phase_is_refused() {
        let json = json!({"tier": "lite", "target_mb": 2000, "speech": null,
            "summary": {"peak": {"resident_mb": 1.0}}});
        assert!(parse_result(&json).unwrap_err().to_string().contains("--audio"));
    }

    #[test]
    fn the_app_allowance_counts_against_the_target() {
        let fits = result("lite", "M5", 2000.0, 500.0, 1700.0);
        let over = result("lite", "M5", 2000.0, 500.0, 1701.0);
        assert!(evaluate(&[fits], None, &OPTIONS).0.iter().all(|c| c.passed));
        assert!(!evaluate(&[over], None, &OPTIONS).0[0].passed);
    }

    #[test]
    fn growth_past_the_tolerance_fails_on_the_same_machine() {
        let base = baseline_from(&[result("lite", "M5", 2000.0, 500.0, 1000.0)], "2026-12-10".into()).unwrap();
        let (checks, note) = evaluate(&[result("lite", "M5", 2000.0, 550.0, 1101.0)], Some(&base), &OPTIONS);
        assert_eq!(note, None);
        let passed: Vec<bool> = checks.iter().map(|c| c.passed).collect();
        assert_eq!(passed, vec![true, true, false]); // target, speech at +10%, summary over
    }

    #[test]
    fn another_machine_checks_only_the_targets() {
        let base = baseline_from(&[result("lite", "M5", 2000.0, 500.0, 1000.0)], "2026-12-10".into()).unwrap();
        let (checks, note) = evaluate(&[result("lite", "Intel", 2000.0, 900.0, 1500.0)], Some(&base), &OPTIONS);
        assert_eq!(checks.len(), 1);
        assert!(checks[0].passed);
        assert!(note.unwrap().contains("only the targets"));
    }

    #[test]
    fn a_baseline_needs_one_machine() {
        let mixed = [result("lite", "M5", 2000.0, 1.0, 1.0), result("max", "M4", 8000.0, 1.0, 1.0)];
        assert!(baseline_from(&mixed, "2026-12-10".into()).is_err());
    }

    #[test]
    fn the_committed_baseline_parses() {
        let text = include_str!("../baseline.json");
        let base: Baseline = serde_json::from_str(text).unwrap();
        assert_eq!(base.tiers.len(), 3);
        for (tier, figures) in &base.tiers {
            assert!(figures.peak_mb() + DEFAULT_APP_ALLOWANCE_MB <= figures.target_mb, "{tier}");
        }
    }
}
