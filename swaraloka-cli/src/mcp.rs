//! A read-only MCP server over stdin and stdout, for tools running on this computer.
//!
//! One JSON-RPC message per line. Nothing listens on the network, and no tool
//! here can change the database.

use anyhow::Result;
use serde_json::{json, Value};
use std::path::PathBuf;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::db::{clamp_limit, explain, transcript_text, Db};

const TOOL_NAMES: [&str; 5] = [
    "list_meetings",
    "search_meetings",
    "get_summary",
    "get_transcript",
    "list_action_items",
];
const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/// Longest transcript returned in one call, in characters.
const MAX_TRANSCRIPT_CHARS: usize = 200_000;

/// The database, opened when the first tool needs it. A client can then start
/// the server before the app has ever run, and is told why a tool can't answer.
pub struct Source {
    path: PathBuf,
    db: Option<Db>,
}

impl Source {
    pub fn new(path: PathBuf) -> Self {
        Self { path, db: None }
    }

    async fn db(&mut self) -> Result<&Db> {
        if self.db.is_none() {
            self.db = Some(Db::open(&self.path).await?);
        }
        Ok(self.db.as_ref().expect("opened above"))
    }
}

pub async fn serve(mut source: Source) -> Result<()> {
    let mut input = BufReader::new(tokio::io::stdin());
    let mut out = tokio::io::stdout();
    let mut line = Vec::new();
    loop {
        line.clear();
        if input.read_until(b'\n', &mut line).await? == 0 {
            return Ok(());
        }
        // A line that is not text gets an error reply; the server keeps running.
        let reply = match std::str::from_utf8(&line) {
            Ok(text) if text.trim().is_empty() => continue,
            Ok(text) => handle_line(&mut source, text).await,
            Err(_) => Some(error(Value::Null, -32700, "Parse error")),
        };
        if let Some(reply) = reply {
            out.write_all(reply.to_string().as_bytes()).await?;
            out.write_all(b"\n").await?;
            out.flush().await?;
        }
    }
}

/// The reply to one line: a message or a batch of messages. Nothing for notifications.
pub async fn handle_line(source: &mut Source, line: &str) -> Option<Value> {
    match serde_json::from_str::<Value>(line) {
        Err(_) => Some(error(Value::Null, -32700, "Parse error")),
        Ok(Value::Array(batch)) if batch.is_empty() => {
            Some(error(Value::Null, -32600, "Invalid request"))
        }
        Ok(Value::Array(batch)) => {
            let mut replies = Vec::new();
            for message in &batch {
                if let Some(reply) = handle_message(source, message).await {
                    replies.push(reply);
                }
            }
            (!replies.is_empty()).then_some(Value::Array(replies))
        }
        Ok(message) => handle_message(source, &message).await,
    }
}

async fn handle_message(source: &mut Source, message: &Value) -> Option<Value> {
    if !message.is_object() {
        return Some(error(Value::Null, -32600, "Invalid request"));
    }
    let method = message.get("method").and_then(Value::as_str);
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let id = match (message.get("id"), method) {
        // An id must be a string or a number.
        (Some(Value::Null), Some(_)) => return Some(error(Value::Null, -32600, "Invalid request")),
        (Some(id), Some(_)) => id.clone(),
        // A notification: nothing to say.
        (None, Some(_)) => return None,
        // A reply to something we never asked: nothing to say.
        (_, None) if message.get("result").is_some() || message.get("error").is_some() => {
            return None
        }
        (id, None) => {
            return Some(error(
                id.cloned().unwrap_or(Value::Null),
                -32600,
                "Invalid request",
            ))
        }
    };
    let method = method.expect("matched above");
    Some(match method {
        "initialize" => {
            let asked = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("");
            let version = if PROTOCOL_VERSIONS.contains(&asked) {
                asked
            } else {
                PROTOCOL_VERSIONS[0]
            };
            result(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "swaraloka", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "Read-only access to meetings recorded with Swaraloka on this computer: titles, summaries, transcripts and action items."
                }),
            )
        }
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({ "tools": tools() })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !TOOL_NAMES.contains(&name) {
                error(id, -32602, &format!("Unknown tool: {}", name))
            } else {
                match call_tool(source, name, &args).await {
                    Ok(text) => {
                        result(id, json!({ "content": [{ "type": "text", "text": text }] }))
                    }
                    // A tool that fails reports it in its result, so the caller can read why.
                    Err(e) => result(
                        id,
                        json!({ "content": [{ "type": "text", "text": explain(&e) }], "isError": true }),
                    ),
                }
            }
        }
        _ => error(id, -32601, "Method not found"),
    })
}

