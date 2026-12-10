//! Memory tiers: Lite (about 2 GB), Standard (about 4 GB) and Max (about 8 GB).
//!
//! A tier is picked from the machine's total RAM unless the user chooses one in
//! Settings. It decides which speech and summary models Swaraloka recommends,
//! and how much memory the built-in summary model may use (context window,
//! answer length, threads and how long the model stays loaded), and how long
//! an unused speech model stays loaded.
//!
//! Peak memory stays near the tier's ceiling because the two heavy phases never
//! overlap: the speech model is unloaded when a recording stops, and a local
//! summary waits until no recording is running (see `summary::service`).

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;

use log::{info, warn};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

const STORE_FILE: &str = "memory_tier.json";
const STORE_KEY: &str = "preferences";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MemoryTier {
    Lite,
    Standard,
    Max,
}

/// What a tier allows. The model names are starting values; a benchmark will
/// replace them per tier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TierProfile {
    pub tier: MemoryTier,
    /// Peak memory target for the whole app, in MB.
    pub ceiling_mb: u32,
    /// Speech-to-text provider id as stored in transcript settings.
    pub speech_provider: &'static str,
    pub speech_model: &'static str,
    pub summary_model: &'static str,
    /// Largest context window, in tokens, the built-in summary model may use.
    /// The helper sizes each context to the prompt, so short meetings use less.
    pub summary_context_tokens: u32,
    /// Longest answer, in tokens, the built-in summary model may write.
    pub summary_max_output_tokens: i32,
    /// Upper bound on summary threads; `None` keeps the helper's default.
    pub summary_max_threads: Option<i32>,
    /// Release the summary model as soon as a summary finishes instead of
    /// keeping it loaded for the next one.
    pub release_summary_model_after_use: bool,
    /// Seconds the speech model may stay loaded with nothing using it before
    /// it is unloaded (see `speech_idle`).
    pub speech_model_idle_secs: u64,
}

const LITE: TierProfile = TierProfile {
    tier: MemoryTier::Lite,
    ceiling_mb: 2_000,
    speech_provider: "localWhisper",
    speech_model: "small-q5_1",
    summary_model: "qwen3.5:2b",
    summary_context_tokens: 8_192,
    summary_max_output_tokens: 2_048,
    summary_max_threads: Some(4),
    release_summary_model_after_use: true,
    speech_model_idle_secs: 120,
};

const STANDARD: TierProfile = TierProfile {
    tier: MemoryTier::Standard,
    ceiling_mb: 4_000,
    speech_provider: "parakeet",
    speech_model: "parakeet-tdt-0.6b-v3-int8",
    summary_model: "qwen3.5:4b",
    summary_context_tokens: 8_192,
    summary_max_output_tokens: 2_048,
    summary_max_threads: None,
    release_summary_model_after_use: false,
    speech_model_idle_secs: 300,
};

const MAX: TierProfile = TierProfile {
    tier: MemoryTier::Max,
    ceiling_mb: 8_000,
    speech_provider: "localWhisper",
    speech_model: "large-v3-turbo-q5_0",
    summary_model: "qwen3.5:4b",
    summary_context_tokens: 16_384,
    summary_max_output_tokens: 4_096,
    summary_max_threads: None,
    release_summary_model_after_use: false,
    speech_model_idle_secs: 600,
};

/// Parakeet needs AVX2 on x86 CPUs; older CPUs get Whisper small instead.
const NO_AVX2_SPEECH: (&str, &str) = ("localWhisper", "small-q5_1");

impl MemoryTier {
    pub const ALL: [MemoryTier; 3] = [MemoryTier::Lite, MemoryTier::Standard, MemoryTier::Max];

    /// The tier's limits, adjusted for this machine's CPU.
    pub fn profile(self) -> TierProfile {
        let mut profile = match self {
            MemoryTier::Lite => LITE,
            MemoryTier::Standard => STANDARD,
            MemoryTier::Max => MAX,
        };
        if profile.speech_provider == "parakeet" && !system_info().supports_parakeet {
            (profile.speech_provider, profile.speech_model) = NO_AVX2_SPEECH;
        }
        profile
    }

    fn to_u8(self) -> u8 {
        match self {
            MemoryTier::Lite => 1,
            MemoryTier::Standard => 2,
            MemoryTier::Max => 3,
        }
    }

    fn from_u8(value: u8) -> Option<Self> {
        match value {
            1 => Some(MemoryTier::Lite),
            2 => Some(MemoryTier::Standard),
            3 => Some(MemoryTier::Max),
            _ => None,
        }
    }
}

/// Tier for a machine with this much RAM: 8 GB → Lite, 16 GB → Standard,
/// 24 GB and more → Max. The cut-offs sit between the common sizes so a
/// machine that reports slightly less than its label (Windows reserves some
/// RAM) still lands on the expected tier.
pub fn recommended_tier_for_ram(total_ram_gb: f64) -> MemoryTier {
    if total_ram_gb < 12.0 {
        MemoryTier::Lite
    } else if total_ram_gb < 22.0 {
        MemoryTier::Standard
    } else {
        MemoryTier::Max
    }
}

