//! 對話上方「工作項目」大按鈕的列表（#539 之三）：這個本機 Claude 視窗正在跑哪些背景工作。
//! 資料來源：ASN 的 Claude Code 外掛寫的狀態檔 `~/.asn/status/<sessionId>.json` 裡的 `tasks`
//! （外掛從 Stop hook 的 background_tasks 取 id／說明／類型，不存指令全文）。
//! 視窗名字 → sessions/<pid>.json 找 sessionId（同子代理查詢）→ 讀狀態檔。全程只讀檔、不啟動子程序。
//! 狀態檔是別的程式寫的：只取看得懂的字串欄位、再截一次長度；檔太大、壞檔、sessionId 不符、過期一律當沒有。
//! 舊版外掛沒有 tasks：只從 detail「背景工作 N 件」讀件數，列表空著。
//! #1368：每筆多一個 st（run＝在跑／idle＝閒置，白名單，其他或缺一律當在跑）；回傳 count 只算在跑的、idle 另給閒置件數
//! （新版外掛 detail 是「背景工作 N 件・閒置 M 件」；沒有「閒置」那段就是 0）。
use super::console;
use crate::bridge::engines::acp_aside::Work;
use crate::bridge::roster::{valid_sid, MOD_BUSY_MAX_AGE_MS};
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_BYTES: u64 = 16 * 1024;
const MAX_ITEMS: usize = 20;
const MAX_DESC_CHARS: usize = 60;
const MAX_ID_CHARS: usize = 64;
const MAX_KIND_CHARS: usize = 24;

#[derive(Deserialize)]
pub struct TasksReq {
    /// 畫面指的是哪一位夥伴（#2479）
    pub partner_id: PartnerId,
    /// 入口照代號認出的程序，或找不到的原因（見 [`TasksReq::addressed`]）；`None`＝入口沒認過，一律當找不到。不從前端收
    #[serde(skip)]
    pub window: Option<Result<u32, String>>,
}

