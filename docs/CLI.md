# Command line and MCP server

`swaraloka` is a small program that reads your meetings from a terminal. It can also serve them to tools on the same computer over [MCP](https://modelcontextprotocol.io). It opens the app's database for reading only, so it cannot change or delete your meetings. It makes no network connections.

It is built separately from the desktop app and is not bundled with it yet.

## Build

From the repository root:

```bash
cargo build --release -p swaraloka-cli
```

The program is `target/release/swaraloka` (`swaraloka.exe` on Windows). It does not need the app's sidecar or the full Xcode app, only a C compiler (on macOS, the Command Line Tools).

## Commands

| Command | What it prints |
| --- | --- |
| `swaraloka list` | Meetings, newest first: short id, date, title |
| `swaraloka search <text>` | Meetings whose title or transcript contains the text |
| `swaraloka summary <meeting-id>` | The meeting's summary, as Markdown |
| `swaraloka transcript <meeting-id>` | The transcript, one line per segment with its time |
| `swaraloka actions` | Open action items. `--done` shows finished ones, `--all` shows both |
| `swaraloka path` | Where the database is |
| `swaraloka mcp` | Starts the MCP server (below) |

- A meeting id can be shortened to its first few characters, as `list` prints it.
- `--json` prints JSON from `list`, `search`, `transcript` and `actions`.
- `--limit N` (or `-n N`) sets how many rows come back (default 20, at most 200).
- Put `--` before search text that starts with a dash: `swaraloka search -- --draft`.
- `--db <path>` reads a database somewhere else. By default the program reads `meeting_minutes.sqlite` in the app's data folder, which `swaraloka path` prints.
- `search` matches the exact text. Case is ignored for the letters A to Z only, so `école` does not find `ÉCOLE`. It does not use the app's search index.
- A summary written by an older version, in a format only the app reads, is reported as such instead of printed.
- If the database uses SQLite's write-ahead log, opening it can create `-wal` and `-shm` helper files next to it. Your meetings are not changed.
- An encrypted database (Settings > Privacy) can't be read here. The program says so and stops; turn encryption off to use it.
- `actions` shows what the app has stored. The app reads action items from a summary when you open its Action items page, so a new summary shows up here after that.

## MCP server

`swaraloka mcp` speaks MCP over standard input and output. It starts even if the app has never run; its tools then say that there is no database yet. A tool that supports MCP starts it as a child process; nothing listens on a port. Example configuration:

```json
{
  "mcpServers": {
    "swaraloka": {
      "command": "/path/to/swaraloka",
      "args": ["mcp"]
    }
  }
}
```

The server offers five tools, all read-only: `list_meetings`, `search_meetings`, `get_summary`, `get_transcript` and `list_action_items`. A transcript longer than 200,000 characters is cut, with a note saying so.

Whatever tool you connect can read every meeting, summary and transcript on this computer. If that tool sends what it reads to a cloud service, your meeting content goes there too. Connect only tools you trust with it.
