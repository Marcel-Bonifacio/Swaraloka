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

### Vocabulary and the second pass

[tuning/](../frontend/src-tauri/src/tuning/) holds the custom vocabulary and the second-pass choice (stored in `transcription-tuning.json`). Whisper gets the terms as prompt tokens (at most 200, built from the first terms that fit in 600 characters); a result that is the whole prompt, or three or more of its terms in prompt order, is dropped, because Whisper can repeat its prompt on noise. Every engine's output, live, re-transcribed or imported, is then corrected: a whole-word, case-insensitive match of a term or one of its other spellings is replaced with the term as written. A term that reads like a capitalised word (Will, May) is not re-capitalised when only its first letter differs, and in scripts written without spaces (Chinese, Japanese, Thai and similar) terms are found inside running text.

The second pass reuses re-transcription: after the meeting is saved, `tuning_start_second_pass` re-transcribes its recording with the chosen model, unless it is the model used while recording, the folder has no recording, or a recording, import or re-transcription is already running. It waits for a built-in summary that is running, and imports wait for it. The meeting page holds the automatic summary until the pass ends; the meeting is remembered, so the summary is still made if the page is opened again later. `second-pass-finished` is sent however the pass ends.

A re-transcription takes the speech model under the engine lifecycle lock, after checking that no recording or import has it; a recording starting at the same moment holds that lock until it is marked as recording. Starting a recording cancels any re-transcription and waits only while one holds the model (a model load or one segment, then the unload; up to a minute). A stopped pass keeps the first transcript, since the transcript is only replaced at the end, and so does a pass whose result is empty.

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
* A summary that runs on this computer (built-in or Ollama) waits while a recording or re-transcription runs. The summary status reads `waiting` until then.
* Starting a recording releases an idle summary model.

`llama-helper` sizes each summary context to the prompt and answer, up to the tier's limit, rather than reserving the full window. It reads the prompt in 512-token batches and stores its cache at 8-bit precision (q8_0), falling back to 16-bit where the GPU backend does not support it. Long transcripts are split so that each part fits the tier's context.

A live memory watchdog, GPU memory detection, and builds for older Windows CPUs are planned for later M1 work.
