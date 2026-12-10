//! The model files Swaraloka can download, each pinned to one Hugging Face commit with its
//! exact size and SHA-256, and the checks that keep a file that doesn't match from ever being
//! loaded.
//!
//! A download goes to its pinned commit over https, follows redirects only to Hugging Face's
//! own hosts, and is hashed before it is marked ready. A verified file gets a small
//! `<file>.verified` note with its hash, size and modification time. Before a model loads,
//! that note is compared with the file; a file without one (downloaded by an earlier version)
//! or changed since is hashed again first.
//!
//! The Parakeet files and the speaker voice model keep their pinned sizes and hashes next to
//! their own code (`parakeet_engine.rs`, `speakers/model.rs`) and use the checks here.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use sha2::{Digest, Sha256};

/// One downloadable file: where it comes from (a fixed commit), how big it is, its SHA-256,
/// and its license.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pinned {
    pub file: &'static str,
    pub url: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
    pub license: &'static str,
}

macro_rules! hf {
    ($repo:literal, $rev:literal, $file:expr) => {
        concat!("https://huggingface.co/", $repo, "/resolve/", $rev, "/", $file)
    };
}

macro_rules! whisper {
    ($name:literal, $bytes:literal, $sha:literal) => {
        Pinned {
            file: concat!("ggml-", $name, ".bin"),
            url: hf!(
                "ggerganov/whisper.cpp",
                "5359861c739e955e79d9a303bcbc70fb988958b1",
                concat!("ggml-", $name, ".bin")
            ),
            bytes: $bytes,
            sha256: $sha,
            license: "MIT",
        }
    };
}

/// Whisper models, by the name the app uses for them (`tiny`, `large-v3-turbo`, ...).
const WHISPER: &[(&str, Pinned)] = &[
    ("tiny", whisper!("tiny", 77_691_713, "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21")),
    ("base", whisper!("base", 147_951_465, "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe")),
    ("small", whisper!("small", 487_601_967, "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b")),
    ("medium", whisper!("medium", 1_533_763_059, "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208")),
    ("large-v3-turbo", whisper!("large-v3-turbo", 1_624_555_275, "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69")),
    ("large-v3", whisper!("large-v3", 3_095_033_483, "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2")),
    ("tiny-q5_1", whisper!("tiny-q5_1", 32_152_673, "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7")),
    ("base-q5_1", whisper!("base-q5_1", 59_707_625, "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898")),
    ("small-q5_1", whisper!("small-q5_1", 190_085_487, "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb")),
    ("medium-q5_0", whisper!("medium-q5_0", 539_212_467, "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f")),
    ("large-v3-turbo-q5_0", whisper!("large-v3-turbo-q5_0", 574_041_195, "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2")),
    ("large-v3-q5_0", whisper!("large-v3-q5_0", 1_081_140_203, "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1")),
];

