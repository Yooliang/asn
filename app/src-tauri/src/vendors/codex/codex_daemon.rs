use super::codex_command;
use crate::nowin::NoWindow;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

const TALK_MS: u64 = 8_000;
const HANDSHAKE_URL: &str = "ws://localhost/";

pub(super) struct Step {
    pub method: &'static str,
    pub params: Value,
}

async fn talk(env: &[(String, String)], steps: &[Step]) -> Result<Vec<Value>, String> {
    let (command, mut args) = codex_command(env)?;
    args.extend(["app-server".to_string(), "proxy".to_string()]);
    let mut child = tokio::process::Command::new(&command)
        .no_window()
        .args(&args)
        .env_clear()
        .envs(crate::bridge::engines::codex_child_env(env))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    let (Some(from), Some(to)) = (child.stdout.take(), child.stdin.take()) else { return Err("no stdio on the app-server proxy".into()) };
    let (mut ws, _) = tokio_tungstenite::client_async(HANDSHAKE_URL, tokio::io::join(from, to)).await.map_err(|e| e.to_string())?;
    let init = Step { method: "initialize", params: json!({ "clientInfo": { "name": "asn", "title": "asn", "version": "0.1.0" } }) };
    let mut out = vec![];
    for (i, step) in std::iter::once(&init).chain(steps).enumerate() {
        ws.send(Message::text(json!({ "id": i, "method": step.method, "params": step.params }).to_string())).await.map_err(|e| e.to_string())?;
        let answer = loop {
            let Some(got) = ws.next().await else { return Err("connection closed".into()) };
            let Message::Text(text) = got.map_err(|e| e.to_string())? else { continue };
            let Ok(v) = serde_json::from_str::<Value>(text.as_str()) else { continue };
            if v.get("method").is_none() && v.get("id").and_then(Value::as_u64) == Some(i as u64) {
                break v;
            }
        };
        if let Some(e) = answer.get("error").filter(|e| !e.is_null()) {
            return Err(format!("{}: {}", step.method, e.get("message").and_then(Value::as_str).unwrap_or("no message")));
        }
        if i == 0 {
            ws.send(Message::text(json!({ "method": "initialized" }).to_string())).await.map_err(|e| e.to_string())?;
            continue;
        }
        out.push(answer.get("result").cloned().unwrap_or(Value::Null));
    }
    Ok(out)
}

pub(super) fn ask(env: &[(String, String)], steps: &[Step]) -> Result<Vec<Value>, String> {
    crate::rt::block_on(async { tokio::time::timeout(Duration::from_millis(TALK_MS), talk(env, steps)).await.unwrap_or_else(|_| Err(crate::err_code::TIMED_OUT.into())) })
}

pub(super) fn holds(env: &[(String, String)], thread: &str) -> bool {
    let loaded = ask(env, &[Step { method: "thread/loaded/list", params: json!({}) }]);
    loaded.is_ok_and(|r| r.first().and_then(|v| v.get("data")).and_then(Value::as_array).is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(thread))))
}