// ============================================================================
// Hardware
// ============================================================================

#[derive(Debug, Clone, Copy)]
pub struct SystemInfo {
    pub total_ram_gb: f64,
    /// False on x86 CPUs without AVX2, where Parakeet's runtime can crash.
    pub supports_parakeet: bool,
}

static SYSTEM_INFO: OnceLock<SystemInfo> = OnceLock::new();

pub fn system_info() -> SystemInfo {
    *SYSTEM_INFO.get_or_init(|| {
        let info = SystemInfo {
            total_ram_gb: detect_total_ram_gb(),
            supports_parakeet: cpu_has_avx2(),
        };
        info!(
            "Hardware: {:.1} GB RAM, Parakeet supported: {}",
            info.total_ram_gb, info.supports_parakeet
        );
        info
    })
}

/// Total physical RAM in GB (GiB). `MEMORY_GB` overrides it for testing.
pub fn detect_total_ram_gb() -> f64 {
    if let Some(gb) = std::env::var("MEMORY_GB")
        .ok()
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|gb| gb.is_finite() && *gb > 0.0)
    {
        return gb;
    }
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    let bytes = sys.total_memory();
    if bytes == 0 {
        warn!("Could not read total RAM; assuming 8 GB");
        return 8.0;
    }
    bytes as f64 / (1024.0 * 1024.0 * 1024.0)
}

/// AVX2 is what Parakeet's runtime and the standard Windows build need.
fn cpu_has_avx2() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        std::arch::is_x86_feature_detected!("avx2")
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        true
    }
}

/// CPU baseline of this build, set by the release workflow: `avx2` for the
/// standard Windows build and `older-cpus` for the one without AVX. Unset in
/// local builds, which are made for the machine that builds them.
const CPU_BASELINE: Option<&str> = option_env!("SWARALOKA_CPU_BASELINE");

fn build_requires_avx2(baseline: Option<&str>) -> bool {
    baseline == Some("avx2")
}

/// True when this copy was built for AVX2 and the CPU lacks it: transcripts
/// and summaries would stop with an illegal-instruction error.
pub fn needs_older_cpu_build() -> bool {
    build_requires_avx2(CPU_BASELINE) && !system_info().supports_parakeet
}

// ============================================================================
// Active tier
// ============================================================================

/// 0 = not loaded yet; otherwise `MemoryTier::to_u8`.
static ACTIVE_TIER: AtomicU8 = AtomicU8::new(0);

/// The tier in effect now. Before the saved choice is loaded at startup this
/// is the recommendation for this machine.
pub fn active_tier() -> MemoryTier {
    MemoryTier::from_u8(ACTIVE_TIER.load(Ordering::SeqCst))
        .unwrap_or_else(|| recommended_tier_for_ram(system_info().total_ram_gb))
}

pub fn active_profile() -> TierProfile {
    active_tier().profile()
}

fn set_active(tier: MemoryTier) {
    ACTIVE_TIER.store(tier.to_u8(), Ordering::SeqCst);
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredPreference {
    /// `None` means pick automatically from RAM.
    #[serde(default)]
    tier: Option<MemoryTier>,
}

fn load_choice<R: Runtime>(app: &AppHandle<R>) -> Option<MemoryTier> {
    let store = match app.store(STORE_FILE) {
        Ok(store) => store,
        Err(e) => {
            warn!("Could not open memory tier settings: {}", e);
            return None;
        }
    };
    store
        .get(STORE_KEY)
        .and_then(|value| serde_json::from_value::<StoredPreference>(value).ok())
        .and_then(|pref| pref.tier)
}

/// Load the saved choice and make it active. Call once at startup.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let choice = load_choice(app);
    let tier = choice.unwrap_or_else(|| recommended_tier_for_ram(system_info().total_ram_gb));
    set_active(tier);
    info!(
        "Memory tier: {:?} ({})",
        tier,
        if choice.is_some() {
            "chosen"
        } else {
            "automatic"
        }
    );
}

// ============================================================================
// Commands
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TierInfo {
    pub tier: MemoryTier,
    pub ceiling_mb: u32,
    pub speech_provider: &'static str,
    pub speech_model: &'static str,
    pub summary_model: &'static str,
}