/// Built-in summary models, by their file name on disk.
const SUMMARY: &[Pinned] = &[
    Pinned {
        file: "Qwen3.5-2B-Q4_K_M.gguf",
        url: hf!("unsloth/Qwen3.5-2B-GGUF", "f6d5376be1edb4d416d56da11e5397a961aca8ae", "Qwen3.5-2B-Q4_K_M.gguf"),
        bytes: 1_280_835_840,
        sha256: "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223",
        license: "Apache-2.0",
    },
    Pinned {
        file: "Qwen3.5-4B-Q4_K_M.gguf",
        url: hf!("unsloth/Qwen3.5-4B-GGUF", "e87f176479d0855a907a41277aca2f8ee7a09523", "Qwen3.5-4B-Q4_K_M.gguf"),
        bytes: 2_740_937_888,
        sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4",
        license: "Apache-2.0",
    },
    Pinned {
        file: "gemma-4-E4B-it-Q4_K_M.gguf",
        url: hf!("unsloth/gemma-4-E4B-it-GGUF", "bfc15c382204943c3a8fff0c750b94ae2364d7a3", "gemma-4-E4B-it-Q4_K_M.gguf"),
        bytes: 4_977_171_584,
        sha256: "85a896a047553e842f25297ee5b031d64ff30147d9c4af17b1e4b394cd1fab87",
        license: "Apache-2.0",
    },
    Pinned {
        file: "gemma-4-E2B-it-Q4_K_M.gguf",
        url: hf!("unsloth/gemma-4-E2B-it-GGUF", "0314792d7f1f7e229411f620751375812bb9faf2", "gemma-4-E2B-it-Q4_K_M.gguf"),
        bytes: 3_106_738_272,
        sha256: "740185b21d22ceb83a11c3aa62ad5842ef32c70f6096d756bbee85a1e4ec34b8",
        license: "Apache-2.0",
    },
    Pinned {
        file: "gemma-3-4b-it-Q4_K_M.gguf",
        url: hf!("bartowski/google_gemma-3-4b-it-GGUF", "71506238f970075ca85125cd749c28b1b0eee84e", "google_gemma-3-4b-it-Q4_K_M.gguf"),
        bytes: 2_489_758_112,
        sha256: "4996030242583a40aa151ff93f49ed787ac8c25e4120c3ae4588b2e2a7d1ae94",
        license: "Gemma Terms of Use",
    },
    Pinned {
        file: "gemma-3-1b-it-Q8_0.gguf",
        url: hf!("bartowski/google_gemma-3-1b-it-GGUF", "116f76234503685a98f572982177b11d44ec8ff1", "google_gemma-3-1b-it-Q8_0.gguf"),
        bytes: 1_069_306_624,
        sha256: "375e12a4a18929a641f9744b060d4a7cf4e279530750555828ec0c117870bc96",
        license: "Gemma Terms of Use",
    },
];

pub fn whisper(name: &str) -> Option<&'static Pinned> {
    WHISPER.iter().find(|(n, _)| *n == name).map(|(_, p)| p)
}

/// The summary model saved as `gguf_file`.
pub fn summary(gguf_file: &str) -> Option<&'static Pinned> {
    SUMMARY.iter().find(|p| p.file == gguf_file)
}

/// Hosts a model download may be served from or redirected to.
fn allowed_host(host: &str) -> bool {
    host == "huggingface.co"
        || host == "hf.co"
        || host.ends_with(".huggingface.co")
        || host.ends_with(".hf.co")
}

/// The HTTP client for model downloads: https only, at most 10 redirects, and each one only
/// to a Hugging Face host over https.
pub fn client() -> reqwest::Result<reqwest::Client> {
    builder().build()
}

/// [`client`]'s settings, for a downloader that adds its own (timeouts, pooling).
pub fn builder() -> reqwest::ClientBuilder {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        let ok = attempt.url().scheme() == "https"
            && attempt.url().host_str().is_some_and(allowed_host);
        if attempt.previous().len() >= 10 {
            attempt.error("Too many redirects")
        } else if ok {
            attempt.follow()
        } else {
            attempt.error("The download was redirected away from Hugging Face")
        }
    });
    reqwest::Client::builder()
        .user_agent(concat!("Swaraloka/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(30))
        // Tests serve fake models from a local http server.
        .https_only(!cfg!(test))
        .redirect(policy)
}

/// Size and SHA-256 (lowercase hex) of a file. Reads the whole file: call it off async workers.
pub fn sha256_file(path: &Path) -> std::io::Result<(u64, String)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
        total += n as u64;
    }
    Ok((total, format!("{:x}", hasher.finalize())))
}

fn stamp_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".verified");
    path.with_file_name(name)
}

/// What the note for a verified file says: its hash, size and modification time.
fn stamp_line(path: &Path, sha256: &str) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{sha256} {} {modified}", meta.len()))
}

/// Whether the file was verified and hasn't changed since (same size and modification time).
pub fn is_verified(path: &Path, bytes: u64, sha256: &str) -> bool {
    let size_ok = std::fs::metadata(path).is_ok_and(|m| m.len() == bytes);
    size_ok
        && std::fs::read_to_string(stamp_path(path))
            .ok()
            .zip(stamp_line(path, sha256))
            .is_some_and(|(saved, now)| saved.trim() == now)
}

