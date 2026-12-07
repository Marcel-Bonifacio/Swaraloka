# Swaraloka

Swaraloka is a lightweight, private, local-first meeting assistant for the desktop. It records your microphone and system audio, transcribes on your device with Whisper or Parakeet, and writes summaries with a local model or an AI provider you choose. It has no telemetry, no analytics and no vendor account. Swaraloka is a fork of [Meetily](https://github.com/Zackriya-Solutions/meetily) by Zackriya Solutions.

## Status

Pre-alpha. Milestone M0 (fork, rebrand, remove dead code and telemetry) is in progress. There are no Swaraloka releases yet, the app has no auto-updater, and builds are unsigned. Expect breaking changes.

## Goals

- **Three memory tiers:** Lite (about 2 GB RAM), Standard (about 4 GB) and Max (about 8 GB).
- **Older hardware:** usable on older laptops, including GPUs with 6 GB of VRAM or less.
- **Platforms:** Apple Silicon macOS and Windows 11 are first-class. Linux is community-maintained.
- **Security:** harden the Rust core and the boundary between the UI and native code.
- **Privacy:** no telemetry, no analytics, no account. Audio and transcripts stay on your device unless you configure a cloud AI provider.
- **Open features:** open re-implementations of features found in paid meeting tools such as Meetily PRO, written from scratch, without copying PRO code or bypassing any licence.

These are goals, not shipped features.

## Build from source

Prerequisites: Rust (stable), Node.js 18 or later, and pnpm 9.15.9. On macOS, install full Xcode from the App Store and select it with `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`; the Command Line Tools alone are not enough, because the build script of the `cidre` audio dependency runs `xcodebuild`. On Windows, Visual Studio Build Tools with the C++ workload. Linux needs the packages listed in [docs/building_in_linux.md](docs/building_in_linux.md).

```bash
git clone https://github.com/Marcel-Bonifacio/swaraloka
cd swaraloka

# 1. Build and stage the llama-helper sidecar (see docs/BUILDING.md for the exact paths)
rustc -vV   # note the "host:" triple
mkdir -p frontend/src-tauri/binaries
#    For tauri:dev, a debug helper is enough:
cargo build -p llama-helper
cp target/debug/llama-helper frontend/src-tauri/binaries/llama-helper-<host-triple>
#    For tauri:build, stage a release helper instead (a debug helper makes local summaries much slower):
cargo build -p llama-helper --release
cp target/release/llama-helper frontend/src-tauri/binaries/llama-helper-<host-triple>

# 2. Install UI dependencies (newer pnpm versions reject the lockfile overrides)
cd frontend
npx -y pnpm@9.15.9 install --frozen-lockfile

# 3. Run the desktop app in development mode, or build it
npx -y pnpm@9.15.9 run tauri:dev
npx -y pnpm@9.15.9 run tauri:build
```

On Windows the helper is `llama-helper.exe` and the staged name ends in `.exe`. More detail, including GPU options and log locations:

- [Building from source](docs/BUILDING.md)
- [Building on Linux](docs/building_in_linux.md)
- [GPU acceleration](docs/GPU_ACCELERATION.md)
- [Architecture](docs/architecture.md)

## Privacy

See [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents should read [AGENTS.md](AGENTS.md).

## Credits and licence

Swaraloka is based on [Meetily](https://github.com/Zackriya-Solutions/meetily) by Zackriya Solutions and its contributors. Meetily credits code borrowed from [whisper.cpp](https://github.com/ggerganov/whisper.cpp), [Screenpipe](https://github.com/mediar-ai/screenpipe) and [transcribe-rs](https://crates.io/crates/transcribe-rs), NVIDIA for the Parakeet model, and [istupakov](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) for its ONNX conversion. Swaraloka is built with [Tauri](https://tauri.app/).

Swaraloka is released under the [MIT licence](LICENSE.md). It is not affiliated with or endorsed by Zackriya Solutions; see [NOTICE.md](NOTICE.md).
