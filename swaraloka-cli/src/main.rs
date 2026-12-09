//! `swaraloka`: read your meetings from a terminal, or serve them to local
//! tools over MCP. Reads the app's database and never changes it.

mod db;
mod mcp;

use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::{bail, Result};

use db::{clamp_limit, default_database_path, explain, transcript_text, Db};

const HELP: &str = "\
Read Swaraloka meetings from the command line. Nothing here changes your data.

Usage: swaraloka [--db <path>] <command>

Commands:
  list [--limit N] [--json]            Meetings, newest first
  search <text> [--limit N] [--json]   Meetings whose title or transcript has the text
  summary <meeting-id>                 A meeting's summary, as Markdown
  transcript <meeting-id> [--json]     A meeting's transcript
  actions [--done | --all] [--json]    Action items across meetings (open by default)
  mcp                                  Serve these as read-only MCP tools on stdin/stdout
  path                                 Print where the database is

A meeting id can be shortened to its first few characters.
Put -- before search text that starts with a dash.
";

/// Adds a line to the output buffer.
macro_rules! outln {
    ($out:expr, $($arg:tt)*) => {{
        $out.push_str(&format!($($arg)*));
        $out.push('\n');
    }};
}

#[derive(Debug, Default, PartialEq)]
struct Args {
    db: Option<PathBuf>,
    command: String,
    words: Vec<String>,
    limit: Option<i64>,
    json: bool,
    done: bool,
    all: bool,
}

fn parse_args(raw: impl IntoIterator<Item = String>) -> Result<Args> {
    let mut args = Args::default();
    let mut raw = raw.into_iter();
    let mut positional = Vec::new();
    while let Some(arg) = raw.next() {
        match arg.as_str() {
            "--db" => {
                args.db = Some(
                    raw.next()
                        .map(PathBuf::from)
                        .ok_or_else(|| anyhow::anyhow!("--db needs a path"))?,
                )
            }
            "--limit" | "-n" => {
                let value = raw
                    .next()
                    .ok_or_else(|| anyhow::anyhow!("--limit needs a number"))?;
                args.limit = Some(
                    value
                        .parse()
                        .map_err(|_| anyhow::anyhow!("--limit needs a number, not {}", value))?,
                );
            }
            "--json" => args.json = true,
            "--done" => args.done = true,
            "--all" => args.all = true,
            "-h" | "--help" => positional.insert(0, "help".to_string()),
            // Everything after "--" is text, even if it starts with a dash.
            "--" => positional.extend(raw.by_ref()),
            flag if flag.starts_with("--") => bail!("Unknown option: {}", flag),
            _ => positional.push(arg),
        }
    }
    let mut positional = positional.into_iter();
    args.command = positional.next().unwrap_or_else(|| "help".to_string());
    args.words = positional.collect();
    Ok(args)
}

fn one_word<'a>(args: &'a Args, what: &str) -> Result<&'a str> {
    match args.words.as_slice() {
        [word] => Ok(word),
        _ => bail!("Usage: swaraloka {} <{}>", args.command, what),
    }
}

