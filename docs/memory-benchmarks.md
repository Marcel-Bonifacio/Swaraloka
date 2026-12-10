# Memory Benchmarks

Three tools check that each [memory tier](architecture.md#memory-tiers) stays near its target: a benchmark that measures the tier's models on a test recording, a gate that fails when a tier goes over, and a memory log the app keeps on every computer.

## The benchmark

[memory-bench](../memory-bench/) measures one tier on one recording, in the two phases that never run together in the app:

- **Speech.** It loads the tier's speech model the way the app does and transcribes the recording one segment at a time, in the segments the live recording pipeline's voice detection cuts. The voice detection, hardware detection, Whisper acceleration choice and Parakeet code are the app's own files; the Whisper calls are copied from `whisper_engine.rs`. The recording is read a piece at a time, as it would arrive.
- **Summary.** It starts the app's summary helper (`llama-helper`) and sends the requests the app sends for that tier: one per transcript part when the transcript is longer than the tier's limit, one to combine the parts, and one for the final report with the Standard Meeting Notes template.

It samples memory every 100 ms. On macOS it reads two numbers per process:

- **Resident memory**: what is in RAM, including model files the process has mapped.
- **Footprint**: what Activity Monitor shows. It counts GPU buffers but leaves out mapped files.

Whisper copies its model into memory, so its two numbers agree. The summary helper maps its model file, so its footprint leaves the model out; read its resident memory. Elsewhere the benchmark reads resident memory only.

The app's window, web view and database are not in these numbers; the memory log below includes the app process.

### Running it

The tier's models go in one folder, named as the app names them: `ggml-small-q5_1.bin` and `ggml-large-v3-turbo-q5_0.bin` for Whisper, a `parakeet-tdt-0.6b-v3-int8` folder for Parakeet, and `Qwen3.5-2B-Q4_K_M.gguf` and `Qwen3.5-4B-Q4_K_M.gguf` for summaries. The app keeps them in separate model folders once downloaded; copy or link them into one.

From the repository root:

```bash
cargo build --release -p llama-helper --features metal
```

```bash
cargo build --release -p memory-bench
```

The recording must be a 16 kHz mono WAV file. On macOS, the benchmark writes a made-up meeting script (names, projects and numbers are invented, with pauses between speakers) that `say` turns into about an hour of speech:

```bash
target/release/memory-bench script --minutes 63 > meeting.txt
```

```bash
say -r 150 -f meeting.txt -o meeting.wav --file-format=WAVE --data-format=LEI16@16000
```

Then run every tier (`--tier all`), or one with `--tier lite`, `standard` or `max`:

```bash
target/release/memory-bench run --tier all --models /path/to/models --helper target/release/llama-helper --audio meeting.wav --out bench-out
```

Each tier runs in a process of its own, so one tier's leftover memory does not count against the next. For each tier it prints a summary and writes `memory-<tier>.json`, the transcript and the helper's log to the `--out` folder. `--transcript file.txt` in place of `--audio` skips the speech phase. That is useful for trying summary changes, but the gate does not accept such results. An hour of audio takes about 40 minutes for all three tiers on an Apple M5.

The tiers' models and limits in [tiers.rs](../memory-bench/src/tiers.rs), and the prompts and chunking in [summary.rs](../memory-bench/src/summary.rs), are copies of the app's; change them with the app.

## The memory gate

`memory-bench gate` reads the results in a folder and fails (exit status 1) when a tier does not fit:

```bash
target/release/memory-bench gate --results bench-out
```

For each tier it checks:

- **The target.** The higher of the two phases, plus 300 MB set aside for the app's own process, must fit the tier's target. The 300 MB is an estimate until the memory log reports the app's real figure; change it with `--app-allowance-mb`.
- **Growth.** When the results come from the same computer as the recorded baseline ([baseline.json](../memory-bench/baseline.json): same processor, RAM and platform), neither phase may use more than 10% over the baseline (`--tolerance-percent`). Results from another computer are checked against the targets only, since memory use differs between machines.

Run the gate before merging a change that affects memory: models or their settings, the audio pipeline, transcription, summary prompts or chunking, the tier limits, or `llama-helper`. A pull request that does so should include the gate's output. When a change is meant to use more memory and still fits the targets, record new figures and commit the new baseline with it:

```bash
target/release/memory-bench gate --results bench-out --update-baseline
```

GitHub's hosted CI machines cannot run the models, so the gate is run by hand.

## The memory log

[memory_report.rs](../frontend/src-tauri/src/memory_report.rs) reads, every second while a recording, an import or re-transcription, or a built-in summary runs, how much memory the app and its summary helper use together. When the phase ends it appends one line to `memory-log.jsonl` in the app's log folder (`logs` in the app data folder) and writes the same figures to the app log. A line looks like this:

```json
{"finishedAt":"2026-12-10T06:56:36Z","phase":"recording","seconds":3612,"beforeResidentMb":310,"peakResidentMb":1012,"beforeFootprintMb":240,"peakFootprintMb":930,"tier":"lite","targetMb":2000,"ramGb":8.0,"os":"macos","arch":"aarch64","appVersion":"0.1.0"}
```

It holds the phase, how long it ran, memory before and at the peak (for a recording, "before" already includes the speech model, which loads before the recording starts), the tier and its target, the app version, and the computer's RAM and platform. Nothing about the meeting. The footprint figures are on macOS only. The file stays on the computer; past 256 KB it moves to `memory-log.1.jsonl`, so at most two files are kept.

## Results

Measured on 10 December 2026 on a MacBook with an Apple M5 and 32 GB of RAM (macOS, Metal), with 60 minutes of synthetic speech from `say` (made with the commands above). Voice detection cut it into 281 segments, 12 seconds long on average and 25 seconds at most. The 60 minutes became about 9,400 words, or 18,400 tokens by the app's estimate.

| | Lite | Standard | Max |
| --- | --- | --- | --- |
| Target | 2,000 MB | 4,000 MB | 8,000 MB |
| Speech model | Whisper small (q5_1) | Parakeet TDT 0.6B v3 (int8) | Whisper large-v3-turbo (q5_0) |
| Speech: highest, resident / footprint | 511 / 517 MB | 1,687 / 1,649 MB | 834 / 905 MB |
| Speech: time for 60 minutes | 4.4 min | 3.1 min | 21.8 min |
| Left in the process after unloading (resident) | 250 MB | 669 MB | 166 MB |
| Summary model | Qwen 3.5 2B | Qwen 3.5 4B | Qwen 3.5 4B |
| Summary requests (transcript parts) | 6 (4) | 6 (4) | 4 (2) |
| Largest prompt | 5,655 tokens | 6,753 tokens | 11,756 tokens |
| Summary helper, highest resident | 1,429 MB | 2,899 MB | 2,991 MB |
| Summary with the benchmark process, highest resident | 1,679 MB | 3,295 MB | 3,102 MB |
| Summary time | 3 min | 14.5 min | 11.4 min |
| **Highest of the two phases** | **1,679 MB** | **3,295 MB** | **3,102 MB** |

Every tier stays under its target without the app itself. What the numbers say:

- **Lite has about 320 MB to spare** for the app's own process. With the gate's 300 MB estimate for the app, it passes by about 20 MB. Lite's peak is during a summary. The memory log on an 8 GB machine will show whether that is enough.
- **Parakeet is Standard's largest speech cost**, at about 1.65 GB, three times Whisper small. It runs on the CPU, so it uses no GPU memory.
- **Unloading a speech model does not give all its memory back.** The process stays 130 to 640 MB above where it started (most after Parakeet), and that memory is still counted while the summary runs. It is likely freed memory the allocator keeps for reuse, not a model left loaded, but it has not been traced.
- **Max has a lot of room.** Its peak is the 4B summary model with a 16K context, about 3.1 GB, well under 8 GB.
- **Summaries with the 4B model are slow on this machine**: 11 to 15 minutes for an hour of speech, against 3 minutes for the 2B model.

Not measured: the app's window and web view processes, Windows and Linux, machines with less RAM (where macOS may compress or swap memory rather than keep it resident), and real recordings.