/// Hashes the file and, if it matches, records that it was verified. Blocking.
pub fn verify(path: &Path, bytes: u64, sha256: &str) -> Result<(), String> {
    let _ = std::fs::remove_file(stamp_path(path));
    let on_disk = std::fs::metadata(path)
        .map_err(|e| format!("Couldn't read the model file: {e}"))?
        .len();
    if on_disk != bytes {
        return Err(format!(
            "The model file is {on_disk} bytes, but should be {bytes}. Delete it and download it again."
        ));
    }
    let (size, digest) = sha256_file(path).map_err(|e| format!("Couldn't read the model file: {e}"))?;
    if size != bytes {
        return Err(format!(
            "The model file is {size} bytes, but should be {bytes}. Delete it and download it again."
        ));
    }
    if !digest.eq_ignore_ascii_case(sha256) {
        return Err("The model file doesn't match its published checksum. Delete it and download it again.".into());
    }
    if let Some(line) = stamp_line(path, sha256) {
        if let Err(e) = std::fs::write(stamp_path(path), line) {
            // Without the note the file is just hashed again before its next load.
            log::warn!("Couldn't record a verified model: {e}");
        }
    }
    Ok(())
}

/// [`verify`] on a blocking thread.
pub async fn verify_async(path: PathBuf, bytes: u64, sha256: &'static str) -> Result<(), String> {
    tokio::task::spawn_blocking(move || verify(&path, bytes, sha256))
        .await
        .map_err(|e| format!("Model check stopped: {e}"))?
}

/// Before loading a model: instant for a file verified since it last changed, otherwise a
/// full hash (once, for files an earlier version downloaded).
pub async fn check_before_load(path: &Path, bytes: u64, sha256: &'static str) -> Result<(), String> {
    if is_verified(path, bytes, sha256) {
        return Ok(());
    }
    log::info!("Checking a model file's checksum before first use");
    verify_async(path.to_path_buf(), bytes, sha256).await
}

/// Removes the note for a file that is deleted or replaced.
pub fn forget(path: &Path) {
    let _ = std::fs::remove_file(stamp_path(path));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_entry_is_pinned_to_a_commit_over_https() {
        let all = WHISPER.iter().map(|(_, p)| p).chain(SUMMARY.iter());
        for p in all {
            assert!(p.url.starts_with("https://huggingface.co/"), "{}", p.url);
            assert!(!p.url.contains("/resolve/main/"), "{}", p.url);
            let rev = p.url.split("/resolve/").nth(1).unwrap().split('/').next().unwrap();
            assert_eq!(rev.len(), 40, "{}", p.url);
            assert_eq!(p.sha256.len(), 64);
            assert!(p.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
            assert!(p.bytes > 1_000_000);
        }
        for (name, p) in WHISPER {
            assert_eq!(p.file, format!("ggml-{name}.bin"));
            assert!(p.url.ends_with(p.file));
        }
    }

    #[test]
    fn only_hugging_face_hosts_are_allowed() {
        assert!(allowed_host("huggingface.co"));
        assert!(allowed_host("cdn-lfs.huggingface.co"));
        assert!(allowed_host("cas-bridge.xethub.hf.co"));
        assert!(!allowed_host("huggingface.co.example.com"));
        assert!(!allowed_host("evilhuggingface.co"));
        assert!(!allowed_host("example.com"));
    }

    #[test]
    fn a_file_is_verified_once_and_rechecked_after_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.bin");
        std::fs::write(&path, b"swaraloka").unwrap();
        let (bytes, sha) = sha256_file(&path).unwrap();
        let sha: &'static str = Box::leak(sha.into_boxed_str());

        assert!(!is_verified(&path, bytes, sha));
        verify(&path, bytes, sha).unwrap();
        assert!(is_verified(&path, bytes, sha));

        // Same size, different content and time: no longer counts as verified.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&path, b"swaralokb").unwrap();
        assert!(!is_verified(&path, bytes, sha));
        assert!(verify(&path, bytes, sha).is_err());
        assert!(!stamp_path(&path).exists());

        assert!(verify(&path, bytes + 1, sha).is_err());
    }
}
