# System Architecture

Swaraloka is a self-contained desktop application built with [Tauri](https://tauri.app/). It combines a Rust-based backend with a React frontend, built by Vite as a static single-page app, into a single, efficient, and cross-platform application.

## High-Level Architecture Diagram

```mermaid
graph TD
    subgraph User Interface
        A["React Frontend (Vite)"]
    end

    subgraph "Core Logic (Rust)"
        B[Tauri Core]
        C[Audio Engine]
        D[Transcription Engine]
        E[Database]
        F[Summary Engine]
    end

    A -- Tauri Commands --> B
    B -- Manages --> C
    B -- Manages --> D
    B -- Manages --> E
    B -- Manages --> F
```

## Component Details

### Frontend (React, built with Vite)

*   Provides the user interface for managing meetings, displaying transcriptions, and configuring the application.
*   Communicates with the Rust core through Tauri's command system.
*   Vite builds a static single-page app into `frontend/out`, which Tauri loads as `frontendDist`. [App.tsx](../frontend/src/App.tsx) holds the provider tree and the routes (`/`, `/meeting-details`, `/settings`; any other path shows Home); [navigation.ts](../frontend/src/lib/navigation.ts) is a small history-based router. History routing (not hash routing) is required because the tray navigates with `window.location.assign('/settings')`.
*   Settings, onboarding, audio import, model settings and the summary editor and renderer are lazy-loaded chunks. Summaries are shown and edited as markdown.

### Backend (Rust Core)

*   **Tauri Core:** The heart of the application, responsible for managing the window, handling events, and exposing the Rust core to the frontend.
*   **Audio Engine:** Captures audio from the microphone and system, processes it, and prepares it for transcription.
*   **Transcription Engine:** Uses local speech-to-text models (Whisper or Parakeet) to transcribe the captured audio. It can be accelerated with a GPU.
*   **Database:** A local SQLite database that stores meeting metadata, transcripts, and summaries.
*   **Summary Engine:** Generates meeting summaries using various Large Language Models (LLMs), including local models via Ollama.

## Frontend and Native Communication

The application uses Tauri commands and events, not a separate server process.

- Frontend code calls Rust commands with `invoke` from `@tauri-apps/api/core`. Command registration lives in [lib.rs](../frontend/src-tauri/src/lib.rs); implementations delegate to the relevant Rust service.
- Rust emits events through Tauri, and frontend listeners update React state. Check the current command arguments and event payloads before changing either side of the interface.
- [SidebarProvider.tsx](../frontend/src/components/Sidebar/SidebarProvider.tsx) manages meeting navigation and summary polling, and uses the recording-state context. Preserve the existing state ownership rather than introducing a second source of truth.

## Audio Pipeline

[pipeline.rs](../frontend/src-tauri/src/audio/pipeline.rs) receives asynchronous microphone and system-audio chunks, converts input to mono, resamples when necessary, and buffers samples for mixing.

The mixed audio has two consumers with different requirements:

- **Recording:** mixed audio is sent to [recording_saver.rs](../frontend/src-tauri/src/audio/recording_saver.rs), which uses incremental saving and tracks recording metadata and transcript segments.
- **Transcription:** [vad.rs](../frontend/src-tauri/src/audio/vad.rs) selects speech segments and resamples them for the transcription workers. Silence filtering must not remove audio from the recording output.

The input-processing target is 48 kHz; VAD-selected transcription segments are sent at 16 kHz. Timing and buffering settings belong to the implementation, so inspect the current code rather than assuming a fixed mixing-window duration. During shutdown, the pipeline drains its channel and flushes remaining speech before completing.

On Linux, [pulse_linux.rs](../frontend/src-tauri/src/audio/capture/pulse_linux.rs) captures microphone and system audio through the PulseAudio protocol, including on PipeWire. It dispatches pending mainloop events in bounded nonblocking bursts, sleeping only when idle, so capture can keep up without starving sample delivery or stop checks.

For audio changes, start in the relevant subsystem:

- Device discovery and platform configuration: [devices/](../frontend/src-tauri/src/audio/devices/).
- Stream capture and platform integration: [capture/](../frontend/src-tauri/src/audio/capture/) and [stream.rs](../frontend/src-tauri/src/audio/stream.rs).
- Recording lifecycle: [recording_manager.rs](../frontend/src-tauri/src/audio/recording_manager.rs) and [recording_commands.rs](../frontend/src-tauri/src/audio/recording_commands.rs).
- Mixing and speech segmentation: [pipeline.rs](../frontend/src-tauri/src/audio/pipeline.rs) and [vad.rs](../frontend/src-tauri/src/audio/vad.rs).
- Provider dispatch and transcript emission: [transcription/](../frontend/src-tauri/src/audio/transcription/).

## Transcription and Model Management

Local speech recognition is implemented through the Whisper and Parakeet providers under [audio/transcription/](../frontend/src-tauri/src/audio/transcription/). Whisper model discovery, downloads, loading, and cached context are managed by [whisper_engine.rs](../frontend/src-tauri/src/whisper_engine/whisper_engine.rs).

Model directories and acceleration behavior depend on application configuration and the compiled backend. Use the current initialization and loading code as the source of truth rather than hardcoding storage paths or assuming runtime GPU fallback. See the [build instructions](BUILDING.md) and [GPU acceleration guide](GPU_ACCELERATION.md) for platform setup.

## Memory Tiers

[memory_tier.rs](../frontend/src-tauri/src/memory_tier.rs) picks a tier from total RAM on first run: under 12 GB is **Lite**, under 22 GB is **Standard**, and anything larger is **Max**. The user can choose a tier under Settings > General; the choice is saved in `memory_tier.json` through the store plugin.

| | Lite | Standard | Max |
| --- | --- | --- | --- |
| Memory target | about 2 GB | about 4 GB | about 8 GB |
| Speech model | Whisper small (q5_1) | Parakeet TDT 0.6B v3 (int8) | Whisper large-v3-turbo (q5_0) |
| Summary model | Qwen 3.5 2B | Qwen 3.5 4B | Qwen 3.5 4B |
| Summary context, at most | 8,192 tokens | 8,192 tokens | 16,384 tokens |
| Summary answer, at most | 2,048 tokens | 2,048 tokens | 4,096 tokens |
| Summary model after use | released at once | kept for 5 minutes | kept for 5 minutes |

On x86 CPUs without AVX2, Standard uses Whisper small, because Parakeet's runtime needs AVX2.

The tier sets which models onboarding downloads and how much memory the built-in summary model may use. Changing the tier in Settings changes the limits at once; the tier's models are offered, and each is switched only after it has downloaded.

Peak memory stays near the target because the speech model and a local summary model are never loaded together:

* Stopping a recording unloads the speech model before the recording flag clears.
* A summary that runs on this computer (built-in or Ollama) waits while a recording runs. The summary status reads `waiting` until then.
* Starting a recording releases an idle summary model.

`llama-helper` sizes each summary context to the prompt and answer, up to the tier's limit, rather than reserving the full window. It reads the prompt in 512-token batches and stores its cache at 8-bit precision (q8_0), falling back to 16-bit where the GPU backend does not support it. Long transcripts are split so that each part fits the tier's context.

A live memory watchdog, GPU memory detection, and builds for older Windows CPUs are planned for later M1 work.

## Privacy

[privacy/](../frontend/src-tauri/src/privacy/) holds three pieces, set under Settings › Privacy and saved in `privacy.json` through the store plugin.

**Deleting meetings.** `api_delete_meeting` and scheduled deletion share `privacy::delete_meeting`: it deletes the rows, runs `PRAGMA wal_checkpoint(TRUNCATE)` so deleted text leaves the write-ahead log, and removes the files Swaraloka wrote in the meeting folder (`audio.*`, `transcripts.json`, `metadata.json`, `.checkpoints/`). Other files are left alone, the folder is removed only once it is empty, and a folder that another meeting also points to is kept. A file that can't be removed (for example one open in another app) doesn't stop the rest; the activity entry records how many were left. Every connection sets `PRAGMA secure_delete=ON`. Scheduled deletion runs a minute after start and then every 6 hours, never while recording or re-transcribing; it can delete whole meetings, or only their audio. Settings shows what a shorter time would delete before saving it.

**Activity log.** `activity_log` is append-only. Each entry holds the time, who did it (`you` or `app`), an action such as `meeting.deleted` or `summary.requested`, an optional meeting id, and details without meeting content (provider and model names, counts, a meeting's date). Its `hash` is SHA-256 over the previous entry's hash and the entry's canonical JSON, so **Check** finds the first entry that was changed, removed or reordered. Someone with full access to the database could rewrite the whole chain; an exported copy is the reference.

**Encryption.** On macOS and Windows, SQLite is replaced by SQLCipher (`libsqlite3-sys` with `bundled-sqlcipher`: CommonCrypto on macOS, bundled OpenSSL on Windows). Turning encryption on or off is saved and applied the next time the app opens, before the pool is created: `encryption::prepare` exports the database with `sqlcipher_export` into a new file, checks it opens with the same tables, and renames it over the original in one step. If `privacy.json` is missing or has no readable choice, the database is left as it is. If the key can't be read, the app shows why and quits rather than opening an empty library. The 256-bit key is random and kept in the system keychain through the `keyring` crate; it is passed as a raw key, so no password stretching runs. A half-finished change is safe to repeat: the original file is replaced only after the copy checks out, and a key already in the keychain is reused. Meeting folders (recordings, `transcripts.json`, `metadata.json`) are not encrypted, so recordings can still be played and re-transcribed; FileVault or BitLocker covers them. Removed files and the replaced database are deleted, not overwritten, so their contents can stay in free disk space.

