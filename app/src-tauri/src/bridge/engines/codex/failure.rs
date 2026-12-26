use super::super::acp_worker::half_done;
use super::super::codex_state::{turn_used_tools, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES};
use super::Inner;
use crate::bridge::core::Core;
use serde_json::{json, Value};
use std::path::Path;

fn error_key(t: &Value) -> String {
    match t.pointer("/error/codexErrorInfo") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(o)) => o.keys().next().cloned().unwrap_or_default(),
        _ => String::new(),
    }
}

fn why(t: &Value) -> &str {
    t.pointer("/error/message").and_then(Value::as_str).or_else(|| t.get("status").and_then(Value::as_str)).unwrap_or("原因不明")
}

fn spent(t: &Value) -> bool {
    error_key(t) == "usageLimitExceeded" || Core::is_payment_error(why(t))
}

pub(super) fn turn_failure(who: &str, t: &Value, used_tools: bool) -> String {
    if spent(t) {
        let what = "Codex 額度用完了";
        return if used_tools { half_done(who, &format!("{what}。")) } else { what.into() };
    }
    if error_key(t) == "unauthorized" {
        return "Codex 的 ChatGPT 登入失效了，請在這台電腦重新登入".into();
    }
    if matches!(t.get("status").and_then(Value::as_str), Some("interrupted") | Some("inProgress")) {
        return half_done(who, "這一輪被中斷了。");
    }
    half_done(who, &format!("這一輪出錯：{}。", why(t).chars().take(200).collect::<String>()))
}

impl Inner {
    pub(super) async fn explain_failure(&self, who: &str, thread_id: &str, t: &Value) -> String {
        turn_failure(who, t, spent(t) && self.used_tools(thread_id, t).await)
    }

    async fn used_tools(&self, thread_id: &str, t: &Value) -> bool {
        let read = self.request("thread/read", json!({ "threadId": thread_id })).await;
        let path = read.as_ref().ok().and_then(|r| r.pointer("/thread/path")).and_then(Value::as_str);
        let turn = t.get("id").and_then(Value::as_str).unwrap_or("");
        path.and_then(|p| turn_used_tools(Path::new(p), turn, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES)).unwrap_or_else(|| {
            self.ctx.log(format!("codex 讀不到這一輪做過什麼（{turn}），當作可能做了一半"));
            true
        })
    }
}

#[cfg(test)]
mod tests;
