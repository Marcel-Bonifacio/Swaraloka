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
*   Vite builds a static single-page app into `frontend/out`, which Tauri loads as `frontendDist`. [App.tsx](../frontend/src/App.tsx) holds the provider tree and the routes (`/`, `/meeting-details`, `/settings`, `/calendar`; any other path shows Home); [navigation.ts](../frontend/src/lib/navigation.ts) is a small history-based router. History routing (not hash routing) is required because the tray navigates with `window.location.assign('/settings')`.
*   Settings, the calendar, onboarding, audio import, model settings and the summary editor and renderer are lazy-loaded chunks. Summaries are shown and edited as markdown.
*   **Organizing meetings:** the sidebar groups meetings by date, by folder or not at all, and sorts them by date, title or length; the choice is saved in local storage. Folders live in the `folders` table and can be nested up to 8 levels; `meetings.folder_id` puts a meeting in one folder (unrelated to `meetings.folder_path`, the recording's folder on disk). Deleting a folder moves its meetings and folders up a level. The rules are in [folder.rs](../frontend/src-tauri/src/database/repositories/folder.rs), the commands in [folders.rs](../frontend/src-tauri/src/folders.rs). The calendar page ([calendar/page.tsx](../frontend/src/app/calendar/page.tsx)) shows meetings by the day they were recorded, next to events from connected calendars.
*   **Google and Microsoft accounts** ([accounts/](../frontend/src-tauri/src/accounts/)): opt-in in Settings > Accounts. Sign-in is OAuth 2.0 with PKCE through the system browser and a one-time loopback listener on 127.0.0.1 ([oauth.rs](../frontend/src-tauri/src/accounts/oauth.rs)). Each user enters their own Google OAuth client ("Desktop app") or Microsoft app registration; a build can include defaults through the `SWARALOKA_GOOGLE_CLIENT_ID`, `SWARALOKA_GOOGLE_CLIENT_SECRET` and `SWARALOKA_MICROSOFT_CLIENT_ID` environment variables at compile time. Refresh tokens live in the system credential store, in an entry of their own so they fit Windows' 2560-byte limit ([store.rs](../frontend/src-tauri/src/accounts/store.rs)); access tokens only in memory. Scopes, besides `openid email` for the account's address: Google `calendar.readonly` and `drive.file` (only files the app creates); Microsoft `Calendars.Read`, `User.Read` and `offline_access` (no mail access), on the `common` tenant so work, school and personal accounts all work. Network calls happen in Rust; the webview never sees a token.

### Backend (Rust Core)

*   **Tauri Core:** The heart of the application, responsible for managing the window, handling events, and exposing the Rust core to the frontend.
*   **Audio Engine:** Captures audio from the microphone and system, processes it, and prepares it for transcription.
*   **Transcription Engine:** Uses local speech-to-text models (Whisper or Parakeet) to transcribe the captured audio. It can be accelerated with a GPU.
*   **Database:** A local SQLite database that stores meeting metadata, transcripts, and summaries.
*   **Search:** A full-text index in the same database covers meeting titles, transcripts and summaries. Database triggers keep it current, so every write path updates it. It uses SQLite's trigram tokenizer, which matches part of a word in any language and ignores case and accents. A meeting matches when it contains every word of the search, and words shorter than three characters fall back to `LIKE`. See [search.rs](../frontend/src-tauri/src/database/repositories/search.rs).
*   **Export:** A meeting can be saved as Markdown or Word, or printed (and saved as PDF from the print dialog), from the meeting's More menu. The UI builds one Markdown text; [export/](../frontend/src-tauri/src/export/) writes it as is or turns it into a .docx with the existing `zip` crate, and only after the user picks a location in the save dialog. PDF uses the system print dialog, so text in any script prints with the system's fonts.
*   **Summary Engine:** Generates meeting summaries using various Large Language Models (LLMs), including local models via Ollama.
*   **Summary templates:** A template lists the sections a summary is written in. Built-in templates ship with the app; people make and edit their own in Settings > Summary, saved as JSON in the app data folder (see the [templates README](../frontend/src-tauri/templates/README.md)). Template ids become file names, so they are limited to ASCII letters, digits, `_` and `-`.
*   **Action items:** [action_items/](../frontend/src-tauri/src/action_items/) reads tasks from the action section of each summary ("Action items", "Next steps", "Follow-ups", "Tasks"): table rows and list items, with owner and due date when given. No model runs for this. Items are read again only when a summary changes; ticked or edited items are kept, and removed ones stay removed. Items can also be added by hand. The Action items page lists them across meetings.
*   **Command line and MCP server:** [swaraloka-cli/](../swaraloka-cli/) is a separate program that opens the app's database for reading only. It lists and searches meetings, prints summaries, transcripts and action items, and serves the same as MCP tools over standard input and output. See [CLI.md](CLI.md).
*   **Webhooks:** [webhooks/](../frontend/src-tauri/src/webhooks/) sends a signed `POST` to addresses the user added in Settings when a summary is saved. None exist by default. Deliveries run in a background task after the summary is stored, go to `https://` addresses only (or to this computer), do not follow redirects, and include the summary text only when the user turned that on. See [WEBHOOKS.md](WEBHOOKS.md).
*   **Ask** ([ask/](../frontend/src-tauri/src/ask/)): answers a question about past meetings. It finds the matching transcript lines and summary paragraphs with SQL `LIKE` and ranks passages of about 120 words with BM25 ([passages.rs](../frontend/src-tauri/src/ask/passages.rs)), then the summary model answers from the best passages and cites them by number. Only the built-in model and Ollama are used, and not while recording, since a local summary model and the speech model are never loaded together.
*   **Meeting Detection:** [meeting_detection/](../frontend/src-tauri/src/meeting_detection/) checks every few seconds which other apps have the microphone open (Core Audio's process list on macOS 14+, the privacy consent store on Windows, `pactl` on Linux). When one holds it for two checks in a row and nothing is recording, it emits `meeting-detected`; the window offers to record, and a system notification does the same when the window is in the background. It never reads audio.

## Frontend and Native Communication

The application uses Tauri commands and events, not a separate server process.

- Frontend code calls Rust commands with `invoke` from `@tauri-apps/api/core`. Command registration lives in [lib.rs](../frontend/src-tauri/src/lib.rs); implementations delegate to the relevant Rust service.
- Rust emits events through Tauri, and frontend listeners update React state. Check the current command arguments and event payloads before changing either side of the interface.
- [SidebarProvider.tsx](../frontend/src/components/Sidebar/SidebarProvider.tsx) manages meeting navigation and summary polling, and uses the recording-state context. Preserve the existing state ownership rather than introducing a second source of truth.

### What the web view may do

The web view renders; Rust owns files, settings, secrets and network calls. Keep new code inside these lines:

- **Permissions.** The main window's capability in [tauri.conf.json](../frontend/src-tauri/tauri.conf.json) grants events, its own window, the app version and path lookups. There is no file system, store, shell or dialog access from the web view. The UI's own on/off switches go through `ui_preference_get` / `ui_preference_set`, which accept only the keys listed in [ui_preferences.rs](../frontend/src-tauri/src/ui_preferences.rs).
- **CSP.** The shipped policy allows scripts and connections only from the app itself and Tauri's IPC, with `object-src`, `base-uri`, `form-action` and `frame-ancestors` set to `'none'`. [security-config.test.ts](../frontend/tests/lib/security-config.test.ts) fails if a remote origin, `unsafe-eval` or a file, store or shell permission is added.
- **API keys.** [secrets.rs](../frontend/src-tauri/src/secrets.rs) keeps summary and transcription keys in the system keychain (service "Swaraloka API keys"). Keys an earlier version left in the `settings` and `transcript_settings` columns or the custom server's JSON are moved there when the database opens, and cleared from the database once the keychain has them. Commands return only whether a key is saved (`hasApiKey`, `api_has_api_key`). A key typed into Settings reaches Rust once, when saving or listing models; model lists and the connection test fall back to the saved key in Rust. The custom server's key is only used for the origin (scheme, host and port) it was saved with: changing the address to another origin drops it.
- **Meeting folders.** [meeting_paths.rs](../frontend/src-tauri/src/meeting_paths.rs) resolves a meeting's folder from its id and accepts it only if it is an existing folder inside the recordings folder (or the `swaraloka-recordings` / `meetily-recordings` folders beside it, for imported meetings), after resolving links and `..`. Opening, re-transcribing, the second pass, finding speakers, deleting, crash recovery and saving a transcript all go through it; re-transcription and the second pass take only the meeting id. The recordings folder itself is fixed: a `save_folder` sent from the web view is ignored.

## Audio Pipeline

[pipeline.rs](../frontend/src-tauri/src/audio/pipeline.rs) receives asynchronous microphone and system-audio chunks, converts input to mono, resamples when necessary, and buffers samples for mixing.

The mixed audio has two consumers with different requirements:

- **Recording:** mixed audio is sent to [recording_saver.rs](../frontend/src-tauri/src/audio/recording_saver.rs), which uses incremental saving and tracks recording metadata and transcript segments. Every 30 seconds [encode.rs](../frontend/src-tauri/src/audio/encode.rs) has the bundled FFmpeg write a checkpoint, and stopping joins them into `audio.mp4` without re-encoding. Recordings are mono Opus at 32 kbps in MP4 (about 15 MB an hour of speech); if the FFmpeg build lacks libopus they fall back to AAC at 192 kbps (about 88 MB an hour), the format of earlier recordings. Symphonia has no Opus decoder, so [decoder.rs](../frontend/src-tauri/src/audio/decoder.rs) has FFmpeg convert a file to a temporary WAV whenever Symphonia reads the container but can't decode its codec.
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

### Model downloads

Every model the app downloads (Whisper, Parakeet, the built-in summary models and the voice model) is listed with a Hugging Face commit, its exact size and its SHA-256: Whisper and summary models in [model_files.rs](../frontend/src-tauri/src/model_files.rs), Parakeet files in [parakeet_engine.rs](../frontend/src-tauri/src/parakeet_engine/parakeet_engine.rs), the voice model in [speakers/model.rs](../frontend/src-tauri/src/speakers/model.rs).

- Downloads use https only and follow redirects only to Hugging Face hosts.
- A download larger than the listed size stops. A finished one is hashed, and a file that doesn't match is deleted.
- A verified file gets a `<file>.verified` note with its hash, size and modification time. Before a model loads, the note is compared with the file; a file without one (from an earlier version) or changed since is hashed again first. A file that fails is not loaded.

To move a model to a newer upload, change its commit, size and hash together.

The summary model runs in `llama-helper`, which release builds start only from the app's own folder (debug builds also accept `SWARALOKA_LLAMA_HELPER` or the workspace build). It starts with a cleared environment, apart from a short list of system variables, and a reply over 8 MiB restarts it.

### Vocabulary and the second pass

[tuning/](../frontend/src-tauri/src/tuning/) holds the custom vocabulary and the second-pass choice (stored in `transcription-tuning.json`). Whisper gets the terms as prompt tokens (at most 200, built from the first terms that fit in 600 characters); a result that is the whole prompt, or three or more of its terms in prompt order, is dropped, because Whisper can repeat its prompt on noise. Every engine's output, live, re-transcribed or imported, is then corrected: a whole-word, case-insensitive match of a term or one of its other spellings is replaced with the term as written. A term that reads like a capitalised word (Will, May) is not re-capitalised when only its first letter differs, and in scripts written without spaces (Chinese, Japanese, Thai and similar) terms are found inside running text.

The second pass reuses re-transcription: after the meeting is saved, `tuning_start_second_pass` re-transcribes its recording with the chosen model, unless it is the model used while recording, the folder has no recording, or a recording, import or re-transcription is already running. It waits for a built-in summary that is running, and imports wait for it. The meeting page holds the automatic summary until the pass ends; the meeting is remembered, so the summary is still made if the page is opened again later. `second-pass-finished` is sent however the pass ends.

A re-transcription takes the speech model under the engine lifecycle lock, after checking that no recording or import has it; a recording starting at the same moment holds that lock until it is marked as recording. Starting a recording cancels any re-transcription and waits only while one holds the model (a model load or one segment, then the unload; up to a minute). A stopped pass keeps the first transcript, since the transcript is only replaced at the end, and so does a pass whose result is empty.
## Speaker Names

Two parts work together:

- **Which side of the call.** While recording both a microphone and system audio, the pipeline measures each side's energy in every mixed window ([speaker_source.rs](../frontend/src-tauri/src/audio/speaker_source.rs)). A speech segment counts as the other side when system audio carries at least 35% of its energy. The result travels with the chunk to the transcript as `speaker` (`mic` or `system`) and is stored on the line. Recordings with one input, and imports, leave it empty.
- **Whose voice.** After a meeting, [speakers/](../frontend/src-tauri/src/speakers/) decodes the saved audio, computes a 256-number voice print for every line of at least one second with the WeSpeaker ResNet34 model (ONNX, run on the CPU), and groups lines whose prints are similar (average-linkage clustering). Microphone lines are left out. A group close enough to a named person's stored voice gets that person; the rest become "Speaker 1", "Speaker 2" and so on.

Names live in the `people` table. The user is the row with id `me`, shown as "Me" until they rename it. Naming a group or a line stores the person on those lines (`speaker_id`) and averages their voice prints into the person's voice, so later meetings recognise them. Automatic matches don't change a person's stored voice. Re-transcribing a meeting replaces its lines; each new line takes the side of the call and person of the old line it overlaps most, while unnamed groups have to be found again.

The model (26.5 MB) is downloaded from a pinned Hugging Face revision only when the user asks, and its size and SHA-256 are checked before it is used.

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
| Unused speech model | unloaded after 2 minutes | unloaded after 5 minutes | unloaded after 10 minutes |

On x86 CPUs without AVX2, Standard uses Whisper small, because Parakeet's runtime needs AVX2.

Other built-in summary models can be chosen under Settings > Summary. Gemma 4 E2B (about 3 GB on disk) and E4B (about 4.7 GB) are larger than the tier defaults, so they fit the Max tier's target; on Lite or Standard they go over it. Gemma 4 runs with thinking off: its prompt never starts the system turn with `<|think|>`, and any `<|channel>…<channel|>` block in the answer is removed like a `<think>` block.

The tier sets which models onboarding downloads and how much memory the built-in summary model may use. Changing the tier in Settings changes the limits at once; the tier's models are offered, and each is switched only after it has downloaded.

Peak memory stays near the target because the speech model and a local summary model are never loaded together:

* Stopping a recording unloads the speech model before the recording flag clears.
* A summary that runs on this computer (built-in or Ollama) waits while a recording or re-transcription runs. The summary status reads `waiting` until then.
* Starting a recording releases an idle summary model.

Recording, import and re-transcription each unload the speech model when they finish. [speech_idle.rs](../frontend/src-tauri/src/speech_idle.rs) catches a model that stays loaded anyway (a recording that failed to start after loading it, or the other engine left loaded after the speech provider changed during a recording): every 30 seconds it checks, and it unloads the Whisper and Parakeet models once neither a recording, an import nor a re-transcription has used them for the tier's time. It unloads only if it can take the engine lifecycle lock at once and nothing is using the model then; an import sets its flag and then waits for that lock before it looks at the model, so it never finds a model that is about to go.

`llama-helper` sizes each summary context to the prompt and answer, up to the tier's limit, rather than reserving the full window. It reads the prompt in 512-token batches and stores its cache at 8-bit precision (q8_0), falling back to 16-bit where the GPU backend does not support it. Long transcripts are split so that each part fits the tier's context.

`llama-helper` asks llama.cpp how much memory each GPU has free (Metal, CUDA and Vulkan alike) before it loads a model. The whole model goes on the GPU when its weights and largest cache fit with 0.75 GB to spare; otherwise only the layers that fit do, and the rest run on the CPU. Without a GPU the model runs on the CPU. An integrated GPU counts only when there is no dedicated one.

[memory_watchdog.rs](../frontend/src-tauri/src/memory_watchdog.rs) checks free memory every 5 seconds. When it falls below about 8% of RAM (at least 512 MB, at most 1.5 GB), it releases the summary model if no summary is using it and the speech model if no recording, import or re-transcription is, and sends `memory-pressure`; the UI then asks the user to close other apps, at most once every 10 minutes. It never stops a recording or a summary. It also logs when Swaraloka and its summary helper use more than 1.25 times the tier's target.

Windows releases come in two builds: the standard one needs AVX2, and one for older CPUs uses no AVX at all (see [building](BUILDING.md#windows-distribution-builds)). The standard build asks people whose CPU lacks AVX2 to install the other one.

[memory_report.rs](../frontend/src-tauri/src/memory_report.rs) writes the most memory the app and its summary helper used during each recording, import or re-transcription, and built-in summary to `memory-log.jsonl` in the log folder. [memory-bench](../memory-bench/) measures each tier's models on a test recording, and its gate fails when a tier goes over its target or grows past the recorded baseline. All three, and the first results, are described in [memory benchmarks](memory-benchmarks.md).

## Privacy

[privacy/](../frontend/src-tauri/src/privacy/) holds three pieces, set under Settings › Privacy and saved in `privacy.json` through the store plugin.

**Deleting meetings.** `api_delete_meeting` and scheduled deletion share `privacy::delete_meeting`: it deletes the rows, runs `PRAGMA wal_checkpoint(TRUNCATE)` so deleted text leaves the write-ahead log, and removes the files Swaraloka wrote in the meeting folder (`audio.*`, `transcripts.json`, `metadata.json`, `.checkpoints/`). Other files are left alone, the folder is removed only once it is empty, and a folder that another meeting also points to is kept. A file that can't be removed (for example one open in another app) doesn't stop the rest; the activity entry records how many were left. Every connection sets `PRAGMA secure_delete=ON`. Scheduled deletion runs a minute after start and then every 6 hours, never while recording or re-transcribing; it can delete whole meetings, or only their audio. Settings shows what a shorter time would delete before saving it.

**Activity log.** `activity_log` is append-only. Each entry holds the time, who did it (`you` or `app`), an action such as `meeting.deleted` or `summary.requested`, an optional meeting id, and details without meeting content (provider and model names, counts, a meeting's date). Its `hash` is SHA-256 over the previous entry's hash and the entry's canonical JSON, so **Check** finds the first entry that was changed, removed or reordered. Someone with full access to the database could rewrite the whole chain; an exported copy is the reference.

**Encryption.** On macOS and Windows, SQLite is replaced by SQLCipher (`libsqlite3-sys` with `bundled-sqlcipher`: CommonCrypto on macOS, bundled OpenSSL on Windows). Turning encryption on or off is saved and applied the next time the app opens, before the pool is created: `encryption::prepare` exports the database with `sqlcipher_export` into a new file, checks it opens with the same tables, and renames it over the original in one step. If `privacy.json` is missing or has no readable choice, the database is left as it is. If the key can't be read, the app shows why and quits rather than opening an empty library. The 256-bit key is random and kept in the system keychain through the `keyring` crate; it is passed as a raw key, so no password stretching runs. A half-finished change is safe to repeat: the original file is replaced only after the copy checks out, and a key already in the keychain is reused. Meeting folders (recordings, `transcripts.json`, `metadata.json`) are not encrypted, so recordings can still be played and re-transcribed; FileVault or BitLocker covers them. Removed files and the replaced database are deleted, not overwritten, so their contents can stay in free disk space.

