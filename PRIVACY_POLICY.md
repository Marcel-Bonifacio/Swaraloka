# Swaraloka Privacy Policy

Swaraloka is a desktop application that runs on your own computer. This policy describes what the application does with your data. Swaraloka has no servers of its own, so there is no company or service that receives your data.

## Everything stays on your device

- Recordings, transcripts, summaries, notes and settings are stored on your computer, in the app's data folder and in the recordings folder you choose.
- Transcription runs on your device with a local Whisper or Parakeet model.
- The data stays under your control: you can open the folders from the app's settings and delete them at any time.
- Deleting a meeting removes its transcript, summary, notes and recording. Under Settings › Privacy you can have meetings, or only their recordings, deleted after a time you choose.
- You can encrypt the meetings database (transcripts, summaries, notes and API keys). The key is random and kept in the macOS Keychain or Windows Credential Manager. Each meeting folder still holds the recording and a copy of the transcript as ordinary files; FileVault or BitLocker protects those. Deleted files can remain readable in free disk space until it is reused, which disk encryption also covers.
- Settings › Privacy shows an activity log of deletions, summaries, model downloads and setting changes, with the name of any provider a transcript was sent to. It never holds what was said, and it stays on your computer unless you export it.

## No telemetry, no analytics, no account

- Swaraloka does not collect usage statistics, analytics, crash reports or any other telemetry.
- Swaraloka does not need an account and does not contact a vendor server to check a licence or show content.
- The application has no auto-updater, so it does not check for updates in the background.

## When Swaraloka uses the network

Swaraloka only connects to the internet in these cases:

1. **Model downloads you start.** When you download a transcription or summary model, the app fetches it from the model's host (for example Hugging Face). That host sees an ordinary download request from your computer.
2. **Summary providers you configure.** If you choose a cloud provider for summaries (for example OpenAI, Anthropic, Groq, OpenRouter or a custom OpenAI-compatible endpoint), the transcript text you summarise and your prompt are sent to that provider, using the API key you entered. That provider's own privacy policy applies to that data. If you use a local model or an Ollama server on your own machine, nothing leaves your computer.
3. **Links you open.** Links in the app (such as documentation or issue pages) open in your web browser.

Audio recordings are never uploaded by Swaraloka.

## API keys

API keys you enter for summary providers are stored on your computer so the app can call those providers for you. They are only sent to the provider they belong to.

## Changes

Changes to this policy are made in the public source repository, where you can see the full history.