impl TasksReq {
    /// 命令入口照代號到目錄找那一位現在的程序，之後只認這個結果；沒有代號、目錄不認得、程序已不在＝找不到（不退回拿名字猜）
    pub(crate) fn addressed(self, directory: Option<&PartnerDirectory>, started: &dyn Fn(u32) -> Option<u64>) -> Self {
        let window = Some(console::pid_of_partner(directory, &self.partner_id, started));
        Self { window, ..self }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct TaskItem {
    pub id: String,
    pub description: String,
    pub kind: String,
    /// "run"＝在跑、"idle"＝閒置；只有這兩種
    pub st: String,
}

const ST_RUN: &str = "run";
const ST_IDLE: &str = "idle";

/// 狀態檔每筆的 st → 只認 "idle"，其他（含沒寫、不是字串）一律當在跑
fn run_state(v: Option<&Value>) -> String {
    let st = if v.and_then(Value::as_str) == Some(ST_IDLE) { ST_IDLE } else { ST_RUN };
    st.to_string()
}

fn clip(s: &str, max: usize) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let one: String = one.chars().filter(|c| !c.is_control()).collect();
    if one.chars().count() > max {
        let mut t: String = one.chars().take(max).collect();
        t.push('…');
        t
    } else {
        one
    }
}

fn plain(v: Option<&Value>, max: usize, ok: impl Fn(char) -> bool) -> String {
    let s = v.and_then(Value::as_str).unwrap_or("").trim();
    if s.is_empty() || s.chars().count() > max || !s.chars().all(ok) {
        return String::new();
    }
    s.to_string()
}

/// detail「背景工作 N 件」→ N（舊版外掛只有件數；新版的 N 只算在跑的）
pub fn count_from_detail(detail: &str) -> Option<usize> {
    number_after(detail, "背景工作")
}

/// detail「・閒置 M 件」→ M（#1368；沒有這段就是 None）
pub fn idle_from_detail(detail: &str) -> Option<usize> {
    number_after(detail, "閒置")
}

/// detail 裡「<label> N 件」的 N
fn number_after(detail: &str, label: &str) -> Option<usize> {
    let rest = detail.split(label).nth(1)?.trim_start();
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() || !rest[digits.len()..].trim_start().starts_with('件') {
        return None;
    }
    digits.parse().ok()
}

/// 狀態檔內容 → 背景工作列表。不是陣列、每筆不是物件、欄位不是字串都略過；最多 MAX_ITEMS 筆
pub fn parse_tasks(v: &Value) -> Vec<TaskItem> {
    let Some(arr) = v.get("tasks").and_then(Value::as_array) else { return Vec::new() };
    arr.iter()
        .filter_map(|t| {
            let o = t.as_object()?;
            let id = plain(o.get("id"), MAX_ID_CHARS, |c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'));
            let description = clip(o.get("desc").and_then(Value::as_str).unwrap_or(""), MAX_DESC_CHARS);
            let kind = plain(o.get("kind"), MAX_KIND_CHARS, |c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ' '));
            let st = run_state(o.get("st"));
            (!id.is_empty() || !description.is_empty() || !kind.is_empty()).then_some(TaskItem { id, description, kind, st })
        })
        .take(MAX_ITEMS)
        .collect()
}

fn none(known: bool) -> Value {
    json!({ "ok": true, "known": known, "count": 0, "idle": 0, "items": [] })
}

/// 讀 `<status>/<sid>.json`；不採用（不存在、太大、壞檔、sessionId 不符、過期、不是 background）回 None
fn read_status(status: &Path, sid: &str, now_ms: u64) -> Option<Value> {
    if !valid_sid(sid) {
        return None;
    }
    let path = status.join(format!("{sid}.json"));
    if std::fs::metadata(&path).ok()?.len() > MAX_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
    if v.get("sessionId").and_then(Value::as_str) != Some(sid) {
        return None;
    }
    let at = v.get("at").and_then(Value::as_u64)?;
    if now_ms.abs_diff(at) > MOD_BUSY_MAX_AGE_MS {
        return None;
    }
    (v.get("state").and_then(Value::as_str) == Some("background")).then_some(v)
}

/// `sessions`＝Claude 的 sessions 資料夾；`status`＝~/.asn/status；`pid`＝入口照代號認出的程序（沒認到＝`None`，回「不知道」）
pub(crate) fn query_with(sessions: impl Into<crate::claude_dirs::Dirs>, status: &Path, pid: Option<u32>, is_alive: impl Fn(u32) -> bool, now_ms: u64) -> Value {
    let Some(pid) = pid.filter(|p| is_alive(*p)) else { return none(false) };
    let list = console::read_sessions(sessions);
    let Some(sid) = console::session_id_of_pid(&list, pid) else { return none(false) };
    let Some(v) = read_status(status, &sid, now_ms) else { return none(true) };
    let items = parse_tasks(&v);
    let detail = v.get("detail").and_then(Value::as_str).unwrap_or("");
    let said = count_from_detail(detail).unwrap_or(0);
    let said_idle = idle_from_detail(detail).unwrap_or(0);
    let idle_items = items.iter().filter(|t| t.st == ST_IDLE).count();
    let run_items = items.len() - idle_items;
    json!({ "ok": true, "known": true, "count": said.max(run_items), "idle": said_idle.max(idle_items), "items": items })
}

fn status_dir() -> PathBuf {
    crate::identity::home_dir().join(".asn").join("status")
}

use crate::heartbeat::now_ms;

use super::subagents::alive;

struct Told(Mutex<Vec<(u32, Vec<TaskItem>)>>);

static TOLD: Told = Told(Mutex::new(Vec::new()));

pub(crate) fn set_told(list: impl IntoIterator<Item = (u32, Vec<Work>)>) {
    TOLD.set(list);
}

impl Told {
    fn set(&self, list: impl IntoIterator<Item = (u32, Vec<Work>)>) {
        let items = |all: Vec<Work>| all.into_iter().map(|w| TaskItem { id: w.id, description: w.name, kind: w.kind, st: ST_RUN.into() }).collect();
        let told = list.into_iter().filter(|(pid, _)| *pid != 0).map(|(pid, all)| (pid, items(all))).collect();
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = told;
    }

