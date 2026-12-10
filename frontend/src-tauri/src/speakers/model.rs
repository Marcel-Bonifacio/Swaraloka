//! The voice model: WeSpeaker ResNet34 trained on VoxCeleb (Apache-2.0), 26.5 MB. It turns a
//! few seconds of speech into a 256-number vector that is close for the same voice. It is only
//! downloaded when you turn on voice recognition in Settings, from a pinned revision on
//! Hugging Face, and checked against its published SHA-256 before use.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{anyhow, Context, Result};
use futures_util::StreamExt;
use ndarray::Array3;
use ort::execution_providers::CPUExecutionProvider;
use ort::inputs;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::TensorRef;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime};
use tokio::io::AsyncWriteExt;

use super::features::{fbank, MEL_BANDS};
use super::grouping::{normalize, VOICE_DIMS};

const MODEL_FILE: &str = "voxceleb_resnet34.onnx";
const MODEL_URL: &str = "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34/resolve/ff1ac5bca8ef11e90662b879aa923979e0bd277b/voxceleb_resnet34.onnx";
pub const MODEL_BYTES: u64 = 26_534_127;
const MODEL_SHA256: &str = "9fea6516d7ad6bf0a76c7689f5a49b65d330fad6dde96c91bb4435ffbfe056a1";

/// Shortest speech, in 10 ms frames, that gives a usable voice (1 second).
pub const MIN_FRAMES: usize = 100;
/// Longest stretch of a line that is used, in samples at 16 kHz (20 seconds).
pub const MAX_SAMPLES: usize = 20 * 16_000;

static DOWNLOADING: AtomicBool = AtomicBool::new(false);

pub fn model_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_data_dir()
        .context("No app data folder")?
        .join("models")
        .join("speakers");
    Ok(dir.join(MODEL_FILE))
}

/// Downloaded and complete. The checksum is checked when the file is downloaded.
pub fn is_downloaded<R: Runtime>(app: &AppHandle<R>) -> bool {
    model_path(app)
        .ok()
        .and_then(|p| std::fs::metadata(p).ok())
        .is_some_and(|m| m.len() == MODEL_BYTES)
}

pub fn is_downloading() -> bool {
    DOWNLOADING.load(Ordering::SeqCst)
}

/// Downloads the model, reporting (bytes so far, total). One download at a time.
pub async fn download<R: Runtime>(app: &AppHandle<R>, progress: impl Fn(u64, u64)) -> Result<()> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err(anyhow!("The voice model is already downloading."));
    }
    let result = download_inner(app, progress).await;
    DOWNLOADING.store(false, Ordering::SeqCst);
    result
}

async fn download_inner<R: Runtime>(app: &AppHandle<R>, progress: impl Fn(u64, u64)) -> Result<()> {
    let path = model_path(app)?;
    if is_downloaded(app) {
        return Ok(());
    }
    let dir = path.parent().context("No model folder")?;
    tokio::fs::create_dir_all(dir).await?;
    let partial = path.with_extension("onnx.part");

    let client = crate::model_files::client()?;
    let response = client
        .get(MODEL_URL)
        .send()
        .await
        .context("Couldn't reach Hugging Face")?
        .error_for_status()
        .context("Hugging Face refused the download")?;

    let mut file = tokio::fs::File::create(&partial).await?;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut stream = response.bytes_stream();
    loop {
        // A download that stops sending data is given up after a minute.
        let next = tokio::time::timeout(std::time::Duration::from_secs(60), stream.next()).await;
        let chunk = match next {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(_) => {
                drop(file);
                let _ = tokio::fs::remove_file(&partial).await;
                return Err(anyhow!(
                    "The download stopped. Check your connection and try again."
                ));
            }
        };
        let chunk = chunk.context("The download was interrupted")?;
        received += chunk.len() as u64;
        if received > MODEL_BYTES {
            drop(file);
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(anyhow!(
                "The download was larger than the voice model should be."
            ));
        }
        hasher.update(&chunk);
        file.write_all(&chunk).await?;
        progress(received, MODEL_BYTES);
    }
    file.flush().await?;
    drop(file);

    let digest = format!("{:x}", hasher.finalize());
    if received != MODEL_BYTES || digest != MODEL_SHA256 {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(anyhow!(
            "The downloaded voice model didn't match its checksum, so it was deleted."
        ));
    }
    tokio::fs::rename(&partial, &path).await?;
    // Records the check, so the first load doesn't hash the file again.
    crate::model_files::verify_async(path.clone(), MODEL_BYTES, MODEL_SHA256)
        .await
        .map_err(|e| anyhow!(e))?;
    log::info!("Voice model downloaded");
    Ok(())
}

pub fn delete<R: Runtime>(app: &AppHandle<R>) -> Result<()> {
    let path = model_path(app)?;
    crate::model_files::forget(&path);
    for p in [path.clone(), path.with_extension("onnx.part")] {
        if p.exists() {
            std::fs::remove_file(&p)?;
        }
    }
    Ok(())
}

pub struct VoiceModel {
    session: Session,
}

impl VoiceModel {
    pub fn load(path: &Path) -> Result<Self> {
        // Checked once against its published checksum, again only if the file changes.
        if !crate::model_files::is_verified(path, MODEL_BYTES, MODEL_SHA256) {
            crate::model_files::verify(path, MODEL_BYTES, MODEL_SHA256).map_err(|e| anyhow!(e))?;
        }
        crate::ensure_onnx_runtime_available()?;
        let session = Session::builder()?
            .with_optimization_level(GraphOptimizationLevel::Level3)?
            .with_execution_providers(vec![CPUExecutionProvider::default().build()])?
            .with_intra_threads(2)?
            .commit_from_file(path)?;
        Ok(Self { session })
    }

    /// The voice in 16 kHz mono speech, normalized to length 1, or `None` when there is less
    /// than a second of it.
    pub fn voice(&mut self, samples: &[f32]) -> Result<Option<Vec<f32>>> {
        let samples = if samples.len() > MAX_SAMPLES {
            let start = (samples.len() - MAX_SAMPLES) / 2;
            &samples[start..start + MAX_SAMPLES]
        } else {
            samples
        };
        let feats = fbank(samples);
        if feats.len() < MIN_FRAMES {
            return Ok(None);
        }
        let flat: Vec<f32> = feats.iter().flat_map(|row| row.iter().copied()).collect();
        let input = Array3::from_shape_vec((1, feats.len(), MEL_BANDS), flat)?;
        let outputs = self
            .session
            .run(inputs!["feats" => TensorRef::from_array_view(input.view())?])?;
        let embs = outputs
            .get("embs")
            .ok_or_else(|| anyhow!("The voice model gave no output"))?
            .try_extract_array::<f32>()?;
        let mut voice: Vec<f32> = embs.iter().copied().collect();
        if voice.len() != VOICE_DIMS {
            return Err(anyhow!(
                "The voice model gave {} numbers, not {}",
                voice.len(),
                VOICE_DIMS
            ));
        }
        normalize(&mut voice);
        Ok(Some(voice))
    }
}
