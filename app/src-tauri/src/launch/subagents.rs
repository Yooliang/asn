use super::console;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use crate::quota_core::parse_iso_secs;
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, SystemTime};

/// 最多讀記錄檔尾端這麼多位元組
const TAIL_BYTES: u64 = 4 * 1024 * 1024;
/// 記錄檔超過這麼久沒更新，視為視窗已不在，不列任何子代理
const STALE: Duration = Duration::from_secs(2 * 60 * 60);
/// 畫面上最多列幾個、每個描述最多幾個字
const MAX_ITEMS: usize = 20;
const MAX_DESC_CHARS: usize = 60;

#[derive(Deserialize)]
pub struct SubagentsReq {
    pub partner_id: PartnerId,
    #[serde(skip)]
    pub window: Option<Result<u32, String>>,
    #[serde(skip)]
    pub codex_talk: Option<String>,
}

impl SubagentsReq {
    pub(crate) fn addressed(self, directory: Option<&PartnerDirectory>, started: &dyn Fn(u32) -> Option<u64>) -> Self {
        let codex_talk = directory.and_then(|d| d.get(&self.partner_id)).filter(|p| p.engine.0 == crate::bridge::engines::codex::ENGINE_ID).and_then(|p| p.session).map(|s| s.to_string());
        let window = Some(console::pid_of_partner(directory, &self.partner_id, started));
        Self { window, codex_talk, ..self }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Running {
    pub id: String,
    pub description: String,
    pub kind: String,
}

fn short(s: &str) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > MAX_DESC_CHARS {
        let mut t: String = one.chars().take(MAX_DESC_CHARS).collect();
        t.push('…');
        t
    } else {
        one
    }
}

struct Open {
    run: Running,
    task_id: Option<String>,
}

fn notified_agents(v: &Value) -> Vec<&str> {
    let text = match v.get("type").and_then(Value::as_str) {
        Some("queue-operation") => v.get("content").and_then(Value::as_str),
        Some("user") if v.pointer("/origin/kind").and_then(Value::as_str) == Some("task-notification") => v.pointer("/message/content").and_then(Value::as_str),
        _ => None,
    };
    text.unwrap_or("")
        .split("<task-notification>")
        .skip(1)
        .filter_map(|t| t.trim_start().strip_prefix("<task-id>")?.split_once("</task-id>"))
        .map(|(id, _)| id)
        .collect()
}

pub fn running_subagents(text: &str, since_ms: i64) -> Vec<Running> {
    let mut open: Vec<Open> = Vec::new();
    let mut seen: Vec<(String, Running)> = Vec::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true) || sent_ms(&v).is_some_and(|t| t < since_ms) {
            continue;
        }
        for id in notified_agents(&v) {
            open.retain(|o| o.task_id.as_deref() != Some(id));
        }
        let Some(content) = v.pointer("/message/content").and_then(Value::as_array) else { continue };
        match v.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                for new in content.iter().filter_map(launched) {
                    if !open.iter().any(|o| o.run.id == new.run.id) {
                        open.push(new);
                    }
                }
            }
            Some("user") => {
                let result = |k: &str| v.pointer(&format!("/toolUseResult/{k}")).and_then(Value::as_str);
                let in_background = result("agentId").filter(|_| result("status") == Some("async_launched"));
                for id in content.iter().filter(|i| i.get("type").and_then(Value::as_str) == Some("tool_result")).filter_map(|i| i.get("tool_use_id").and_then(Value::as_str)) {
                    match (in_background, open.iter_mut().find(|o| o.run.id == id)) {
                        (Some(task_id), Some(o)) => {
                            o.task_id = Some(task_id.to_string());
                            seen.push((task_id.to_string(), o.run.clone()));
                        }
                        _ => open.retain(|o| o.run.id != id),
                    }
                }
                if let Some((task_id, run)) = result("resumedAgentId").and_then(|id| seen.iter().find(|(a, _)| a == id)) {
                    if !open.iter().any(|o| o.task_id.as_ref() == Some(task_id)) {
                        open.push(Open { run: run.clone(), task_id: Some(task_id.clone()) });
                    }
                }
            }
            _ => {}
        }
    }
    open.into_iter().map(|o| o.run).collect()
}

fn launched(item: &Value) -> Option<Open> {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
    if text(item, "type") != "tool_use" || !["Task", "Agent"].contains(&text(item, "name").as_str()) {
        return None;
    }
    let id = item.get("id").and_then(Value::as_str)?.to_string();
    let input = item.get("input").unwrap_or(&Value::Null);
    let description = Some(text(input, "description")).filter(|d| !d.is_empty()).unwrap_or_else(|| text(input, "prompt"));
    Some(Open { run: Running { id, description: short(&description), kind: short(&text(input, "subagent_type")) }, task_id: None })
}

