use super::super::acp_client::AcpClient;
use super::super::acp_policy::{describe_acp_request, Req, WorkerError};
use super::super::acp_worker::Guard;
use super::Shared;
use serde_json::{json, Value};

const READS: [&str; 2] = ["read", "read_image"];
const SEARCHES: [&str; 2] = ["glob", "grep"];
const OTHERS: [&str; 5] = ["write", "edit", "apply_patch", "bash", "pwsh"];

pub(super) fn unasked_step(update: &Value) -> Option<Req> {
    let text = |k: &str| update.get(k).and_then(Value::as_str).unwrap_or("");
    if text("sessionUpdate") != "tool_call" || !["", "other"].contains(&text("kind")) {
        return None;
    }
    let title = text("title");
    let kind = if READS.contains(&title) {
        "read"
    } else if SEARCHES.contains(&title) {
        "search"
    } else if OTHERS.contains(&title) {
        "execute"
    } else {
        return None;
    };
    let mut call = update.clone();
    call["kind"] = json!(kind);
    if let Some(p) = call.pointer_mut("/rawInput/pattern").filter(|p| title == "glob" && p.as_str().is_some_and(|p| p.starts_with(['{', '[']))) {
        *p = json!(format!("./{}", p.as_str().unwrap_or_default()));
    }
    let mut req = describe_acp_request(&json!({ "toolCall": call }));
    req.tool = title.to_string();
    Some(req)
}

pub(super) fn watch(sh: &Shared, guard: &dyn Guard, log: &super::super::rpc::Log, update: &Value) {
    let crossed = super::asks::heard(sh, update).or_else(|| {
        let req = unasked_step(update)?;
        guard.check_tool(&req, "", false, None).err().map(|why| (why, req.summary))
    });
    let Some((why, summary)) = crossed else { return };
    log(format!("policy violation: {summary} ({why}) → 結束這一輪"));
    *sh.violation.lock().unwrap() = Some((why, summary));
    if let Some(client) = sh.client.lock().unwrap().as_ref() {
        AcpClient::stop(client);
    }
}

pub(super) fn violation_of(sh: &Shared) -> Option<WorkerError> {
    let (why, summary) = sh.violation.lock().unwrap().take()?;
    let mut e = WorkerError::new("violation", why);
    e.summary = Some(summary);
    Some(e)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(title: &str, kind: &str, input: Value) -> Value {
        json!({"sessionUpdate": "tool_call", "toolCallId": "t1", "title": title, "kind": kind, "status": "in_progress", "rawInput": input})
    }

    #[test]
    fn 沒先問就動手的步驟_1917_讀和找照讀取判定_其他只看路徑() {
        let read = unasked_step(&step("read", "other", json!({"file_path": "/etc/hostname"}))).unwrap();
        assert_eq!((read.category.as_str(), read.paths.clone()), ("read", vec!["/etc/hostname".to_string()]));
        assert_eq!(unasked_step(&step("grep", "other", json!({"pattern": "x", "path": "/a"}))).unwrap().category, "read");
        assert_eq!(unasked_step(&step("bash", "other", json!({"command": "ls"}))).unwrap().category, "execute");
    }

    #[test]
    fn 沒先問就動手的步驟_1917_找檔的樣式用大括號開頭_不當成看不懂的參數() {
        let of = |pattern: &str| unasked_step(&step("glob", "other", json!({"pattern": pattern}))).unwrap().paths;
        assert_eq!(of("{src,app}/**/*.ts"), ["./{src,app}/**/*.ts"]);
        assert_eq!(of("/home/u/.ssh/*"), ["/home/u/.ssh/*"]);
    }

    #[test]
    fn 沒先問就動手的步驟_1917_自己報得出種類的程式照舊_不多管() {
        assert!(unasked_step(&step("read", "read", json!({"path": "/a"}))).is_none());
        assert!(unasked_step(&step("todo_write", "other", json!({}))).is_none());
        assert!(unasked_step(&json!({"sessionUpdate": "tool_call_update", "title": "read"})).is_none());
    }
}
