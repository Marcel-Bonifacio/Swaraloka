use std::io::{self, BufRead, Write};
use std::num::NonZeroU32;
use std::path::PathBuf;
use std::pin::pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use encoding_rs;
use llama_cpp_2::context::params::{KvCacheType, LlamaContextParams};
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::{AddBos, LlamaModel};
use llama_cpp_2::LlamaBackendDeviceType;
use serde::{Deserialize, Serialize};

// ============================================================================
// Protocol Messages (JSON over stdin/stdout)
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Request {
    Generate {
        prompt: String,
        max_tokens: Option<i32>,
        context_size: Option<u32>,
        model_path: Option<String>,
        // Sampling parameters
        temperature: Option<f32>,
        top_k: Option<i32>,
        top_p: Option<f32>,
        presence_penalty: Option<f32>,
        frequency_penalty: Option<f32>,
        repeat_penalty: Option<f32>,
        penalty_last_n: Option<i32>,
        stop_tokens: Option<Vec<String>>,
        /// Cache precision: "q8_0" halves cache memory; anything else keeps f16.
        kv_cache: Option<String>,
        /// Upper bound on threads; the default is (cores / 2) + 2.
        max_threads: Option<i32>,
        /// A llama.cpp GBNF grammar (root rule `root`) the answer must follow. One that doesn't
        /// parse is ignored and the answer is unconstrained.
        grammar: Option<String>,
    },
    Ping,
    Shutdown,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Response {
    Response { text: String, error: Option<String> },
    Pong,
    Goodbye,
    Error { message: String },
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct SamplingConfig {
    temperature: f32,
    top_k: i32,
    top_p: f32,
    presence_penalty: f32,
    frequency_penalty: f32,
    repeat_penalty: f32,
    penalty_last_n: i32,
}

impl SamplingConfig {
    fn from_request(
        temperature: Option<f32>,
        top_k: Option<i32>,
        top_p: Option<f32>,
        presence_penalty: Option<f32>,
        frequency_penalty: Option<f32>,
        repeat_penalty: Option<f32>,
        penalty_last_n: Option<i32>,
    ) -> Self {
        let temperature = temperature.unwrap_or(1.0);
        let temperature = if temperature.is_finite() {
            temperature.max(0.0)
        } else {
            0.0
        };
        let top_k = top_k.unwrap_or(64).max(1);
        let top_p = top_p.unwrap_or(0.95);
        let top_p = if top_p.is_finite() && top_p > 0.0 && top_p <= 1.0 {
            top_p
        } else {
            1.0
        };
        let presence_penalty = presence_penalty.unwrap_or(0.0);
        let presence_penalty = if presence_penalty.is_finite() {
            presence_penalty.max(0.0)
        } else {
            0.0
        };
        let frequency_penalty = frequency_penalty.unwrap_or(0.0);
        let frequency_penalty = if frequency_penalty.is_finite() {
            frequency_penalty.max(0.0)
        } else {
            0.0
        };
        let repeat_penalty = repeat_penalty.unwrap_or(1.0);
        let repeat_penalty = if repeat_penalty.is_finite() && repeat_penalty > 0.0 {
            repeat_penalty
        } else {
            1.0
        };
        let penalty_last_n = penalty_last_n.unwrap_or(0).max(0);

        Self {
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
        }
    }

    fn uses_penalties(&self) -> bool {
        self.penalty_last_n > 0
            && (self.presence_penalty > 0.0
                || self.frequency_penalty > 0.0
                || (self.repeat_penalty - 1.0).abs() > f32::EPSILON)
    }
}

// ============================================================================
// GPU memory and layer offload
// ============================================================================

/// GPU memory left free for the display, other apps and llama.cpp's compute
/// buffers, in GB.
const GPU_HEADROOM_GB: f32 = 0.75;

/// The `n_gpu_layers` value llama.cpp reads as "every layer".
const ALL_LAYERS: u32 = 999;

fn bytes_to_gb(bytes: usize) -> f32 {
    bytes as f32 / (1024.0 * 1024.0 * 1024.0)
}

/// Free GPU memory in GB, as llama.cpp reports it for Metal, CUDA and Vulkan
/// alike. Dedicated GPUs count first; an integrated GPU counts only when there
/// is no dedicated one, which is also the device llama.cpp picks. `None` when
/// this build or this machine has no GPU.
fn detect_gpu_memory_gb() -> Option<f32> {
    let devices = llama_cpp_2::list_llama_ggml_backend_devices();
    for d in &devices {
        eprintln!(
            "Device {} ({}, {:?}): {:.2} of {:.2} GB free",
            d.description,
            d.backend,
            d.device_type,
            bytes_to_gb(d.memory_free),
            bytes_to_gb(d.memory_total)
        );
    }
    let dedicated: usize = devices
        .iter()
        .filter(|d| d.device_type == LlamaBackendDeviceType::Gpu)
        .map(|d| d.memory_free)
        .sum();
    let free = if dedicated > 0 {
        dedicated
    } else {
        devices
            .iter()
            .filter(|d| d.device_type == LlamaBackendDeviceType::IntegratedGpu)
            .map(|d| d.memory_free)
            .max()
            .unwrap_or(0)
    };
    (free > 0).then(|| bytes_to_gb(free))
}

/// How many layers to put on the GPU. Every layer when the weights and the
/// largest cache fit in free GPU memory less `GPU_HEADROOM_GB`; otherwise as
/// many as fit, and the rest run on the CPU. No GPU means no layers.
fn plan_gpu_layers(
    gpu_free_gb: Option<f32>,
    model_gb: f32,
    model_layers: u32,
    context_size: u32,
    quantized_cache: bool,
) -> u32 {
    let Some(gpu_free_gb) = gpu_free_gb else {
        return 0;
    };
    if model_gb <= 0.0 || model_layers == 0 {
        return 0;
    }
    // Cache size per 1,000 tokens at f16; larger models have wider layers.
    // A q8_0 cache takes about half.
    let kv_per_1k_gb = if model_gb > 2.5 { 0.25 } else { 0.12 };
    let kv_per_1k_gb = if quantized_cache {
        kv_per_1k_gb / 2.0
    } else {
        kv_per_1k_gb
    };
    let kv_gb = context_size as f32 / 1000.0 * kv_per_1k_gb;
    let budget_gb = gpu_free_gb - GPU_HEADROOM_GB;
    if budget_gb <= 0.0 {
        return 0;
    }
    if model_gb + kv_gb <= budget_gb {
        return ALL_LAYERS;
    }
    let per_layer_gb = (model_gb + kv_gb) / model_layers as f32;
    ((budget_gb / per_layer_gb).floor() as u32).min(model_layers)
}

/// GPU layers for this model on this machine.
fn gpu_layers_for(model_path: &PathBuf, context_size: u32, quantized_cache: bool) -> u32 {
    let model_gb = std::fs::metadata(model_path)
        .map(|m| bytes_to_gb(m.len() as usize))
        .unwrap_or(0.0);
    // Only needed when the model is split between GPU and CPU. Small models
    // (about 1 to 2.5 GB) have about 28 layers, larger ones about 33.
    let estimated_layers = if model_gb > 2.5 { 33 } else { 28 };
    let gpu_free_gb = detect_gpu_memory_gb();
    let layers = plan_gpu_layers(
        gpu_free_gb,
        model_gb,
        estimated_layers,
        context_size,
        quantized_cache,
    );
    match (gpu_free_gb, layers) {
        (None, _) => eprintln!("No GPU found; the summary model runs on the CPU"),
        (Some(free), 0) => eprintln!(
            "{:.2} GB free on the GPU is too little; the summary model runs on the CPU",
            free
        ),
        (Some(free), ALL_LAYERS) => eprintln!(
            "{:.2} GB free on the GPU; the whole {:.2} GB model goes on the GPU",
            free, model_gb
        ),
        (Some(free), n) => eprintln!(
            "{:.2} GB free on the GPU; {} of about {} layers go on the GPU",
            free, n, estimated_layers
        ),
    }
    layers
}

// ============================================================================
// Context sizing
// ============================================================================

/// Tokens decoded per step while reading the prompt. Larger batches only add
/// memory for compute buffers; the prompt is read in steps of this size.
const PROMPT_BATCH: u32 = 512;

/// Smallest context worth creating, so tiny prompts do not cause churn.
const MIN_CONTEXT: u32 = 2048;

/// Answer room kept free even when the prompt is long.
const MIN_ANSWER_TOKENS: u64 = 256;

/// Size the context for one request: the prompt plus the answer, rounded up
/// to 256 tokens, at least `MIN_CONTEXT` and never above `ceiling`. A long
/// prompt shortens the answer rather than overflowing the context.
/// Returns `(n_ctx, max_tokens)`.
fn plan_context(prompt_tokens: usize, max_tokens: i32, ceiling: u32) -> Result<(u32, i32)> {
    let ceiling = u64::from(ceiling.max(MIN_ANSWER_TOKENS as u32));
    let prompt = prompt_tokens as u64;
    if prompt + MIN_ANSWER_TOKENS > ceiling {
        anyhow::bail!(
            "the prompt has {} tokens, too many for a {}-token context",
            prompt,
            ceiling
        );
    }
    let max_tokens = (max_tokens.max(1) as u64).min(ceiling - prompt);
    let needed = (prompt + max_tokens).div_ceil(256) * 256;
    let n_ctx = needed.max(u64::from(MIN_CONTEXT)).min(ceiling);
    Ok((n_ctx as u32, max_tokens as i32))
}

fn context_params(n_ctx: u32, threads: i32, quantized_cache: bool) -> Result<LlamaContextParams> {
    let batch = PROMPT_BATCH.min(n_ctx);
    let params = LlamaContextParams::default()
        .with_n_ctx(Some(NonZeroU32::new(n_ctx).context("Invalid ctx size")?))
        .with_n_batch(batch)
        .with_n_ubatch(batch)
        .with_n_threads(threads)
        .with_n_threads_batch(threads)
        // One sequence at a time: sliding-window layers only need their window.
        .with_swa_full(false);
    Ok(if quantized_cache {
        params
            .with_type_k(KvCacheType::Q8_0)
            .with_type_v(KvCacheType::Q8_0)
    } else {
        params
    })
}

// ============================================================================
// Model State Management
// ============================================================================

struct ModelState {
    backend: LlamaBackend,
    model: Option<LlamaModel>,
    model_path: Option<PathBuf>,
    context_size: u32,
    last_activity: Arc<AtomicU64>,
}

impl ModelState {
    fn new() -> Result<Self> {
        let backend = LlamaBackend::init().context("Failed to init LlamaBackend")?;
        Ok(Self {
            backend,
            model: None,
            model_path: None,
            context_size: 2048,
            last_activity: Arc::new(AtomicU64::new(Self::current_timestamp())),
        })
    }

    fn current_timestamp() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    fn update_activity(&self) {
        self.last_activity
            .store(Self::current_timestamp(), Ordering::SeqCst);
    }

    fn seconds_since_activity(&self) -> u64 {
        Self::current_timestamp() - self.last_activity.load(Ordering::SeqCst)
    }

    fn load_model_if_needed(
        &mut self,
        model_path: PathBuf,
        context_size: u32,
        quantized_cache: bool,
    ) -> Result<()> {
        // The context is created per request, so a new context ceiling does
        // not need a reload.
        if self.model_path.as_ref() == Some(&model_path) && self.model.is_some() {
            eprintln!("✓ Model already loaded");
            self.context_size = context_size;
            self.update_activity();
            return Ok(());
        }

        // Free the old model first so two models are never in memory at once.
        self.model = None;
        self.model_path = None;

        eprintln!("📥 Loading model: {}", model_path.display());

        let gpu_layers = gpu_layers_for(&model_path, context_size, quantized_cache);

        // Configure model parameters with GPU offload
        let model_params = LlamaModelParams::default().with_n_gpu_layers(gpu_layers);
        let model_params = pin!(model_params);

        let model = LlamaModel::load_from_file(&self.backend, model_path.clone(), &model_params)
            .with_context(|| format!("unable to load model at {:?}", model_path))?;

        self.model = Some(model);
        self.model_path = Some(model_path);
        self.context_size = context_size;
        self.update_activity();

        eprintln!("✅ Model loaded successfully");
        Ok(())
    }

    fn generate(
        &mut self,
        prompt: String,
        max_tokens: i32,
        sampling: SamplingConfig,
        stop_tokens: Vec<String>,
        quantized_cache: bool,
        max_threads: Option<i32>,
        grammar: Option<&str>,
    ) -> Result<String> {
        let start_time = Instant::now();
        let model = self.model.as_ref().context("Model not loaded")?;

        // Calculate thread count (conservative default: max(1, (Cores / 2) + 2))
        // This ensures the UI thread is never starved
        let default_threads: i32 = std::thread::available_parallelism()
            .map(|n| {
                let cores = n.get() as i32;
                ((cores / 2) + 2).max(1)
            })
            .unwrap_or(2);
        let threads = max_threads.map_or(default_threads, |cap| default_threads.min(cap.max(1)));

        let tokens_list = model
            .str_to_token(&prompt, AddBos::Always)
            .with_context(|| "failed to tokenize prompt")?;
        let (n_ctx, max_tokens) = plan_context(tokens_list.len(), max_tokens, self.context_size)?;

        eprintln!(
            "📝 Tokenized prompt: {} tokens; context {} of at most {}, answer up to {}",
            tokens_list.len(),
            n_ctx,
            self.context_size,
            max_tokens
        );

        let mut ctx = match model.new_context(
            &self.backend,
            context_params(n_ctx, threads, quantized_cache)?,
        ) {
            Ok(ctx) => ctx,
            Err(e) if quantized_cache => {
                // A q8_0 V cache needs flash attention, which some backends lack.
                eprintln!("⚠️ Compact cache unavailable ({}); using f16", e);
                model
                    .new_context(&self.backend, context_params(n_ctx, threads, false)?)
                    .context("unable to create the llama_context")?
            }
            Err(e) => return Err(e).context("unable to create the llama_context"),
        };

        // Read the prompt in steps of PROMPT_BATCH tokens.
        let mut batch = LlamaBatch::new(PROMPT_BATCH as usize, 1);
        let n_prompt = tokens_list.len();
        for (step, chunk) in tokens_list.chunks(PROMPT_BATCH as usize).enumerate() {
            batch.clear();
            let first = step * PROMPT_BATCH as usize;
            for (offset, token) in chunk.iter().enumerate() {
                let pos = first + offset;
                batch
                    .add(*token, pos as i32, &[0], pos + 1 == n_prompt)
                    .context("Failed to add token to batch")?;
            }
            ctx.decode(&mut batch).context("llama_decode() failed")?;
        }
        let prompt_time = start_time.elapsed();

        let n_prompt_tokens = n_prompt as i32;
        let mut n_cur = n_prompt_tokens;
        let mut decoder = encoding_rs::UTF_8.new_decoder();
        let mut output = String::new();

        eprintln!("🔄 Starting generation (max_tokens: {})", max_tokens);

        use llama_cpp_2::sampling::LlamaSampler;

        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u32;
        let sampler = if sampling.temperature <= 0.0 {
            if sampling.uses_penalties() {
                LlamaSampler::chain_simple([
                    LlamaSampler::penalties(
                        sampling.penalty_last_n,
                        sampling.repeat_penalty,
                        sampling.frequency_penalty,
                        sampling.presence_penalty,
                    ),
                    LlamaSampler::greedy(),
                ])
            } else {
                LlamaSampler::chain_simple([LlamaSampler::greedy()])
            }
        } else if sampling.uses_penalties() {
            LlamaSampler::chain_simple([
                LlamaSampler::penalties(
                    sampling.penalty_last_n,
                    sampling.repeat_penalty,
                    sampling.frequency_penalty,
                    sampling.presence_penalty,
                ),
                LlamaSampler::top_k(sampling.top_k),
                LlamaSampler::top_p(sampling.top_p, 1),
                LlamaSampler::temp(sampling.temperature),
                LlamaSampler::dist(seed),
            ])
        } else {
            LlamaSampler::chain_simple([
                LlamaSampler::top_k(sampling.top_k),
                LlamaSampler::top_p(sampling.top_p, 1),
                LlamaSampler::temp(sampling.temperature),
                LlamaSampler::dist(seed),
            ])
        };
        let mut sampler = pin!(sampler);

        let mut grammar = grammar.and_then(|text| {
            match LlamaSampler::grammar(model, text, "root") {
                Ok(grammar) => Some(grammar),
                Err(e) => {
                    eprintln!("⚠️ Grammar not used ({}); answering without it", e);
                    None
                }
            }
        });

        loop {
            // Check if we've generated enough tokens
            if (n_cur - n_prompt_tokens) >= max_tokens {
                eprintln!("✓ Reached max_tokens limit");
                break;
            }

            let token = match grammar.as_mut() {
                Some(grammar) => {
                    let token = sample_with_grammar(&sampler, grammar, &ctx, batch.n_tokens() - 1);
                    grammar.accept(token);
                    token
                }
                None => sampler.as_mut().sample(&ctx, batch.n_tokens() - 1),
            };
            sampler.as_mut().accept(token);

            if model.is_eog_token(token) {
                eprintln!(
                    "✓ End-of-generation token reached (generated {} chars)",
                    output.len()
                );
                break;
            }

            let output_bytes = match model.token_to_piece_bytes(token, 32, true, None) {
                Err(llama_cpp_2::TokenToStringError::InsufficientBufferSpace(size)) => {
                    let required_size: usize = size
                        .checked_neg()
                        .context("Invalid token piece buffer size")?
                        .try_into()
                        .context("Invalid token piece buffer size")?;
                    model.token_to_piece_bytes(token, required_size, true, None)
                }
                result => result,
            }
            .context("Failed to convert token to bytes")?;

            let mut token_text = String::with_capacity(32);
            let _ = decoder.decode_to_string(&output_bytes, &mut token_text, false);
            output.push_str(&token_text);

            // Check for model-specific stop tokens
            let mut should_stop = false;
            for stop_token in &stop_tokens {
                if output.contains(stop_token) {
                    eprintln!(
                        "✓ Stop token '{}' detected (generated {} chars)",
                        stop_token,
                        output.len()
                    );
                    // Remove the stop token from output
                    output = output.replace(stop_token, "").trim_end().to_string();
                    should_stop = true;
                    break;
                }
            }
            if should_stop {
                break;
            }

            if let Some(cut) = repetition_start(&output) {
                eprintln!("✓ Answer started repeating itself; stopped (kept {} chars)", cut);
                output.truncate(cut);
                break;
            }

            batch.clear();
            batch
                .add(token, n_cur, &[0], true)
                .context("Failed to add generated token to batch")?;
            n_cur += 1;
            ctx.decode(&mut batch).context("failed to eval")?;
        }

        // Generation statistics
        let total_time = start_time.elapsed();
        let gen_time = total_time.saturating_sub(prompt_time);
        let output_tokens = (n_cur - n_prompt_tokens) as u64;
        let prompt_tokens = n_prompt_tokens as u64;

        let tokens_per_sec = if gen_time.as_secs_f64() > 0.0 {
            output_tokens as f64 / gen_time.as_secs_f64()
        } else {
            0.0
        };

        eprintln!("📊 Generation Statistics:");
        eprintln!("   • Prompt tokens: {}", prompt_tokens);
        eprintln!("   • Output tokens: {}", output_tokens);
        eprintln!("   • Prompt processing: {:.2}s", prompt_time.as_secs_f64());
        eprintln!("   • Generation time: {:.2}s", gen_time.as_secs_f64());
        eprintln!("   • Total time: {:.2}s", total_time.as_secs_f64());
        eprintln!("   • Speed: {:.2} tokens/sec", tokens_per_sec);

        self.update_activity();
        Ok(output)
    }
}

// ============================================================================
// Main Loop with Keep-Alive Protocol
// ============================================================================

/// Picks the next token so the answer keeps to `grammar`. Checking only the token the usual
/// samplers pick is much cheaper than filtering the whole vocabulary first, so the full filter
/// runs only when that token breaks the grammar (as llama.cpp's own tools do).
fn sample_with_grammar(
    sampler: &llama_cpp_2::sampling::LlamaSampler,
    grammar: &llama_cpp_2::sampling::LlamaSampler,
    ctx: &llama_cpp_2::context::LlamaContext,
    idx: i32,
) -> llama_cpp_2::token::LlamaToken {
    use llama_cpp_2::token::data::LlamaTokenData;
    use llama_cpp_2::token::data_array::LlamaTokenDataArray;

    let mut candidates = ctx.token_data_array_ith(idx);
    sampler.apply(&mut candidates);
    if let Some(token) = candidates.selected_token() {
        let mut single = LlamaTokenDataArray::from_iter([LlamaTokenData::new(token, 1.0, 0.0)], false);
        grammar.apply(&mut single);
        if single.data[0].logit().is_finite() {
            return token;
        }
    }
    let mut candidates = ctx.token_data_array_ith(idx);
    grammar.apply(&mut candidates);
    sampler.apply(&mut candidates);
    candidates
        .selected_token()
        .unwrap_or_else(|| candidates.data[0].id())
}

/// The answer's last `REPEAT_WINDOW` bytes, if they already appeared earlier: small models
/// sometimes fall into saying the same sentences over and over until the token limit.
const REPEAT_WINDOW: usize = 200;

/// Where to cut `output` when its end repeats earlier text: before the repeated part, at the end
/// of the last whole line or sentence. None while it doesn't repeat.
fn repetition_start(output: &str) -> Option<usize> {
    if output.len() < 2 * REPEAT_WINDOW {
        return None;
    }
    let mut start = output.len() - REPEAT_WINDOW;
    while !output.is_char_boundary(start) {
        start -= 1;
    }
    if !output[..start].contains(&output[start..]) {
        return None;
    }
    let kept = &output[..start];
    let end = kept
        .rfind('\n')
        .into_iter()
        .chain(kept.rfind(". ").map(|i| i + 1))
        .max()
        .unwrap_or(start);
    Some(end)
}

fn send_response(response: &Response) -> Result<()> {
    let json = serde_json::to_string(response)?;
    println!("{}", json);
    io::stdout().flush()?;
    Ok(())
}

fn main() -> Result<()> {
    // Get idle timeout from environment variable (default 5 minutes)
    let idle_timeout_secs = std::env::var("LLAMA_IDLE_TIMEOUT")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(300); // 5 minutes default

    eprintln!(
        "🦙 llama-helper starting (idle timeout: {}s)",
        idle_timeout_secs
    );

    let mut state = ModelState::new()?;

    let stdin = io::stdin();
    let mut stdin_lock = stdin.lock();
    let mut buffer = String::new();

    loop {
        // Check idle timeout
        if state.seconds_since_activity() > idle_timeout_secs {
            eprintln!("💤 Idle timeout reached, shutting down");
            send_response(&Response::Goodbye)?;
            break;
        }

        // Read line from stdin
        buffer.clear();
        match stdin_lock.read_line(&mut buffer) {
            Ok(0) => {
                // EOF reached
                eprintln!("📪 EOF received, shutting down");
                break;
            }
            Ok(_) => {
                let line = buffer.trim();
                if line.is_empty() {
                    continue;
                }

                // Parse request
                match serde_json::from_str::<Request>(line) {
                    Ok(Request::Generate {
                        prompt,
                        max_tokens,
                        context_size,
                        model_path,
                        temperature,
                        top_k,
                        top_p,
                        presence_penalty,
                        frequency_penalty,
                        repeat_penalty,
                        penalty_last_n,
                        stop_tokens,
                        kv_cache,
                        max_threads,
                        grammar,
                    }) => {
                        let max_tokens = max_tokens.unwrap_or(512);
                        let context_size = context_size.unwrap_or(2048);

                        let sampling = SamplingConfig::from_request(
                            temperature,
                            top_k,
                            top_p,
                            presence_penalty,
                            frequency_penalty,
                            repeat_penalty,
                            penalty_last_n,
                        );
                        let stop_tokens = stop_tokens.unwrap_or_else(Vec::new);
                        let quantized_cache = kv_cache.as_deref() == Some("q8_0");

                        // Load model if path provided
                        if let Some(path_str) = model_path {
                            let path = PathBuf::from(path_str);
                            if let Err(e) =
                                state.load_model_if_needed(path, context_size, quantized_cache)
                            {
                                send_response(&Response::Response {
                                    text: String::new(),
                                    error: Some(format!("Failed to load model: {}", e)),
                                })?;
                                continue;
                            }
                        }

                        // Generate response with sampling parameters
                        match state.generate(
                            prompt,
                            max_tokens,
                            sampling,
                            stop_tokens,
                            quantized_cache,
                            max_threads,
                            grammar.as_deref(),
                        ) {
                            Ok(text) => {
                                send_response(&Response::Response { text, error: None })?;
                            }
                            Err(e) => {
                                send_response(&Response::Response {
                                    text: String::new(),
                                    error: Some(format!("Generation failed: {}", e)),
                                })?;
                            }
                        }
                    }
                    Ok(Request::Ping) => {
                        state.update_activity();
                        send_response(&Response::Pong)?;
                    }
                    Ok(Request::Shutdown) => {
                        eprintln!("🛑 Shutdown requested");
                        send_response(&Response::Goodbye)?;
                        break;
                    }
                    Err(e) => {
                        eprintln!("❌ Failed to parse request: {}", e);
                        send_response(&Response::Error {
                            message: format!("Invalid request: {}", e),
                        })?;
                    }
                }
            }
            Err(e) => {
                eprintln!("❌ Error reading stdin: {}", e);
                break;
            }
        }
    }

    eprintln!("👋 llama-helper exiting");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_gpu_means_no_gpu_layers() {
        assert_eq!(plan_gpu_layers(None, 2.0, 28, 8192, true), 0);
    }

    #[test]
    fn model_that_fits_goes_entirely_on_the_gpu() {
        assert_eq!(plan_gpu_layers(Some(8.0), 2.7, 33, 8192, true), ALL_LAYERS);
    }

    #[test]
    fn model_that_does_not_fit_is_split() {
        // 4 GB free: 3.25 GB budget for 2.7 GB of weights and 2 GB of f16 cache.
        let layers = plan_gpu_layers(Some(4.0), 2.7, 33, 8192, false);
        assert!(layers > 0 && layers < 33, "{layers}");
        // A q8_0 cache is smaller, so more layers fit.
        assert!(plan_gpu_layers(Some(4.0), 2.7, 33, 8192, true) > layers);
    }

    #[test]
    fn gpu_with_less_than_the_headroom_is_not_used() {
        assert_eq!(plan_gpu_layers(Some(0.5), 1.3, 28, 8192, true), 0);
    }

    #[test]
    fn repeating_answer_is_cut_before_the_repeat() {
        let intro = "# Title\n\n**Notes**\nThe design review moved to Thursday. ";
        let fresh = format!("{intro}{}", "A different sentence every time, number one. ".repeat(1));
        assert_eq!(repetition_start(&fresh), None);

        let looped = "The sync ends here. The next meeting is tomorrow at two. ";
        let output = format!("{intro}{}", looped.repeat(8));
        let cut = repetition_start(&output).expect("repeat found");
        let kept = &output[..cut];
        assert!(kept.starts_with(intro.trim_end()));
        assert!(kept.ends_with('.'));
        assert!(kept.len() < output.len() - REPEAT_WINDOW + 1);
        assert_eq!(repetition_start("short"), None);
    }

    #[test]
    fn short_prompt_gets_minimum_context() {
        assert_eq!(plan_context(300, 1024, 8192).unwrap(), (MIN_CONTEXT, 1024));
    }

    #[test]
    fn context_fits_prompt_and_answer_rounded_up() {
        let (n_ctx, answer) = plan_context(3000, 2048, 8192).unwrap();
        assert_eq!(answer, 2048);
        assert_eq!(n_ctx, 5120); // 5048 rounded up to 256
        assert!(n_ctx as usize >= 3000 + 2048);
    }

    #[test]
    fn long_prompt_shortens_answer_instead_of_overflowing() {
        let (n_ctx, answer) = plan_context(7000, 2048, 8192).unwrap();
        assert_eq!(n_ctx, 8192);
        assert_eq!(answer, 1192);
    }

    #[test]
    fn prompt_that_leaves_no_answer_room_is_rejected() {
        assert!(plan_context(8000, 2048, 8192).is_err());
    }

    #[test]
    fn generate_request_reads_cache_and_thread_limits() {
        let json = r#"{"type":"generate","prompt":"p","kv_cache":"q8_0","max_threads":4}"#;
        let Request::Generate { kv_cache, max_threads, .. } = serde_json::from_str(json).unwrap() else {
            panic!("expected generate request");
        };
        assert_eq!(kv_cache.as_deref(), Some("q8_0"));
        assert_eq!(max_threads, Some(4));

        let json = r#"{"type":"generate","prompt":"p"}"#;
        let Request::Generate { kv_cache, max_threads, grammar, .. } = serde_json::from_str(json).unwrap() else {
            panic!("expected generate request");
        };
        assert_eq!((kv_cache, max_threads, grammar), (None, None, None));

        let json = r#"{"type":"generate","prompt":"p","grammar":"root ::= \"x\""}"#;
        let Request::Generate { grammar, .. } = serde_json::from_str(json).unwrap() else {
            panic!("expected generate request");
        };
        assert_eq!(grammar.as_deref(), Some("root ::= \"x\""));
    }

    #[test]
    fn generate_request_defaults_penalties_when_omitted() {
        let json = r#"{"type":"generate","prompt":"summarize","temperature":0.5,"top_k":20,"top_p":0.8}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate {
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
            ..
        } = request else {
            panic!("expected generate request");
        };

        let sampling = SamplingConfig::from_request(
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
        );

        assert_eq!(sampling.presence_penalty, 0.0);
        assert_eq!(sampling.frequency_penalty, 0.0);
        assert_eq!(sampling.repeat_penalty, 1.0);
        assert_eq!(sampling.penalty_last_n, 0);
        assert!(!sampling.uses_penalties());
    }

    #[test]
    fn generate_request_deserializes_qwen_penalties() {
        let json = r#"{"type":"generate","prompt":"summarize","temperature":0.5,"top_k":20,"top_p":0.8,"presence_penalty":0.3,"frequency_penalty":0.0,"repeat_penalty":1.05,"penalty_last_n":256}"#;
        let request: Request = serde_json::from_str(json).unwrap();
        let Request::Generate {
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
            ..
        } = request else {
            panic!("expected generate request");
        };

        let sampling = SamplingConfig::from_request(
            temperature,
            top_k,
            top_p,
            presence_penalty,
            frequency_penalty,
            repeat_penalty,
            penalty_last_n,
        );

        assert_eq!(sampling.temperature, 0.5);
        assert_eq!(sampling.top_k, 20);
        assert_eq!(sampling.top_p, 0.8);
        assert_eq!(sampling.presence_penalty, 0.3);
        assert_eq!(sampling.frequency_penalty, 0.0);
        assert_eq!(sampling.repeat_penalty, 1.05);
        assert_eq!(sampling.penalty_last_n, 256);
        assert!(sampling.uses_penalties());
    }
}