fn result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn tools() -> Value {
    let read_only = json!({ "readOnlyHint": true, "openWorldHint": false });
    let limit = json!({ "type": "integer", "minimum": 1, "maximum": 200, "description": "How many to return (default 20)." });
    let meeting_id = json!({ "type": "string", "description": "A meeting id from list_meetings or search_meetings." });
    json!([
        {
            "name": "list_meetings",
            "description": "List recorded meetings, newest first.",
            "inputSchema": { "type": "object", "properties": { "limit": limit } },
            "annotations": read_only
        },
        {
            "name": "search_meetings",
            "description": "Find meetings whose title or transcript contains the given text.",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" }, "limit": limit },
                "required": ["query"]
            },
            "annotations": read_only
        },
        {
            "name": "get_summary",
            "description": "Get a meeting's summary as Markdown.",
            "inputSchema": { "type": "object", "properties": { "meeting_id": meeting_id }, "required": ["meeting_id"] },
            "annotations": read_only
        },
        {
            "name": "get_transcript",
            "description": "Get a meeting's transcript, one line per segment with its time in the recording.",
            "inputSchema": { "type": "object", "properties": { "meeting_id": meeting_id }, "required": ["meeting_id"] },
            "annotations": read_only
        },
        {
            "name": "list_action_items",
            "description": "List action items across meetings.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "status": { "type": "string", "enum": ["open", "done", "all"], "description": "Default: open." },
                    "limit": limit
                }
            },
            "annotations": read_only
        }
    ])
}

fn text_arg<'a>(args: &'a Value, name: &str) -> Result<&'a str> {
    args.get(name)
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| anyhow::anyhow!("Missing argument: {}", name))
}

