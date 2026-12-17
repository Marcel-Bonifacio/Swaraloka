<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg">
    <img src="assets/readme/hero-light.svg" width="100%" alt="Swaraloka. Meeting notes that stay on your computer. Record a call, read the transcript as it happens, get a summary when it ends. macOS and Windows 11, MIT licence, pre-alpha.">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/showcase-dark.png">
    <img src="assets/readme/showcase-light.png" width="100%" alt="Two Swaraloka windows. Behind: a finished meeting with its summary, decisions and action items. In front: a recording in progress with the live transcript.">
  </picture>
  <br>
  <sub>Screens from a development build, with sample data.</sub>
</p>

Swaraloka is a desktop app for meetings. It records your microphone and the other side of the call, writes the transcript while you talk, and summarizes the meeting when it ends. Everything is stored on your computer, and there is no account to create. Nothing is uploaded unless you pick a cloud provider for summaries.

The name comes from Sanskrit: *swara* (voice, tone) and *loka* (world, place).

## What it does

- **Records both sides of a call.** Microphone and system audio are captured together, so Zoom, Teams, Meet and other apps work without a bot joining the call. You can pause and resume.
- **Notices when a call starts.** When Zoom, Teams, a browser or another app starts using the microphone, Swaraloka offers to record with one click. It only checks which apps use the microphone, never what they hear. Turn it off in Settings.
- **Transcribes on your computer.** Choose [Whisper](https://github.com/ggerganov/whisper.cpp) or [Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3). The transcript appears while you record. Pick the spoken language, or let the model detect it.
- **Puts names to voices.** While you record, lines are marked as yours or the other side's. After the meeting, Swaraloka tells the other voices apart, and once you name someone it recognises them in later meetings. This uses a 26.5 MB voice model you download in Settings, and runs on your computer.
- **Summarizes with the model you pick.** A built-in local model, [Ollama](https://ollama.com) on your own machine, or a cloud provider with your own key: OpenAI, Anthropic, Groq, OpenRouter, or any OpenAI-compatible endpoint.
- **Uses templates.** Templates cover a standard meeting, a daily standup, a project sync, a retrospective, a sales or client call, and a therapy session. You can edit a summary after it is written.
- **Learns your words.** Add names and terms, and the ways they tend to be misheard, so transcripts spell them your way. Optionally, a second, more accurate model transcribes each recording again after the meeting, before the summary is written.
- **Imports recordings.** Transcribe an existing MP4, M4A, WAV, MP3, FLAC, OGG, AAC, MKV, WebM or WMA file, or re-transcribe a meeting with another model or language.
- **Keeps a searchable library.** Meetings live in a local SQLite database and can be searched by transcript text.
- **Answers questions about past meetings.** Ask what was decided or who agreed to what. The answer comes from the built-in model or Ollama and cites the transcript and summary passages it used, so nothing leaves your computer.
- **Recovers interrupted recordings.** Audio is saved in checkpoints, so a crash or power cut does not lose the meeting.
- **Keeps recordings small.** Meetings are saved as Opus audio, about 15 MB an hour.
- **Forgets on a schedule.** Delete meetings or only their recordings after a time you choose, encrypt the meetings database with a key kept in the Keychain or Windows Credential Manager, and see a log of deletions, summaries and setting changes.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/how-it-works-dark.svg">
    <img src="assets/readme/how-it-works-light.svg" width="100%" alt="Microphone and system audio are mixed. The mix goes two ways: to a recording file, and through a speech filter to the transcript, which then goes to the summary. The recording, transcript and summary are all saved on this computer.">
  </picture>
</p>

1. Your microphone and the call's audio are mixed into one stream.
2. The full mix is saved as the recording.
3. A copy with the silence removed goes to Whisper or Parakeet, which write the transcript.
4. When the meeting ends, the transcript goes to the summary model you picked.
5. The recording, transcript and summary are saved in a local library.

The interface is a React app. A Rust core built on [Tauri 2](https://tauri.app/) handles audio, files, keys and network calls. More in [architecture](docs/architecture.md).

## Privacy

- No telemetry, analytics or crash reporting.
- No account, licence check or vendor server.
- No auto-updater, so the app never checks for updates in the background.
- The network is used only for model downloads you start, for the summary provider you set up, and for [webhooks](docs/WEBHOOKS.md) if you add one. With a local model and no webhooks, nothing leaves your computer.

Details are in the [privacy policy](PRIVACY_POLICY.md).

## Status

Swaraloka is **pre-alpha**. It is a fork of [Meetily](https://github.com/Zackriya-Solutions/meetily) 0.5.0, and the features above come from that release. Download a build from [Releases](https://github.com/Marcel-Bonifacio/Swaraloka/releases) or build from source, and expect breaking changes. Builds are unsigned: on macOS, open the app once, then choose Open Anyway in System Settings > Privacy & Security; on Windows, choose More info > Run anyway.

| Milestone | Plan |
| --- | --- |
| **M0** | Rebrand; remove telemetry, the updater and dead code; harden the boundary between the UI and the Rust core; a lighter monochrome UI built with Vite. |
| **M1** | Memory tiers: **Lite** (about 2 GB RAM), **Standard** (about 4 GB) and **Max** (about 8 GB), for older laptops with 6 GB of VRAM or less. |
| **M2** | Speaker names, a template editor, export to Markdown, DOCX and PDF, and full-text search. |
| **M3** | Action items across meetings, meeting detection, and local integrations (CLI, MCP server, webhooks). |
| **M4** | Calendar integration, and answers to questions about past meetings, worked out on your computer. |

Features that paid tools such as Meetily PRO sell are written from scratch here. No PRO code is copied and no licence is bypassed.

### Platforms

| Platform | Support |
| --- | --- |
| macOS on Apple Silicon | Main target, checked in CI |
| Windows 11 x64 | Main target, checked in CI |
| Windows 11 ARM64 | Planned |
| Linux | Community-maintained, see [building on Linux](docs/building_in_linux.md) |

## Build from source

You need Rust (stable), Node.js 20.19 or later (or 22.12 or later), and pnpm 9.15.9.

- **macOS:** full Xcode from the App Store, selected with `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`. The Command Line Tools alone are not enough, because the `cidre` audio dependency runs `xcodebuild`.
- **Windows:** Visual Studio Build Tools with the C++ workload.

```bash
git clone https://github.com/Marcel-Bonifacio/Swaraloka
cd Swaraloka

# 1. Build and stage the llama-helper sidecar (see docs/BUILDING.md for the exact paths)
rustc -vV   # note the "host:" triple
mkdir -p frontend/src-tauri/binaries
cargo build -p llama-helper --release
cp target/release/llama-helper frontend/src-tauri/binaries/llama-helper-<host-triple>

# 2. Install UI dependencies with the pnpm version the lockfile was made with
cd frontend
npx -y pnpm@9.15.9 install --frozen-lockfile

# 3. Run the desktop app in development mode, or build it
npx -y pnpm@9.15.9 run tauri:dev
npx -y pnpm@9.15.9 run tauri:build
```

On Windows the helper is `llama-helper.exe`, and its staged name ends in `.exe`. A debug helper (`cargo build -p llama-helper`) is enough for `tauri:dev`. Release builds need the release helper, or local summaries run much slower.

Further reading: [building from source](docs/BUILDING.md) (GPU options, log locations) and [GPU acceleration](docs/GPU_ACCELERATION.md).

### Project layout

```
frontend/
├── src/          React UI: renders state and calls native commands
└── src-tauri/    Rust core (Tauri 2): audio capture, mixing and VAD, transcription,
                  summaries, SQLite storage, and every file, network and process call
llama-helper/     Sidecar process that runs the built-in summary model
assets/readme/    Images used in this README
docs/             Build guides, architecture notes and brand files
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Use synthetic or redacted examples in issues and pull requests, and never attach private recordings or transcripts.

## Credits and licence

Swaraloka is based on [Meetily](https://github.com/Zackriya-Solutions/meetily) by Zackriya Solutions and its contributors. Meetily credits code borrowed from [whisper.cpp](https://github.com/ggerganov/whisper.cpp), [Screenpipe](https://github.com/mediar-ai/screenpipe) and [transcribe-rs](https://crates.io/crates/transcribe-rs), NVIDIA for the Parakeet model, and [istupakov](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) for its ONNX conversion. Speaker recognition uses the [WeSpeaker](https://github.com/wenet-e2e/wespeaker) ResNet34 model trained on VoxCeleb ([Apache License 2.0](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34)), downloaded only when you ask for it. The wordmark is set in [Inter](https://rsms.me/inter/) (SIL Open Font License).

Swaraloka is released under the [MIT licence](LICENSE.md). It is not affiliated with or endorsed by Zackriya Solutions; see [NOTICE.md](NOTICE.md).