async fn run(args: Args) -> Result<()> {
    if args.command == "help" {
        return emit(HELP);
    }
    let path = match &args.db {
        Some(path) => path.clone(),
        None => default_database_path()?,
    };
    if args.command == "path" {
        return emit(&format!("{}\n", path.display()));
    }
    if !["list", "search", "summary", "transcript", "actions", "mcp"]
        .contains(&args.command.as_str())
    {
        bail!("Unknown command: {}. Run `swaraloka help`.", args.command);
    }
    if args.command == "mcp" {
        // The server opens the database when a tool first needs it.
        return mcp::serve(mcp::Source::new(path)).await;
    }
    let db = Db::open(&path).await?;
    let mut out = String::new();
    let limit = clamp_limit(args.limit);
    match args.command.as_str() {
        "list" => {
            let meetings = db.meetings(limit).await?;
            if args.json {
                outln!(out, "{}", serde_json::to_string_pretty(&meetings)?);
            } else {
                for m in &meetings {
                    outln!(out, "{}  {}  {}", short(&m.id), day(&m.created_at), m.title);
                }
            }
        }
        "search" => {
            if args.words.is_empty() {
                bail!("Usage: swaraloka search <text>");
            }
            let hits = db.search(&args.words.join(" "), limit).await?;
            if args.json {
                outln!(out, "{}", serde_json::to_string_pretty(&hits)?);
            } else if hits.is_empty() {
                outln!(out, "No meetings match.");
            } else {
                for hit in &hits {
                    outln!(
                        out,
                        "{}  {}  {}",
                        short(&hit.id),
                        day(&hit.created_at),
                        hit.title
                    );
                    if hit.matched == "transcript" {
                        outln!(out, "    {}", hit.excerpt);
                    }
                }
            }
        }
        "summary" => {
            let meeting = db.meeting(one_word(&args, "meeting-id")?).await?;
            match db.summary(&meeting.id).await? {
                Some(markdown) => outln!(out, "{}", markdown),
                None => bail!("\"{}\" has no summary yet.", meeting.title),
            }
        }
        "transcript" => {
            let meeting = db.meeting(one_word(&args, "meeting-id")?).await?;
            let segments = db.transcript(&meeting.id).await?;
            if args.json {
                outln!(out, "{}", serde_json::to_string_pretty(&segments)?);
            } else {
                outln!(out, "{}", transcript_text(&segments));
            }
        }
        "actions" => {
            let done = if args.all { None } else { Some(args.done) };
            let Some(items) = db.action_items(done, limit).await? else {
                bail!("This version of Swaraloka does not track action items.");
            };
            if args.json {
                outln!(out, "{}", serde_json::to_string_pretty(&items)?);
            } else {
                for item in &items {
                    let mut line = format!("[{}] {}", if item.done { "x" } else { " " }, item.text);
                    match (&item.owner, &item.due) {
                        (Some(owner), Some(due)) => {
                            line.push_str(&format!(" - {}, due {}", owner, due))
                        }
                        (Some(owner), None) => line.push_str(&format!(" - {}", owner)),
                        (None, Some(due)) => line.push_str(&format!(" - due {}", due)),
                        (None, None) => {}
                    }
                    if let Some(title) = &item.meeting_title {
                        line.push_str(&format!("  ({})", title));
                    }
                    outln!(out, "{}", line);
                }
            }
        }
        _ => unreachable!("commands are checked above"),
    }
    db.close().await;
    emit(&out)
}

/// Writes the output. A reader that stops early (`| head`) is not an error.
fn emit(text: &str) -> Result<()> {
    use std::io::Write;
    let mut stdout = std::io::stdout().lock();
    match stdout
        .write_all(text.as_bytes())
        .and_then(|_| stdout.flush())
    {
        Err(e) if e.kind() != std::io::ErrorKind::BrokenPipe => Err(e.into()),
        _ => Ok(()),
    }
}

/// The first 12 characters of an id: enough to tell meetings apart and to pass back in.
fn short(id: &str) -> String {
    id.chars().take(12).collect()
}

/// The date part of a stored timestamp.
fn day(timestamp: &str) -> &str {
    timestamp.get(..10).unwrap_or(timestamp)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let outcome = match parse_args(std::env::args().skip(1)) {
        Ok(args) => run(args).await,
        Err(e) => Err(e),
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("swaraloka: {}", explain(&e));
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(line: &str) -> Result<Args> {
        parse_args(line.split_whitespace().map(String::from))
    }

    #[test]
    fn parses_commands_and_options() {
        let args = parse("--db /tmp/x.sqlite search release notes --limit 5 --json").unwrap();
        assert_eq!(args.db, Some(PathBuf::from("/tmp/x.sqlite")));
        assert_eq!(args.command, "search");
        assert_eq!(args.words, vec!["release", "notes"]);
        assert_eq!(args.limit, Some(5));
        assert!(args.json);
        assert_eq!(parse("").unwrap().command, "help");
        assert_eq!(parse("list --help").unwrap().command, "help");
        assert!(parse("list --limit many").is_err());
        assert!(parse("list --delete").is_err());
        assert!(parse("--db").is_err());
        assert_eq!(
            parse("search -- --limit -n").unwrap().words,
            vec!["--limit", "-n"]
        );
        assert_eq!(short("0123456789abcdef"), "0123456789ab");
        assert_eq!(day("2026-12-01T10:00:00Z"), "2026-12-01");
    }
}