async fn call_tool(source: &mut Source, name: &str, args: &Value) -> Result<String> {
    let db = source.db().await?;
    let limit = clamp_limit(args.get("limit").and_then(Value::as_i64));
    let text = match name {
        "list_meetings" => serde_json::to_string_pretty(&db.meetings(limit).await?)?,
        "search_meetings" => {
            serde_json::to_string_pretty(&db.search(text_arg(args, "query")?, limit).await?)?
        }
        "get_summary" => {
            let meeting = db.meeting(text_arg(args, "meeting_id")?).await?;
            match db.summary(&meeting.id).await? {
                Some(markdown) => format!("# {}\n\n{}", meeting.title, markdown),
                None => format!("\"{}\" has no summary yet.", meeting.title),
            }
        }
        "get_transcript" => {
            let meeting = db.meeting(text_arg(args, "meeting_id")?).await?;
            let transcript = transcript_text(&db.transcript(&meeting.id).await?);
            if transcript.is_empty() {
                format!("\"{}\" has no transcript.", meeting.title)
            } else if transcript.chars().count() > MAX_TRANSCRIPT_CHARS {
                let cut: String = transcript.chars().take(MAX_TRANSCRIPT_CHARS).collect();
                format!(
                    "# {}\n\n{}\n\n[The transcript is longer; this is the first {} characters.]",
                    meeting.title, cut, MAX_TRANSCRIPT_CHARS
                )
            } else {
                format!("# {}\n\n{}", meeting.title, transcript)
            }
        }
        "list_action_items" => {
            let done = match args.get("status").and_then(Value::as_str).unwrap_or("open") {
                "open" => Some(false),
                "done" => Some(true),
                "all" => None,
                other => anyhow::bail!("Unknown status: {}", other),
            };
            match db.action_items(done, limit).await? {
                Some(items) => serde_json::to_string_pretty(&items)?,
                None => "This version of Swaraloka does not track action items.".to_string(),
            }
        }
        other => anyhow::bail!("Unknown tool: {}", other),
    };
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::tests::sample_db;

    async fn ask(source: &mut Source, message: Value) -> Value {
        handle_line(source, &message.to_string()).await.unwrap()
    }

    async fn sample(name: &str) -> (Source, PathBuf) {
        let (db, path) = sample_db(name).await;
        (
            Source {
                path: path.clone(),
                db: Some(db),
            },
            path,
        )
    }

    async fn done(source: Source, path: PathBuf) {
        if let Some(db) = source.db {
            db.close().await;
        }
        let _ = std::fs::remove_file(path);
    }

    fn tool_text(reply: &Value) -> &str {
        reply["result"]["content"][0]["text"].as_str().unwrap()
    }

    fn request(id: i64, method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    }

    fn call(name: &str, arguments: Value) -> Value {
        request(
            1,
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
    }

    #[tokio::test]
    async fn speaks_the_protocol() {
        let (mut db, path) = sample("mcp").await;
        let init = ask(
            &mut db,
            request(1, "initialize", json!({ "protocolVersion": "2025-03-26" })),
        )
        .await;
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "swaraloka");
        let newer = ask(
            &mut db,
            request(1, "initialize", json!({ "protocolVersion": "2099-01-01" })),
        )
        .await;
        assert_eq!(newer["result"]["protocolVersion"], PROTOCOL_VERSIONS[0]);

        let note = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        assert!(handle_line(&mut db, note).await.is_none());
        assert_eq!(
            ask(&mut db, json!({"jsonrpc":"2.0","id":"a","method":"ping"})).await["result"],
            json!({})
        );
        assert_eq!(
            handle_line(&mut db, "{nope").await.unwrap()["error"]["code"],
            -32700
        );
        assert_eq!(
            ask(&mut db, request(2, "resources/list", json!({}))).await["error"]["code"],
            -32601
        );

        // Batches, null ids and values that are not messages.
        let batch = format!(
            r#"[{{"jsonrpc":"2.0","id":1,"method":"ping"}},{note},{{"jsonrpc":"2.0","id":2,"method":"nope"}}]"#
        );
        let batch = handle_line(&mut db, &batch).await.unwrap();
        assert_eq!(batch.as_array().unwrap().len(), 2);
        assert_eq!(batch[1]["error"]["code"], -32601);
        assert!(handle_line(&mut db, &format!("[{note}]")).await.is_none());
        for bad in [
            "[]",
            "42",
            r#""text""#,
            r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":5}"#,
        ] {
            assert_eq!(
                handle_line(&mut db, bad).await.unwrap()["error"]["code"],
                -32600,
                "{bad}"
            );
        }
        assert!(
            handle_line(&mut db, r#"{"jsonrpc":"2.0","id":5,"result":{}}"#)
                .await
                .is_none()
        );

        let tools = ask(&mut db, request(3, "tools/list", json!({}))).await;
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert!(tools
            .iter()
            .all(|t| t["annotations"]["readOnlyHint"] == true));
        let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, TOOL_NAMES);
        done(db, path).await;
    }

    #[tokio::test]
    async fn tools_read_meetings() {
        let (mut db, path) = sample("mcp-tools").await;

        let list = ask(&mut db, call("list_meetings", json!({"limit": 1}))).await;
        assert!(tool_text(&list).contains("Design 100% review"));
        assert!(!tool_text(&list).contains("Weekly sync"));
        let found = ask(&mut db, call("search_meetings", json!({"query": "budget"}))).await;
        assert!(tool_text(&found).contains("meeting-aaa1"));
        let summary = ask(
            &mut db,
            call("get_summary", json!({"meeting_id": "meeting-aaa1"})),
        )
        .await;
        assert_eq!(
            tool_text(&summary),
            "# Weekly sync\n\n## Decisions\n- Ship it"
        );
        let none = ask(
            &mut db,
            call("get_summary", json!({"meeting_id": "meeting-bbb2"})),
        )
        .await;
        assert!(tool_text(&none).contains("no summary yet"));
        let transcript = ask(
            &mut db,
            call("get_transcript", json!({"meeting_id": "meeting-aaa1"})),
        )
        .await;
        assert!(tool_text(&transcript).contains("[00:07] Ben will check the budget."));
        let actions = ask(&mut db, call("list_action_items", json!({}))).await;
        assert!(tool_text(&actions).contains("does not track"));

        let missing = ask(&mut db, call("get_summary", json!({"meeting_id": "nope"}))).await;
        assert_eq!(missing["result"]["isError"], true);
        let no_arg = ask(&mut db, call("search_meetings", json!({}))).await;
        assert_eq!(no_arg["result"]["isError"], true);
        assert_eq!(
            ask(&mut db, call("delete_everything", json!({}))).await["error"]["code"],
            -32602
        );
        done(db, path).await;

        // With no database yet, the server still answers and the tool says why it can't.
        let mut empty = Source::new(PathBuf::from("/nonexistent/swaraloka.sqlite"));
        assert_eq!(
            ask(&mut empty, request(1, "ping", json!({}))).await["result"],
            json!({})
        );
        let reply = ask(&mut empty, call("list_meetings", json!({}))).await;
        assert_eq!(reply["result"]["isError"], true);
        assert!(tool_text(&reply).contains("Open the app once"));
    }
}
