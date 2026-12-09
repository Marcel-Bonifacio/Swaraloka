//! A read-only MCP server over stdin and stdout, for tools running on this computer.
//!
//! One JSON-RPC message per line. Nothing listens on the network, and no tool
//! here can change the database.

use anyhow::Result;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::db::{clamp_limit, transcript_text, Db};

const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/// Longest transcript returned in one call, in characters.
const MAX_TRANSCRIPT_CHARS: usize = 200_000;

pub async fn serve(db: &Db) -> Result<()> {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        if let Some(reply) = handle_line(db, &line).await {
            out.write_all(reply.to_string().as_bytes()).await?;
            out.write_all(b"\n").await?;
            out.flush().await?;
        }
    }
    Ok(())
}

/// The reply to one message, or nothing for notifications.
pub async fn handle_line(db: &Db, line: &str) -> Option<Value> {
    let message: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(_) => return Some(error(Value::Null, -32700, "Parse error")),
    };
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str);
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let (Some(id), Some(method)) = (id.clone(), method) else {
        // A notification, or a reply to something we never asked: nothing to say.
        return match (id, method) {
            (Some(id), None)
                if message.get("result").is_none() && message.get("error").is_none() =>
            {
                Some(error(id, -32600, "Invalid request"))
            }
            _ => None,
        };
    };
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
            match call_tool(db, name, &args).await {
                Ok(Some(text)) => {
                    result(id, json!({ "content": [{ "type": "text", "text": text }] }))
                }
                Ok(None) => error(id, -32602, &format!("Unknown tool: {}", name)),
                // A tool that fails reports it in its result, so the caller can read why.
                Err(e) => result(
                    id,
                    json!({ "content": [{ "type": "text", "text": e.to_string() }], "isError": true }),
                ),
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

/// Runs a tool. `Ok(None)` means there is no tool with that name.
async fn call_tool(db: &Db, name: &str, args: &Value) -> Result<Option<String>> {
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
        _ => return Ok(None),
    };
    Ok(Some(text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::tests::sample_db;

    async fn ask(db: &Db, message: Value) -> Value {
        handle_line(db, &message.to_string()).await.unwrap()
    }

    fn tool_text(reply: &Value) -> &str {
        reply["result"]["content"][0]["text"].as_str().unwrap()
    }

    #[tokio::test]
    async fn speaks_the_protocol() {
        let (db, path) = sample_db("mcp").await;
        let init = ask(&db, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}})).await;
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "swaraloka");
        let newer = ask(&db, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2099-01-01"}})).await;
        assert_eq!(newer["result"]["protocolVersion"], PROTOCOL_VERSIONS[0]);

        assert!(handle_line(
            &db,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#
        )
        .await
        .is_none());
        assert_eq!(
            ask(&db, json!({"jsonrpc":"2.0","id":"a","method":"ping"})).await["result"],
            json!({})
        );
        assert_eq!(
            handle_line(&db, "{nope").await.unwrap()["error"]["code"],
            -32700
        );
        assert_eq!(
            ask(
                &db,
                json!({"jsonrpc":"2.0","id":2,"method":"resources/list"})
            )
            .await["error"]["code"],
            -32601
        );

        let tools = ask(&db, json!({"jsonrpc":"2.0","id":3,"method":"tools/list"})).await;
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 5);
        assert!(tools
            .iter()
            .all(|t| t["annotations"]["readOnlyHint"] == true));
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn tools_read_meetings() {
        let (db, path) = sample_db("mcp-tools").await;
        let call = |name: &str, arguments: Value| json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}});

        let list = ask(&db, call("list_meetings", json!({"limit": 1}))).await;
        assert!(
            tool_text(&list).contains("Design 100% review")
                && !tool_text(&list).contains("Weekly sync")
        );
        let found = ask(&db, call("search_meetings", json!({"query": "budget"}))).await;
        assert!(tool_text(&found).contains("meeting-aaa1"));
        let summary = ask(
            &db,
            call("get_summary", json!({"meeting_id": "meeting-aaa1"})),
        )
        .await;
        assert_eq!(
            tool_text(&summary),
            "# Weekly sync\n\n## Decisions\n- Ship it"
        );
        let none = ask(
            &db,
            call("get_summary", json!({"meeting_id": "meeting-bbb2"})),
        )
        .await;
        assert!(tool_text(&none).contains("no summary yet"));
        let transcript = ask(
            &db,
            call("get_transcript", json!({"meeting_id": "meeting-aaa1"})),
        )
        .await;
        assert!(tool_text(&transcript).contains("[00:07] Ben will check the budget."));
        let actions = ask(&db, call("list_action_items", json!({}))).await;
        assert!(tool_text(&actions).contains("does not track"));

        let missing = ask(&db, call("get_summary", json!({"meeting_id": "nope"}))).await;
        assert_eq!(missing["result"]["isError"], true);
        let no_arg = ask(&db, call("search_meetings", json!({}))).await;
        assert_eq!(no_arg["result"]["isError"], true);
        assert_eq!(
            ask(&db, call("delete_everything", json!({}))).await["error"]["code"],
            -32602
        );
        let _ = std::fs::remove_file(path);
    }
}
