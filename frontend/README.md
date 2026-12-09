# Swaraloka - Frontend

The Swaraloka desktop app: a React single-page app built with Vite, running inside a Tauri 2 shell with a Rust core.

## Features

- Real-time audio recording from both microphone and system audio
- Live transcription using Whisper or Parakeet (running locally)
- Native desktop integration using Tauri
- Rich text editor for note-taking
- Privacy-focused: recording and transcription happen on your device; summaries use the local or cloud provider you choose

## Prerequisites

### For macOS:
- Node.js 20.19 or later (or 22.12 or later)
- Rust (latest stable)
- pnpm (v9.15.9)
- Full [Xcode](https://apps.apple.com/app/xcode/id497799835), selected with `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer` (the Command Line Tools alone are not enough: the `cidre` dependency's build script runs `xcodebuild`)

### For Windows:
- Node.js 20.19 or later (or 22.12 or later)
- Rust (latest stable)
- pnpm (v9.15.9)
- Visual Studio Build Tools with C++ development tools
- Windows 10 or later


## Project Structure

```
/frontend
├── src/                   # React UI (Vite)
├── src-tauri/             # Rust backend for Tauri
├── public/                # Static assets
└── package.json           # Project dependencies
```

## Installation

Use `pnpm install --frozen-lockfile` to install the committed dependency set. When intentionally changing dependencies, update and commit `pnpm-lock.yaml`; frozen installation fails when it is out of sync.

### For macOS:

1. Install prerequisites:
   ```bash
   # Install Homebrew if not already installed
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   
   # Install Node.js
   brew install node
   
   # Install Rust
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   
   # Install pnpm
   npm install -g pnpm@9.15.9
   
   # Install full Xcode from the App Store, then select it
   # (the Command Line Tools alone cannot run xcodebuild, which cidre's build script needs)
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   ```

2. Clone the repository and navigate to the frontend directory:
   ```bash
   git clone https://github.com/Marcel-Bonifacio/Swaraloka
   cd Swaraloka/frontend
   ```
  

3. Install dependencies:
   ```bash
   pnpm install --frozen-lockfile
   ```

### For Windows:

1. Install prerequisites:
   - Install [Node.js](https://nodejs.org/) (20.19 or later, or 22.12 or later)
   - Install [Rust](https://www.rust-lang.org/tools/install)
   - Install pnpm: `npm install -g pnpm@9.15.9`
   - Install [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with C++ development tools

2. Clone the repository and navigate to the frontend directory:
   ```cmd
   git clone https://github.com/Marcel-Bonifacio/Swaraloka
   cd Swaraloka/frontend
   ```

3. Install dependencies:
   ```cmd
   pnpm install --frozen-lockfile
   ```

## Running the App

### For macOS:

Use the provided script to run the app in development mode:
```bash
./clean_run.sh
```

To build a production version:
```bash
./clean_build.sh
```

You can specify the log level (info, debug, trace):
```bash
./clean_run.sh debug
```

### For Windows:

Use the provided script to run the app in development mode:
```cmd
clean_run_windows.bat
```

To build a production version:
```cmd
clean_build_windows.bat
```

You can also use the package scripts directly:
```bash
pnpm run tauri:dev
pnpm run tauri:build
```

## Local Transcription

Swaraloka does not require a separate FastAPI service, Docker backend, or manually started whisper-server process. Local transcription is handled by the Rust/Tauri desktop app.

For build and acceleration details, see:

- [Building from Source](../docs/BUILDING.md)
- [GPU Acceleration](../docs/GPU_ACCELERATION.md)
- [Architecture](../docs/architecture.md)

## Development

### Frontend (Vite)
- The UI is a React app built with Vite and Tailwind CSS
- Source code is in the `src/` directory
- To run only the UI in a browser against sample data: `pnpm run dev:mock` (no native commands, audio or permissions)

### Backend (Tauri)
- The Rust backend is in the `src-tauri/` directory
- Handles audio capture, file system access, transcription, storage, and native integrations
- To run only the Tauri development server: `pnpm run tauri:dev`

## Troubleshooting

### Common Issues on macOS
- If you encounter permission issues with scripts, make them executable:
  ```bash
  chmod +x clean_run.sh clean_build.sh
  ```
- For microphone access issues, ensure the app has microphone permissions in System Preferences

### Common Issues on Windows
- If you encounter build errors, ensure Visual Studio Build Tools are properly installed
- For audio capture issues, check Windows privacy settings for microphone access
- If the app fails to start, try running Command Prompt as administrator

## Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the MIT License - see the LICENSE file for details.
