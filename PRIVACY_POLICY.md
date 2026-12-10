# Swaraloka Privacy Policy

Swaraloka is a desktop application that runs on your own computer. This policy describes what the application does with your data. Swaraloka has no servers of its own, so there is no company or service that receives your data.

## Everything stays on your device

- Recordings, transcripts, summaries, notes and settings are stored on your computer, in the app's data folder and in the recordings folder you choose.
- Transcription runs on your device with a local Whisper or Parakeet model.
- The data stays under your control: you can open the folders from the app's settings and delete them at any time.
- Deleting a meeting removes its transcript, summary, notes and recording. Under Settings › Privacy you can have meetings, or only their recordings, deleted after a time you choose.
- You can encrypt the meetings database (transcripts, summaries and notes). The key is random and kept in the macOS Keychain or Windows Credential Manager. Each meeting folder still holds the recording and a copy of the transcript as ordinary files; FileVault or BitLocker protects those. Deleted files can remain readable in free disk space until it is reused, which disk encryption also covers.
- Settings › Privacy shows an activity log of deletions, summaries, model downloads and setting changes, with the name of any provider a transcript was sent to. It never holds what was said, and it stays on your computer unless you export it.

## No telemetry, no analytics, no account

- Swaraloka does not collect usage statistics, analytics, crash reports or any other telemetry.
- Swaraloka does not need an account and does not contact a vendor server to check a licence or show content.
- The application has no auto-updater, so it does not check for updates in the background.

## When Swaraloka uses the network

Swaraloka only connects to the internet in these cases:

1. **Model downloads you start.** When you download a transcription or summary model, the app fetches it from the model's host (for example Hugging Face). That host sees an ordinary download request from your computer.
2. **Summary providers you configure.** If you choose a cloud provider for summaries (for example OpenAI, Anthropic, Groq, OpenRouter or a custom OpenAI-compatible endpoint), the transcript text you summarise and your prompt are sent to that provider, using the API key you entered. That provider's own privacy policy applies to that data. If you use a local model or an Ollama server on your own machine, nothing leaves your computer.
3. **Webhooks you add.** If you add a webhook in Settings, the app sends a short message to that address each time a summary is ready: the meeting's id, title and date, plus the summary text only if you turn that on for the webhook. No webhooks exist until you add one. See [docs/WEBHOOKS.md](docs/WEBHOOKS.md).
4. **Google and Microsoft accounts you connect.** If you connect an account in Settings > Accounts, Swaraloka signs in through your web browser and then talks to that company directly: it reads the events in your primary calendar (to show them on the Calendar page and, if you leave it on, to name a recording after the event going on), and it creates a Google Doc or Google Sheet only when you choose Send to. The meeting's title, summary and transcript go into that document. Google access is limited to your calendar and the files the app creates, so Swaraloka can't see your other Drive files. Microsoft access is limited to reading your calendar: Swaraloka has no access to your mail. Sign-in tokens are kept in your system's password store (Keychain on macOS, Credential Manager on Windows, the Secret Service on Linux) and removed when you disconnect. Google's and Microsoft's own privacy policies apply to that data.
5. **Links you open.** Links in the app (such as documentation or issue pages) open in your web browser.

Audio recordings are never uploaded by Swaraloka.

## API keys

API keys you enter for summary or transcription providers are kept in your system's password store (Keychain on macOS, Credential Manager on Windows, the Secret Service on Linux), not in the meetings database. Once saved, a key isn't shown again; Settings only says that one is saved. A key is only sent to the provider it belongs to, and a key for your own OpenAI-compatible server only to the server address it was saved for.

## Changes

Changes to this policy are made in the public source repository, where you can see the full history.