    fn of(&self, pid: u32) -> Option<Value> {
        let told = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let (_, items) = told.iter().find(|(p, _)| *p == pid)?;
        Some(json!({ "ok": true, "known": true, "count": items.len(), "idle": 0, "items": items.iter().take(MAX_ITEMS).collect::<Vec<_>>() }))
    }
}

pub fn tasks_query(req: TasksReq) -> Result<Value, String> {
    if let Some(told) = req.window.as_ref().and_then(|w| w.as_ref().ok()).and_then(|pid| TOLD.of(*pid)) {
        return Ok(told);
    }
    Ok(query_with(crate::claude_dirs::session_dirs(), &status_dir(), req.window.and_then(Result::ok), alive, now_ms()))
}

#[cfg(test)]
mod told_tests;
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const NOW: u64 = 1_800_000_000_000;

    fn setup(home: &Path, sid: &str, status: Option<Value>) -> (PathBuf, PathBuf) {
        let sessions = home.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(sessions.join("4242.json"), json!({ "pid": 4242, "name": "小幫手", "sessionId": sid, "kind": "interactive", "startedAt": 1 }).to_string()).unwrap();
        let st = home.join("status");
        fs::create_dir_all(&st).unwrap();
        if let Some(v) = status {
            fs::write(st.join(format!("{sid}.json")), v.to_string()).unwrap();
        }
        (sessions, st)
    }

    fn doc(sid: &str, tasks: Value) -> Value {
        json!({ "sessionId": sid, "state": "background", "detail": "背景工作 2 件", "at": NOW, "turnId": "t", "plugin": "asn@1", "tasks": tasks })
    }

    #[test]
    fn 件數從說明文字讀() {
        assert_eq!(count_from_detail("背景工作 3 件"), Some(3));
        assert_eq!(count_from_detail("資料夾・背景工作 12 件"), Some(12));
        assert_eq!(count_from_detail("背景工作中"), None);
        assert_eq!(count_from_detail("背景工作 x 件"), None);
        assert_eq!(count_from_detail("背景工作 3"), None);
        assert_eq!(count_from_detail(""), None);
    }

    #[test]
    fn 列表只取看得懂的字串欄位_怪格式略過_說明截短() {
        let long = "字".repeat(100);
        let v = json!({ "tasks": [
            { "id": "b1", "desc": "跑  測試\n第二行", "kind": "shell" },
            { "id": 7, "desc": 8, "kind": { "x": 1 } },
            "str", null, [],
            { "id": "../x", "desc": long, "kind": "很長的類型名稱超過二十四個字元的那一種東西" },
            { "id": "b3" },
        ] });
        let r = parse_tasks(&v);
        assert_eq!(r[0], TaskItem { id: "b1".into(), description: "跑 測試 第二行".into(), kind: "shell".into(), st: "run".into() });
        assert_eq!(r[1].id, "", "路徑符號的代號不收");
        assert_eq!(r[1].kind, "");
        assert_eq!(r[1].description.chars().count(), MAX_DESC_CHARS + 1);
        assert_eq!(r[2], TaskItem { id: "b3".into(), description: "".into(), kind: "".into(), st: "run".into() });
        assert_eq!(r.len(), 3);
        assert!(parse_tasks(&json!({ "tasks": "壞" })).is_empty());
        assert!(parse_tasks(&json!({})).is_empty());
        let many: Vec<Value> = (0..50).map(|i| json!({ "id": format!("t{i}"), "desc": "x" })).collect();
        assert_eq!(parse_tasks(&json!({ "tasks": many })).len(), MAX_ITEMS);
    }