fn sent_ms(v: &Value) -> Option<i64> {
    let t = v.get("timestamp").and_then(Value::as_str)?;
    let ms: i64 = t.get(20..23).and_then(|m| m.parse().ok()).unwrap_or(0);
    parse_iso_secs(&format!("{}Z", t.get(..19)?)).map(|s| s + ms)
}

fn read_tail(path: &Path) -> Option<String> {
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    f.take(TAIL_BYTES).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf).into_owned();
    if start > 0 {
        return Some(text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or_default());
    }
    Some(text)
}

pub(super) fn alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        console::win::pid_alive(pid)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        true
    }
}

fn none(known: bool) -> Value {
    json!({ "ok": true, "known": known, "count": 0, "items": [] })
}

pub(super) fn query_with(sessions: impl Into<crate::claude_dirs::Dirs>, pid: Option<u32>, is_alive: impl Fn(u32) -> bool, now: SystemTime, since_ms: impl Fn(u32) -> i64) -> Value {
    let Some(pid) = pid.filter(|p| is_alive(*p)) else { return none(false) };
    let sessions: crate::claude_dirs::Dirs = sessions.into();
    let list = console::read_sessions(&sessions);
    let Some(sid) = console::session_id_of_pid(&list, pid) else { return none(false) };
    let projects = sessions.sibling("projects");
    let Some(file) = super::resume::transcript_files(&projects, &sid, None).next() else { return none(false) };
    let fresh = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .map(|t| now.duration_since(t).map(|d| d < STALE).unwrap_or(true))
        .unwrap_or(false);
    if !fresh {
        return none(true);
    }
    let Some(text) = read_tail(&file) else { return none(false) };
    listed(running_subagents(&text, since_ms(pid)))
}

fn listed(all: Vec<Running>) -> Value {
    let count = all.len();
    let items: Vec<Running> = all.into_iter().take(MAX_ITEMS).collect();
    json!({ "ok": true, "known": true, "count": count, "items": items })
}

fn started_at(pid: u32) -> i64 {
    crate::heartbeat::process_started_ms(pid).and_then(|t| i64::try_from(t).ok()).unwrap_or(0)
}

fn pi_tasks(home: &Path, pid: u32, now_ms: u64, started: &dyn Fn(u32) -> Option<u64>) -> Option<Option<Vec<Running>>> {
    let dir = crate::bridge::engines::pi::windows_dir(home);
    let window = crate::bridge::engines::pi::read_windows(&dir, now_ms, |p| p == pid).into_iter().next()?;
    if started(pid).is_none_or(|at| at > window.updated_at) {
        return None;
    }
    let seen = crate::bridge::engines::pi::subagents_of(&dir, window.session_id.as_deref()?);
    Some(seen.map(|all| all.into_iter().map(|(id, name)| Running { id, description: short(&name), kind: String::new() }).collect()))
}

fn pi_answer(home: &Path, pid: u32, now_ms: u64, started: &dyn Fn(u32) -> Option<u64>) -> Option<Value> {
    Some(pi_tasks(home, pid, now_ms, started)?.map_or_else(|| none(false), listed))
}

pub fn subagents_query(req: SubagentsReq) -> Result<Value, String> {
    if let Some(talk) = &req.codex_talk {
        return Ok(super::codex_open::agents::running(talk).map_or_else(|| none(false), listed));
    }
    if let Some(answer) = req.window.as_ref().and_then(|w| w.as_ref().ok()).and_then(|pid| pi_answer(&crate::identity::home_dir(), *pid, crate::heartbeat::now_ms(), &crate::heartbeat::process_started_ms)) {
        return Ok(answer);
    }
    Ok(query_with(crate::claude_dirs::session_dirs(), req.window.and_then(Result::ok), alive, SystemTime::now(), started_at))
}

