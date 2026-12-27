use super::super::acp_client::AcpClient;
use super::super::acp_policy::{describe_acp_request, Req, WorkerError};
use super::super::acp_worker::Guard;
use super::Shared;
use serde_json::{json, Value};

const READS: [&str; 2] = ["read", "read_image"];
const SEARCHES: [&str; 2] = ["glob", "grep"];
const OTHERS: [&str; 5] = ["write", "edit", "apply_patch", "bash", "pwsh"];

const KEEP: usize = 64;

#[derive(Default)]
pub(super) struct Steps {
    pub(super) live: bool,
    asked: Vec<String>,
    told: Vec<(String, Value)>,
}

fn id_of(call: &Value) -> String {
    call.get("toolCallId").and_then(Value::as_str).unwrap_or_default().to_string()
}

fn keep<T>(list: &mut Vec<T>, one: T) {
    if list.len() >= KEEP {
        list.remove(0);
    }
    list.push(one);
}

impl Steps {
    pub(super) fn asked(&mut self, params: &Value) {
        keep(&mut self.asked, id_of(&params["toolCall"]));
    }

    fn done_unasked(&mut self, update: &Value) -> Option<Req> {
        let text = |k: &str| update.get(k).and_then(Value::as_str).unwrap_or("");
        let id = id_of(update);
        if id.is_empty() || !text("sessionUpdate").starts_with("tool_call") {
            return None;
        }
        if update.get("rawInput").is_some() && !["", "other"].contains(&text("kind")) {
            self.told.retain(|(i, _)| *i != id);
            keep(&mut self.told, (id.clone(), update.clone()));
        }
        if !["in_progress", "completed"].contains(&text("status")) || self.asked.contains(&id) {
            return None;
        }
        let at = self.told.iter().position(|(i, _)| *i == id)?;
        let mut req = describe_acp_request(&json!({ "toolCall": self.told.remove(at).1 }));
        req.paths.retain(|p| !p.is_empty());
        (req.category != "write" || !req.paths.is_empty()).then_some(req)
    }
}

pub(super) fn unasked_step(update: &Value) -> Option<Req> {
    let text = |k: &str| update.get(k).and_then(Value::as_str).unwrap_or("");
    if text("sessionUpdate") != "tool_call" || !["", "other"].contains(&text("kind")) || update.pointer("/_meta/x.ai~1tool").is_some() {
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
    let mut req = describe_acp_request(&json!({ "toolCall": call }));
    req.tool = title.to_string();
    Some(req)
}

pub(super) fn watch(sh: &Shared, guard: &dyn Guard, log: &super::super::rpc::Log, update: &Value) {
    let done = {
        let mut steps = sh.steps.lock().unwrap();
        if !steps.live {
            return;
        }
        steps.done_unasked(update)
    };
    let Some(req) = done.or_else(|| unasked_step(update)) else { return };
    let Err(why) = guard.check_tool(&req, "", false, None) else { return };
    log(format!("policy violation: {} ({why}) → 結束這一輪", req.summary));
    *sh.violation.lock().unwrap() = Some((why, req.summary));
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

    fn told(id: &str, kind: &str, input: Value) -> Value {
        json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "kind": kind, "title": "x", "rawInput": input})
    }

    fn at(id: &str, status: &str) -> Value {
        json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "status": status, "rawOutput": {}})
    }

    #[test]
    fn 安全_1917_沒問過就做完的才判定_問過的不管_只報一次() {
        let mut s = Steps::default();
        let write = json!({"variant": "Write", "file_path": "/out/a.txt", "content": "x"});
        assert!(s.done_unasked(&told("a", "edit", write.clone())).is_none(), "還沒動手，可能正要問");
        let req = s.done_unasked(&at("a", "completed")).unwrap();
        assert_eq!((req.category.as_str(), req.paths[0].as_str()), ("write", "/out/a.txt"));
        assert!(s.done_unasked(&at("a", "completed")).is_none(), "同一步只報一次");
        s.asked(&json!({"toolCall": {"toolCallId": "b"}}));
        s.done_unasked(&told("b", "edit", write.clone()));
        assert!(s.done_unasked(&at("b", "completed")).is_none(), "問過、放行的照常");
        s.done_unasked(&told("c", "edit", write));
        assert!(s.done_unasked(&at("c", "failed")).is_none(), "沒做成的不算");
        s.done_unasked(&told("d", "execute", json!({"command": "ls"})));
        assert_eq!(s.done_unasked(&at("d", "in_progress")).unwrap().category, "execute");
    }

    #[test]
    fn 沒先問就動手的步驟_1917_自己報得出種類的程式照舊_不多管() {
        assert!(unasked_step(&step("read", "read", json!({"path": "/a"}))).is_none());
        assert!(unasked_step(&step("todo_write", "other", json!({}))).is_none());
        let grok = json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "write", "rawInput": {"file_path": "/w/a.txt"}, "_meta": {"x.ai/tool": {"name": "write", "kind": "write", "read_only": false}}});
        assert!(unasked_step(&grok).is_none(), "Grok 先報一次沒有種類的，接著才問；不能在問之前就當成違規");
        assert!(unasked_step(&json!({"sessionUpdate": "tool_call_update", "title": "read"})).is_none());
    }
}