    #[test]
    fn 閒置件數從說明文字讀() {
        assert_eq!(count_from_detail("背景工作 1 件・閒置 2 件"), Some(1));
        assert_eq!(idle_from_detail("背景工作 1 件・閒置 2 件"), Some(2));
        assert_eq!(count_from_detail("背景工作 0 件・閒置 3 件"), Some(0));
        assert_eq!(idle_from_detail("背景工作 0 件・閒置 3 件"), Some(3));
        assert_eq!(idle_from_detail("背景工作 2 件"), None);
        assert_eq!(idle_from_detail("閒置中"), None);
    }

    #[test]
    fn 每筆的在跑閒置只收兩種值_其他或缺當在跑() {
        let v = json!({ "tasks": [
            { "id": "a", "st": "idle" },
            { "id": "b", "st": "run" },
            { "id": "c" },
            { "id": "d", "st": "completed" },
            { "id": "e", "st": 1 },
            { "id": "f", "st": "IDLE" },
        ] });
        let st: Vec<String> = parse_tasks(&v).into_iter().map(|t| t.st).collect();
        assert_eq!(st, vec!["idle", "run", "run", "run", "run", "run"]);
    }

    #[test]
    fn 新版外掛_件數只算在跑的_閒置另給() {
        let d = tempfile::tempdir().unwrap();
        let mut v = doc("abc-123", json!([{ "id": "b1", "desc": "建置", "st": "run" }, { "id": "m1", "desc": "看日誌", "st": "idle" }, { "id": "m2", "desc": "舊監看", "st": "idle" }]));
        v["detail"] = json!("背景工作 1 件・閒置 2 件");
        let (s, st) = setup(d.path(), "abc-123", Some(v));
        let r = query_with(&s, &st, Some(4242), |_| true, NOW);
        assert_eq!(r["count"], 1);
        assert_eq!(r["idle"], 2);
        assert_eq!(r["items"][0]["st"], "run");
        assert_eq!(r["items"][1]["st"], "idle");
        assert_eq!(r["items"].as_array().unwrap().len(), 3);
        // 全部閒置
        let d2 = tempfile::tempdir().unwrap();
        let mut v2 = doc("abc-123", json!([{ "id": "m1", "st": "idle" }]));
        v2["detail"] = json!("背景工作 0 件・閒置 1 件");
        let (s2, st2) = setup(d2.path(), "abc-123", Some(v2));
        let r2 = query_with(&s2, &st2, Some(4242), |_| true, NOW);
        assert_eq!(r2["count"], 0);
        assert_eq!(r2["idle"], 1);
    }

    #[test]
    fn 依入口認出的程序讀狀態檔的列表() {
        let d = tempfile::tempdir().unwrap();
        let (s, st) = setup(d.path(), "abc-123", Some(doc("abc-123", json!([{ "id": "b1", "desc": "建置", "kind": "shell" }, { "id": "b2", "desc": "查資料" }]))));
        let r = query_with(&s, &st, Some(4242), |_| true, NOW);
        assert_eq!(r["count"], 2);
        assert_eq!(r["idle"], 0, "沒有 st 的舊資料都當在跑");
        assert_eq!(r["items"][0]["description"], "建置");
        assert_eq!(r["items"][0]["st"], "run");
        assert_eq!(r["items"][1]["kind"], "");
        // 入口沒認到程序、認到別的程序、視窗已不在：安靜地回 0 件
        assert_eq!(query_with(&s, &st, None, |_| true, NOW)["count"], 0);
        assert_eq!(query_with(&s, &st, Some(9999), |_| true, NOW)["count"], 0);
        assert_eq!(query_with(&s, &st, Some(4242), |_| false, NOW)["count"], 0);
    }

