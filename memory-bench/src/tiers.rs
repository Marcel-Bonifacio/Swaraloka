//! The memory tiers' models and limits, as `frontend/src-tauri/src/memory_tier.rs`
//! sets them. Keep the two in step.

#[derive(Debug, Clone, Copy)]
pub enum Speech {
    Whisper(&'static str),
    Parakeet(&'static str),
}

#[derive(Debug, Clone, Copy)]
pub struct Tier {
    pub name: &'static str,
    pub ceiling_mb: u32,
    pub speech: Speech,
    /// GGUF file of the summary model, as the app names it on disk.
    pub summary_file: &'static str,
    pub summary_context_tokens: u32,
    pub summary_max_output_tokens: i32,
    pub summary_max_threads: Option<i32>,
}

/// Context window of the Qwen 3.5 summary models (`models.rs`).
pub const MODEL_CONTEXT: u32 = 32_768;
/// `models::DEFAULT_MAX_TOKENS`.
pub const DEFAULT_MAX_TOKENS: i32 = 4_096;

pub const TIERS: [Tier; 3] = [
    Tier {
        name: "lite",
        ceiling_mb: 2_000,
        speech: Speech::Whisper("small-q5_1"),
        summary_file: "Qwen3.5-2B-Q4_K_M.gguf",
        summary_context_tokens: 8_192,
        summary_max_output_tokens: 2_048,
        summary_max_threads: Some(4),
    },
    Tier {
        name: "standard",
        ceiling_mb: 4_000,
        speech: Speech::Parakeet("parakeet-tdt-0.6b-v3-int8"),
        summary_file: "Qwen3.5-4B-Q4_K_M.gguf",
        summary_context_tokens: 8_192,
        summary_max_output_tokens: 2_048,
        summary_max_threads: None,
    },
    Tier {
        name: "max",
        ceiling_mb: 8_000,
        speech: Speech::Whisper("large-v3-turbo-q5_0"),
        summary_file: "Qwen3.5-4B-Q4_K_M.gguf",
        summary_context_tokens: 16_384,
        summary_max_output_tokens: 4_096,
        summary_max_threads: None,
    },
];

pub fn by_name(name: &str) -> Option<Tier> {
    TIERS.iter().copied().find(|t| t.name.eq_ignore_ascii_case(name))
}

impl Tier {
    /// `builtin_chunk_tokens` in `summary/service.rs`.
    pub fn chunk_threshold_tokens(&self) -> usize {
        let context = MODEL_CONTEXT.min(self.summary_context_tokens);
        let answer = self.summary_max_output_tokens.max(0) as u32;
        context.saturating_sub(answer).saturating_sub(300).max(1_000) as usize
    }

    pub fn summary_request_context(&self) -> u32 {
        MODEL_CONTEXT.min(self.summary_context_tokens)
    }

    pub fn summary_request_max_tokens(&self) -> i32 {
        DEFAULT_MAX_TOKENS.min(self.summary_max_output_tokens)
    }
}