#[cfg(test)]
mod background_tests;
#[cfg(test)] #[path = "../vendors/pi/pi_subagents_1918_tests.rs"] mod pi_1918_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn asst(tool: &str, id: &str, input: Value) -> String {
        json!({ "type": "assistant", "message": { "content": [{ "type": "text", "text": "好" }, { "type": "tool_use", "id": id, "name": tool, "input": input }] } }).to_string()
    }
    fn result(id: &str) -> String {
        json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": id, "content": "完成" }] } }).to_string()
    }

    #[test]
    fn 沒有結果的子代理才算正在跑() {
        let t = [
            asst("Task", "t1", json!({ "description": "查登入流程", "subagent_type": "Explore", "prompt": "很長的提示" })),
            asst("Agent", "t2", json!({ "description": "寫測試" })),
            asst("Bash", "t3", json!({ "command": "ls" })),
            result("t1"),
        ]
        .join("\n");
        let r = running_subagents(&t, 0);
        assert_eq!(r, vec![Running { id: "t2".into(), description: "寫測試".into(), kind: "".into() }]);
    }

    #[test]
    fn 沒有描述用提示_壞行與子代理內部訊息略過_描述會截短() {
        let long = "字".repeat(100);
        let mut side: Value = serde_json::from_str(&asst("Task", "s1", json!({ "description": "內部" }))).unwrap();
        side["isSidechain"] = json!(true);
        let t = ["不是 JSON {{".to_string(), asst("Task", "t1", json!({ "prompt": long })), side.to_string(), "{\"type\":\"user\"}".into()].join("\n");
        let r = running_subagents(&t, 0);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].id, "t1");
        assert_eq!(r[0].description.chars().count(), MAX_DESC_CHARS + 1);
        assert!(r[0].description.ends_with('…'));
    }

    fn setup(home: &Path, sid: &str, lines: &[String]) -> PathBuf {
        let sessions = home.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(sessions.join("4242.json"), json!({ "pid": 4242, "name": "小幫手", "sessionId": sid, "kind": "interactive", "startedAt": 1 }).to_string()).unwrap();
        let proj = home.join("projects").join("D--fake-proj");
        fs::create_dir_all(&proj).unwrap();
        fs::write(proj.join(format!("{sid}.jsonl")), lines.join("\n")).unwrap();
        sessions
    }

    #[test]
    fn 依入口認出的程序找到記錄檔並列出子代理() {
        let d = tempfile::tempdir().unwrap();
        let s = setup(d.path(), "abc-123", &[asst("Task", "t1", json!({ "description": "掃描資料夾" }))]);
        let r = query_with(&s, Some(4242), |_| true, SystemTime::now(), |_| 0);
        assert_eq!(r["count"], 1);
        assert_eq!(r["items"][0]["description"], "掃描資料夾");
        assert_eq!(query_with(&s, None, |_| true, SystemTime::now(), |_| 0)["count"], 0);
        assert_eq!(query_with(&s, Some(9999), |_| true, SystemTime::now(), |_| 0)["count"], 0);
        assert_eq!(query_with(&s, Some(4242), |_| false, SystemTime::now(), |_| 0)["count"], 0);
    }

    #[test]
    fn 同名兩扇視窗只列被指定那一扇的子代理() {
        let d = tempfile::tempdir().unwrap();
        let s = setup(d.path(), "abc-123", &[asst("Task", "t1", json!({ "description": "甲的工作" }))]);
        fs::write(s.join("5555.json"), json!({ "pid": 5555, "name": "小幫手", "sessionId": "other-9", "kind": "interactive", "startedAt": 2 }).to_string()).unwrap();
        let proj = d.path().join("projects").join("D--fake-proj");
        fs::write(proj.join("other-9.jsonl"), asst("Task", "t9", json!({ "description": "乙的工作" }))).unwrap();
        let first = query_with(&s, Some(4242), |_| true, SystemTime::now(), |_| 0);
        let second = query_with(&s, Some(5555), |_| true, SystemTime::now(), |_| 0);
        assert_eq!(first["items"][0]["description"], "甲的工作");
        assert_eq!(second["items"][0]["description"], "乙的工作");
    }

    #[test]
    fn 入口沒認到這一位就是找不到() {
        let req = SubagentsReq { partner_id: crate::bridge::alert_key::test_partner("甲"), window: None, codex_talk: None };
        assert!(req.window.is_none(), "沒經過入口就沒有程序");
        let addressed = req.addressed(None, &|_| None);
        assert_eq!(addressed.window, Some(Err(crate::launch::console_resolve::NOT_FOUND.to_string())), "橋沒在跑＝找不到，不猜");
    }

    #[test]
    fn 記錄檔太久沒更新就不列() {
        let d = tempfile::tempdir().unwrap();
        let s = setup(d.path(), "abc-123", &[asst("Task", "t1", json!({ "description": "x" }))]);
        let later = SystemTime::now() + STALE + Duration::from_secs(60);
        let r = query_with(&s, Some(4242), |_| true, later, |_| 0);
        assert_eq!(r["count"], 0);
        assert_eq!(r["known"], true);
    }

    #[test]
    fn 只讀尾端時丟掉被切一半的第一行() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("big.jsonl");
        let filler = json!({ "type": "user", "message": { "content": [] }, "pad": "x".repeat(1000) }).to_string();
        let mut body = asst("Task", "old", json!({ "description": "太舊" })) + "\n";
        for _ in 0..(TAIL_BYTES as usize / filler.len() + 5) {
            body.push_str(&filler);
            body.push('\n');
        }
        body.push_str(&asst("Task", "new", json!({ "description": "新的" })));
        fs::write(&p, body).unwrap();
        let r = running_subagents(&read_tail(&p).unwrap(), 0);
        assert_eq!(r.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["new"]);
    }
}