    /// #2479：同名的兩扇視窗各有自己的程序與狀態檔，查詢只看入口認出的那一扇
    #[test]
    fn 同名兩扇視窗只列被指定那一扇的背景工作() {
        let d = tempfile::tempdir().unwrap();
        let (s, st) = setup(d.path(), "abc-123", Some(doc("abc-123", json!([{ "id": "b1", "desc": "甲的建置" }]))));
        fs::write(s.join("5555.json"), json!({ "pid": 5555, "name": "小幫手", "sessionId": "other-9", "kind": "interactive", "startedAt": 2 }).to_string()).unwrap();
        fs::write(st.join("other-9.json"), doc("other-9", json!([{ "id": "b9", "desc": "乙的查資料" }])).to_string()).unwrap();
        assert_eq!(query_with(&s, &st, Some(4242), |_| true, NOW)["items"][0]["description"], "甲的建置");
        assert_eq!(query_with(&s, &st, Some(5555), |_| true, NOW)["items"][0]["description"], "乙的查資料");
    }

    /// 沒有代號（橋沒在跑、目錄不認得）就是找不到，不退回拿名字猜
    #[test]
    fn 入口沒認到這一位就是找不到() {
        let req = TasksReq { partner_id: crate::bridge::alert_key::test_partner("甲"), window: None };
        let addressed = req.addressed(None, &|_| None);
        assert_eq!(addressed.window, Some(Err(crate::launch::console_resolve::NOT_FOUND.to_string())));
    }

    #[test]
    fn 舊版外掛沒有列表_只回件數() {
        let d = tempfile::tempdir().unwrap();
        let mut v = doc("abc-123", json!(null));
        v.as_object_mut().unwrap().remove("tasks");
        let (s, st) = setup(d.path(), "abc-123", Some(v));
        let r = query_with(&s, &st, Some(4242), |_| true, NOW);
        assert_eq!(r["count"], 2);
        assert_eq!(r["idle"], 0);
        assert_eq!(r["items"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn 過期_不是背景_代號不符_壞檔_太大_都當沒有() {
        let cases: Vec<(&str, Box<dyn Fn(&Path)>)> = vec![
            ("過期", Box::new(|st: &Path| fs::write(st.join("abc-123.json"), json!({ "sessionId": "abc-123", "state": "background", "at": NOW - MOD_BUSY_MAX_AGE_MS - 1, "tasks": [{ "id": "b" }] }).to_string()).unwrap())),
            ("閒置", Box::new(|st: &Path| fs::write(st.join("abc-123.json"), json!({ "sessionId": "abc-123", "state": "idle", "at": NOW, "tasks": [{ "id": "b" }] }).to_string()).unwrap())),
            ("代號不符", Box::new(|st: &Path| fs::write(st.join("abc-123.json"), json!({ "sessionId": "zzz", "state": "background", "at": NOW, "tasks": [{ "id": "b" }] }).to_string()).unwrap())),
            ("壞檔", Box::new(|st: &Path| fs::write(st.join("abc-123.json"), "{ 半份").unwrap())),
            ("太大", Box::new(|st: &Path| fs::write(st.join("abc-123.json"), json!({ "sessionId": "abc-123", "state": "background", "at": NOW, "pad": "x".repeat(MAX_BYTES as usize) }).to_string()).unwrap())),
            ("沒有檔", Box::new(|_: &Path| {})),
        ];
        for (why, write) in cases {
            let d = tempfile::tempdir().unwrap();
            let (s, st) = setup(d.path(), "abc-123", None);
            write(&st);
            let r = query_with(&s, &st, Some(4242), |_| true, NOW);
            assert_eq!(r["count"], 0, "{why}");
            assert_eq!(r["known"], true, "{why}");
        }
    }

    #[test]
    fn 工作階段代號帶路徑符號不讀檔() {
        let d = tempfile::tempdir().unwrap();
        let (s, st) = setup(d.path(), "../evil", None);
        fs::write(d.path().join("evil.json"), doc("../evil", json!([{ "id": "b" }])).to_string()).unwrap();
        assert_eq!(query_with(&s, &st, Some(4242), |_| true, NOW)["count"], 0);
    }
}