impl From<TierProfile> for TierInfo {
    fn from(p: TierProfile) -> Self {
        Self {
            tier: p.tier,
            ceiling_mb: p.ceiling_mb,
            speech_provider: p.speech_provider,
            speech_model: p.speech_model,
            summary_model: p.summary_model,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryTierStatus {
    /// The user's choice; `None` when the tier is picked automatically.
    pub chosen: Option<MemoryTier>,
    pub active: TierInfo,
    pub recommended: MemoryTier,
    pub total_ram_gb: f64,
    pub tiers: Vec<TierInfo>,
}

fn status(chosen: Option<MemoryTier>) -> MemoryTierStatus {
    let info = system_info();
    MemoryTierStatus {
        chosen,
        active: active_profile().into(),
        recommended: recommended_tier_for_ram(info.total_ram_gb),
        total_ram_gb: (info.total_ram_gb * 10.0).round() / 10.0,
        tiers: MemoryTier::ALL.iter().map(|t| t.profile().into()).collect(),
    }
}

#[tauri::command]
pub async fn get_memory_tier<R: Runtime>(app: AppHandle<R>) -> Result<MemoryTierStatus, String> {
    Ok(status(load_choice(&app)))
}

/// Choose a tier, or pass `None` to pick automatically again. Limits change
/// at once; models change only when the user accepts the tier's models.
#[tauri::command]
pub async fn set_memory_tier<R: Runtime>(
    app: AppHandle<R>,
    tier: Option<MemoryTier>,
) -> Result<MemoryTierStatus, String> {
    let store = app
        .store(STORE_FILE)
        .map_err(|e| format!("Could not open memory tier settings: {}", e))?;
    let previous = store.get(STORE_KEY);
    let value = serde_json::to_value(StoredPreference { tier }).map_err(|e| e.to_string())?;
    store.set(STORE_KEY, value);
    if let Err(e) = store.save() {
        // Keep the cached store equal to disk.
        match previous {
            Some(previous) => store.set(STORE_KEY, previous),
            None => {
                store.delete(STORE_KEY);
            }
        }
        return Err(format!("Could not save the memory tier: {}", e));
    }

    let active = tier.unwrap_or_else(|| recommended_tier_for_ram(system_info().total_ram_gb));
    set_active(active);
    info!(
        "Memory tier set to {:?} ({})",
        active,
        if tier.is_some() {
            "chosen"
        } else {
            "automatic"
        }
    );
    Ok(status(tier))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ram_picks_expected_tier() {
        assert_eq!(recommended_tier_for_ram(4.0), MemoryTier::Lite);
        assert_eq!(recommended_tier_for_ram(8.0), MemoryTier::Lite);
        assert_eq!(recommended_tier_for_ram(11.9), MemoryTier::Lite);
        assert_eq!(recommended_tier_for_ram(15.8), MemoryTier::Standard);
        assert_eq!(recommended_tier_for_ram(16.0), MemoryTier::Standard);
        assert_eq!(recommended_tier_for_ram(18.0), MemoryTier::Standard);
        assert_eq!(recommended_tier_for_ram(24.0), MemoryTier::Max);
        assert_eq!(recommended_tier_for_ram(64.0), MemoryTier::Max);
    }

    #[test]
    fn tier_round_trips_through_storage_form() {
        for tier in MemoryTier::ALL {
            assert_eq!(MemoryTier::from_u8(tier.to_u8()), Some(tier));
            let json = serde_json::to_value(tier).unwrap();
            assert_eq!(serde_json::from_value::<MemoryTier>(json).unwrap(), tier);
        }
        assert_eq!(serde_json::to_value(MemoryTier::Lite).unwrap(), "lite");
        assert_eq!(MemoryTier::from_u8(0), None);
    }

    #[test]
    fn tiers_grow_monotonically() {
        let [lite, standard, max] = [LITE, STANDARD, MAX];
        assert!(lite.ceiling_mb < standard.ceiling_mb && standard.ceiling_mb < max.ceiling_mb);
        assert!(lite.summary_context_tokens <= standard.summary_context_tokens);
        assert!(standard.summary_context_tokens <= max.summary_context_tokens);
        for p in [lite, standard, max] {
            // An answer must leave room for the prompt in the context.
            assert!((p.summary_max_output_tokens as u32) * 2 <= p.summary_context_tokens);
        }
    }

    #[test]
    fn tier_models_exist_in_catalogs() {
        for p in [LITE, STANDARD, MAX] {
            assert!(
                crate::summary::summary_engine::models::get_model_by_name(p.summary_model)
                    .is_some(),
                "{} not in summary catalog",
                p.summary_model
            );
            if p.speech_provider == "localWhisper" {
                assert!(crate::config::WHISPER_MODEL_CATALOG
                    .iter()
                    .any(|(name, ..)| *name == p.speech_model));
            }
        }
        assert!(crate::config::WHISPER_MODEL_CATALOG
            .iter()
            .any(|(name, ..)| *name == NO_AVX2_SPEECH.1));
    }

    #[test]
    fn only_the_avx2_build_requires_avx2() {
        assert!(build_requires_avx2(Some("avx2")));
        assert!(!build_requires_avx2(Some("older-cpus")));
        assert!(!build_requires_avx2(None));
    }

    #[test]
    fn stored_preference_defaults_to_automatic() {
        let pref: StoredPreference = serde_json::from_str("{}").unwrap();
        assert_eq!(pref.tier, None);
        let pref: StoredPreference = serde_json::from_str(r#"{"tier":"max"}"#).unwrap();
        assert_eq!(pref.tier, Some(MemoryTier::Max));
    }
}
