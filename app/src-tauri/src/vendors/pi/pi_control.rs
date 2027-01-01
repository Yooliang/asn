//! pi 視窗的遠端控制：切換模型（#235）、改名（0.2 A4）。
//! 擴充那一半見 plugins/pi/control.mjs（檔案約定與這裡一致）：
//!   ~/.asn/pi-control/<sessionId>/<請求編號>.json         請求（橋寫）{ v:1, id, op:"set_model", provider?, model, at } 或 { v:1, id, op:"set_name", name, at }
//!   ~/.asn/pi-control/<sessionId>/<請求編號>.result.json  結果（擴充寫）{ v:1, id, ok, model?, provider?, name?, error?, providers?, at }
//! 改名要擴充的功能版本 ≥ 2（登記檔的 ext）；舊擴充不認得 set_name，直接回「請更新擴充」，不寫請求。
//! ASN 開的 pi 是互動視窗加擴充，沒有 RPC 通道；擴充用 pi.setModel() 切換，而且只在 pi 閒置時處理，
//! 所以 pi 忙碌時橋端會等到逾時。這裡只有檔案與純邏輯，不啟動任何程式。
use super::pi::{read_windows, windows_dir};
use crate::bridge::roster::valid_sid;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn control_dir(home: &Path) -> PathBuf {
    crate::home::plugin_dir(home).join("pi-control")
}

fn valid_request_id(id: &str) -> bool {
    valid_sid(id)
}

pub fn valid_model(s: &str) -> bool {
    crate::model_id::valid_model_id(s) && !s.contains(['[', ']'])
}

fn needs_new_ext(model: &str) -> bool {
    model.contains(['/', '+'])
}

pub fn valid_provider(s: &str) -> bool {
    s.starts_with(|c: char| c.is_ascii_alphanumeric()) && s.len() <= 50 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub fn parse_model_spec(spec: &str) -> Option<(Option<String>, String)> {
    let t = spec.trim();
    match t.split_once('/') {
        Some((p, m)) if valid_provider(p) && valid_model(m) => Some((Some(p.to_string()), m.to_string())),
        Some(_) => None,
        None => valid_model(t).then(|| (None, t.to_string())),
    }
}

pub fn valid_thinking(s: &str) -> bool {
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"].contains(&s)
}

pub fn write_control_request(home: &Path, sid: &str, id: &str, provider: Option<&str>, model: &str, thinking: Option<&str>, now_ms: u64) -> Result<(), String> {
    if !valid_model(model) || provider.map(|p| !valid_provider(p)).unwrap_or(false) {
        return Err("模型名稱不合法（只能用英數與 . _ : / @ + -）".into());
    }
    let mut v = json!({ "v": 1, "id": id, "op": "set_model", "model": model, "at": now_ms });
    for (key, value) in [("provider", provider), ("thinking", thinking)] {
        if let Some(x) = value {
            v[key] = json!(x);
        }
    }
    write_request(home, sid, id, &v)
}

/// 改名請求（名字格式由呼叫端先驗過；擴充會再驗一次）
pub fn write_rename_request(home: &Path, sid: &str, id: &str, name: &str, now_ms: u64) -> Result<(), String> {
    write_request(home, sid, id, &json!({ "v": 1, "id": id, "op": "set_name", "name": name, "at": now_ms }))
}

fn write_request(home: &Path, sid: &str, id: &str, v: &Value) -> Result<(), String> {
    if !valid_sid(sid) || !valid_request_id(id) {
        return Err("視窗或請求編號不合法".into());
    }
    let dir = control_dir(home).join(sid);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建立控制資料夾失敗：{e}"))?;
    let target = dir.join(format!("{id}.json"));
    // 一次性的控制請求（等不到就當逾時）：純狀態
    crate::settings::atomic::write(&target, v.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| format!("寫入控制請求失敗：{e}"))
}

/// 讀擴充寫回的結果；還沒有、太大、壞掉、編號對不上都是 None（當作還沒好）
pub fn read_control_result(home: &Path, sid: &str, id: &str) -> Option<Value> {
    if !valid_sid(sid) || !valid_request_id(id) {
        return None;
    }
    let f = control_dir(home).join(sid).join(format!("{id}.result.json"));
    if std::fs::metadata(&f).ok()?.len() > 4096 {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).ok()?).ok()?;
    (v.get("id").and_then(Value::as_str) == Some(id) && v.get("ok").and_then(Value::as_bool).is_some()).then_some(v)
}

pub fn control_outcome(v: &Value) -> Result<Value, String> {
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        let mut done = json!({ "model": v.get("model").cloned().unwrap_or(Value::Null), "provider": v.get("provider").cloned().unwrap_or(Value::Null) });
        if let Some(level) = v.get("thinking").and_then(Value::as_str).filter(|l| valid_thinking(l)) {
            done["effort"] = json!(level);
        }
        return Ok(done);
    }
    Err(match v.get("error").and_then(Value::as_str).unwrap_or("") {
        "not_found" => "pi 找不到這個模型（可以用「提供者/模型」指定，例如 anthropic/claude-sonnet-5）".to_string(),
        "no_api_key" => "這個模型在這台電腦的 pi 沒有設定金鑰，不能用".to_string(),
        "ambiguous" => {
            let ps: Vec<&str> = v.get("providers").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            format!("有多個提供者都有這個模型，請用「提供者/模型」指定：{}", ps.join("、"))
        }
        _ => "pi 切換模型失敗".to_string(),
    })
}

pub fn window_session_id(home: &Path, name: &str, now_ms: u64, alive: impl Fn(u32) -> bool) -> Option<String> {
    super::pi::read_every_window(&windows_dir(home), now_ms, alive).into_iter().find(|w| w.name == name).and_then(|w| w.session_id)
}

pub fn live_window(home: &Path, sid: &str, now_ms: u64, alive: impl Fn(u32) -> bool) -> Option<crate::bridge::roster::Window> {
    read_windows(&windows_dir(home), now_ms, alive).into_iter().find(|w| w.session_id.as_deref() == Some(sid))
}

/// 切換 pi 視窗的模型（0.2 A3：pi 忙時改排隊）。
/// - pi 正在忙（登記檔 state=busy）：寫好請求就回 `{ queued: true }`。擴充只在 pi 閒下來時處理請求，所以這一輪做完就會切換；
///   以前會等到逾時回「沒有回應」，畫面說失敗，但請求還留著、之後悄悄生效。
/// - pi 閒著：等擴充寫回結果（wait_ms 內每 poll_ms 看一次）。等到逾時時 pi 若剛好變忙，照樣算排隊；
///   還是閒著卻沒回（擴充太舊、沒載入控制功能），就把請求刪掉再回失敗，免得之後悄悄生效。
/// now／sleep 可注入（測試用）。成功回 { model, provider }
pub struct SetModelEnv<'a> {
    pub now: &'a dyn Fn() -> u64,
    pub alive: &'a dyn Fn(u32) -> bool,
    pub sleep: &'a dyn Fn(u64),
    pub wait_ms: u64,
    pub poll_ms: u64,
}

/// 這個 pi 視窗現在是不是忙碌中（找不到回 None）
fn window_busy(home: &Path, sid: &str, now_ms: u64, alive: &dyn Fn(u32) -> bool) -> Option<bool> {
    read_windows(&windows_dir(home), now_ms, alive).into_iter().find(|w| w.session_id.as_deref() == Some(sid)).map(|w| w.status.as_deref() == Some("busy"))
}

fn queued(provider: Option<&str>, model: &str, thinking: Option<&str>) -> Value {
    let mut v = json!({ "queued": true, "model": model, "provider": provider });
    if let Some(level) = thinking {
        v["effort"] = json!(level);
    }
    v
}

fn next_request_id(prefix: char, now: u64) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    format!("{prefix}{now}-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed))
}

pub fn set_model(home: &Path, sid: &str, spec: &str, thinking: Option<&str>, env: &SetModelEnv) -> Result<Value, String> {
    let (provider, model) = parse_model_spec(spec).ok_or("模型名稱不合法（只能用英數與 . _ : / @ + -，可寫成 提供者/模型）")?;
    if thinking.is_some_and(|l| !valid_thinking(l)) {
        return Err(crate::i18n::text("zh-Hant", "partner.pi_no_such_effort", &[]));
    }
    let start = (env.now)();
    live_window(home, sid, start, env.alive).ok_or(NO_PI_WINDOW)?;
    if thinking.is_some() && window_ext(home, sid) < THINKING_EXT {
        return Err(crate::i18n::text("zh-Hant", "partner.pi_old_effort", &[]));
    }
    if needs_new_ext(&model) && window_ext(home, sid) < MODEL_ID_EXT {
        return Err(OLD_EXT_MODEL.into());
    }
    let id = next_request_id('m', start);
    write_control_request(home, sid, &id, provider.as_deref(), &model, thinking, start)?;
    let q = queued(provider.as_deref(), &model, thinking);
    await_request(home, sid, &id, env, q, control_outcome)
}

const NO_PI_WINDOW: &str = "找不到這個 pi 視窗（可能已經關了，或沒有裝 ASN 的 pi 擴充）";

fn window_record(home: &Path, sid: &str) -> Option<Value> {
    if !valid_sid(sid) {
        return None;
    }
    serde_json::from_str(&std::fs::read_to_string(windows_dir(home).join(format!("{sid}.json"))).ok()?).ok()
}

pub fn window_ext(home: &Path, sid: &str) -> u64 {
    window_record(home, sid).and_then(|v| v.get("ext").and_then(Value::as_u64)).unwrap_or(0)
}

pub fn window_thinking(home: &Path, sid: &str) -> Option<String> {
    window_record(home, sid)?.get("thinking").and_then(Value::as_str).filter(|l| valid_thinking(l)).map(String::from)
}

pub const THINKING_EXT: u64 = 8;

pub const MODEL_ID_EXT: u64 = 5;
pub const OLD_EXT_MODEL: &str = "這個 pi 的 ASN 擴充太舊，切換不了名稱裡有 / 或 + 的模型；請更新 pi 的 ASN 擴充並重開 pi 再試";
pub const NO_ANSWER: &str = "pi 沒有回應（可能是 pi 的 ASN 擴充太舊，請更新擴充後再試）";
pub const RENAME_EXT: u64 = 2;
pub const OLD_EXT_RENAME: &str = "這個 pi 的 ASN 擴充太舊，不能改名；請更新 pi 的 ASN 擴充後再試";

/// 改 `sid` 那一扇 pi 視窗的名字（0.2 A4；`sid` 是夥伴目錄記的對話編號，不拿舊名找）：
/// pi 正在忙就排隊（回 { queued: true }），閒著就等擴充寫回結果。成功回 { name }
pub fn set_name(home: &Path, sid: &str, new_name: &str, env: &SetModelEnv) -> Result<Value, String> {
    let start = (env.now)();
    live_window(home, sid, start, env.alive).ok_or(NO_PI_WINDOW)?;
    if window_ext(home, sid) < RENAME_EXT {
        return Err(OLD_EXT_RENAME.into());
    }
    let id = next_request_id('n', start);
    write_rename_request(home, sid, &id, new_name, start)?;
    let q = json!({ "queued": true, "name": new_name });
    await_request(home, sid, &id, env, q, rename_outcome)
}

pub fn rename_outcome(v: &Value) -> Result<Value, String> {
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(json!({ "name": v.get("name").cloned().unwrap_or(Value::Null) }))
    } else {
        Err("pi 改名失敗".to_string())
    }
}

pub fn withdraw_request(home: &Path, sid: &str, id: &str) -> Result<(), String> {
    match std::fs::remove_file(control_dir(home).join(sid).join(format!("{id}.json"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Spot {
    Busy,
    Idle,
    Unseen,
    Closed,
    Moved,
}

pub fn spot(home: &Path, sid: &str, pid: u32, now_ms: u64, alive: impl Fn(u32) -> bool) -> Spot {
    let windows = read_windows(&windows_dir(home), now_ms, &alive);
    match windows.iter().find(|w| w.session_id.as_deref() == Some(sid)) {
        Some(w) if w.status.as_deref() == Some("busy") => Spot::Busy,
        Some(_) => Spot::Idle,
        None if windows.iter().any(|w| w.pid == pid) => Spot::Moved,
        None if alive(pid) => Spot::Unseen,
        None => Spot::Closed,
    }
}

pub const ABORT_EXT: u64 = 7;

pub fn abort(home: &Path, sid: &str, env: &SetModelEnv) -> Result<(), String> {
    let not_working = || crate::i18n::text("zh-Hant", "partner.interrupt_idle", &[]);
    let start = (env.now)();
    live_window(home, sid, start, env.alive).ok_or(NO_PI_WINDOW)?;
    if window_ext(home, sid) < ABORT_EXT {
        return Err(crate::i18n::text("zh-Hant", "partner.interrupt_pi_old", &[]));
    }
    if window_busy(home, sid, start, env.alive) != Some(true) {
        return Err(not_working());
    }
    let id = next_request_id('a', start);
    write_request(home, sid, &id, &json!({ "v": 1, "id": id, "op": "abort", "at": start }))?;
    let mut waited = 0;
    loop {
        if let Some(r) = read_control_result(home, sid, &id) {
            return match r["error"].as_str() {
                _ if r["ok"] == true => Ok(()),
                Some("idle") => Err(not_working()),
                _ => Err(crate::i18n::text("zh-Hant", "partner.interrupt_pi_failed", &[])),
            };
        }
        if waited >= env.wait_ms {
            if let Err(why) = withdraw_request(home, sid, &id) {
                elog!("[ASN] pi abort request {id} could not be withdrawn: {why}");
            }
            return Err(NO_ANSWER.into());
        }
        (env.sleep)(env.poll_ms);
        waited += env.poll_ms;
    }
}

pub const COMMAND_EXT: u64 = 9;

#[derive(Debug, PartialEq, Eq)]
pub enum Ran {
    Queued,
    Compacting,
    Sent,
}

pub fn run_command(home: &Path, sid: &str, command: &str, args: &str, env: &SetModelEnv) -> Result<Ran, String> {
    let start = (env.now)();
    live_window(home, sid, start, env.alive).ok_or(NO_PI_WINDOW)?;
    if window_ext(home, sid) < COMMAND_EXT {
        return Err(crate::i18n::text("zh-Hant", "pi_slash.old_ext", &[]));
    }
    let id = next_request_id('c', start);
    write_request(home, sid, &id, &json!({ "v": 1, "id": id, "op": "run_command", "command": command, "args": args, "at": start }))?;
    let r = await_request(home, sid, &id, env, json!({ "did": "queued" }), |v| match v["error"].as_str() {
        _ if v["ok"] == true => Ok(v.clone()),
        Some("terminal_only") => Err(crate::i18n::text("zh-Hant", "pi_slash.terminal_only", &[])),
        Some("not_compacted") => Err(crate::i18n::text("zh-Hant", "pi_slash.not_compacted", &[])),
        _ => Err(crate::i18n::text("zh-Hant", "pi_slash.failed", &[])),
    })?;
    Ok(match r["did"].as_str() {
        Some("queued") => Ran::Queued,
        Some("compacting") => Ran::Compacting,
        _ => Ran::Sent,
    })
}

fn await_request(home: &Path, sid: &str, id: &str, env: &SetModelEnv, mut queued_v: Value, outcome: impl Fn(&Value) -> Result<Value, String>) -> Result<Value, String> {
    queued_v["request"] = json!(id);
    if window_busy(home, sid, (env.now)(), env.alive) == Some(true) {
        return Ok(queued_v);
    }
    let mut waited = 0;
    loop {
        if let Some(r) = read_control_result(home, sid, id) {
            return outcome(&r);
        }
        if waited >= env.wait_ms {
            if window_busy(home, sid, (env.now)(), env.alive) == Some(true) {
                return Ok(queued_v);
            }
            return if withdraw_request(home, sid, id).is_ok() { Err(NO_ANSWER.into()) } else { Ok(queued_v) };
        }
        (env.sleep)(env.poll_ms);
        waited += env.poll_ms;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;

    fn put_window(home: &Path, sid: &str, name: &str, pid: u32) {
        let d = windows_dir(home);
        std::fs::create_dir_all(&d).unwrap();
        let v = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": name, "pid": pid, "cwd": "D:/g/x", "state": "idle", "at": NOW });
        std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
    }
    fn home() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }
    fn env<'a>(sleep: &'a dyn Fn(u64), wait_ms: u64) -> SetModelEnv<'a> {
        SetModelEnv { now: &|| NOW, alive: &|_| true, sleep, wait_ms, poll_ms: 500 }
    }
    /// 假擴充：把控制資料夾裡還沒有結果的請求都回上指定的結果
    fn fake_extension(home: &Path, sid: &str, reply: Value) {
        let dir = control_dir(home).join(sid);
        for e in std::fs::read_dir(&dir).unwrap().flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            let Some(id) = n.strip_suffix(".json") else { continue };
            if id.ends_with(".result") || dir.join(format!("{id}.result.json")).exists() {
                continue;
            }
            let mut r = reply.clone();
            r["v"] = json!(1);
            r["id"] = json!(id);
            std::fs::write(dir.join(format!("{id}.result.json")), r.to_string()).unwrap();
        }
    }

    #[test]
    fn 模型名稱_合法與不合法() {
        for ok in ["claude-sonnet-5", "gpt-6-sol", "MiniMax-M3.1-Flash", "a:b@c_d.e"] {
            assert!(valid_model(ok), "{ok}");
        }
        for bad in ["", "a b", "../x", "x;calc", "a//b", "a[b]", &"x".repeat(101)] {
            assert!(!valid_model(bad), "{bad}");
        }
        assert!(valid_provider("openai-codex") && !valid_provider("a b") && !valid_provider("a/b") && !valid_provider(""));
        assert_eq!(parse_model_spec("claude-sonnet-5"), Some((None, "claude-sonnet-5".into())));
        assert_eq!(parse_model_spec(" xai/grok-4.7 "), Some((Some("xai".into()), "grok-4.7".into())));
        for bad in ["", "a/", "/m", "a/b//c", "x y", "a b/c"] {
            assert_eq!(parse_model_spec(bad), None, "{bad}");
        }
    }

    #[test]
    fn 控制請求_原子寫入_欄位完整_壞值拒絕() {
        let h = home();
        write_control_request(h.path(), "s1", "r1", Some("anthropic"), "claude-sonnet-5", None, NOW).unwrap();
        write_control_request(h.path(), "s1", "r2", None, "gpt-6-sol", None, NOW).unwrap();
        let dir = control_dir(h.path()).join("s1");
        let mut names: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        names.sort();
        assert_eq!(names, vec!["r1.json", "r2.json"], "沒有暫存檔殘留");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("r1.json")).unwrap()).unwrap();
        assert_eq!((v["v"].as_u64(), v["id"].as_str(), v["op"].as_str(), v["model"].as_str(), v["provider"].as_str(), v["at"].as_u64()), (Some(1), Some("r1"), Some("set_model"), Some("claude-sonnet-5"), Some("anthropic"), Some(NOW)));
        let v2: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("r2.json")).unwrap()).unwrap();
        assert!(v2.get("provider").is_none(), "沒給提供者就不寫");
        assert!(write_control_request(h.path(), "../s", "r", None, "m", None, NOW).is_err());
        assert!(write_control_request(h.path(), "s1", "../r", None, "m", None, NOW).is_err());
        assert!(write_control_request(h.path(), "s1", "r3", None, "bad model", None, NOW).is_err());
        assert!(write_control_request(h.path(), "s1", "r3", Some("a/b"), "m", None, NOW).is_err());
    }

    #[test]
    fn 控制結果_讀取與轉成中文() {
        let h = home();
        let dir = control_dir(h.path()).join("s1");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(read_control_result(h.path(), "s1", "r1").is_none(), "還沒有");
        std::fs::write(dir.join("r1.result.json"), json!({"v":1,"id":"r1","ok":true,"model":"claude-fable-5","provider":"anthropic","at":NOW}).to_string()).unwrap();
        let r = read_control_result(h.path(), "s1", "r1").unwrap();
        assert_eq!(control_outcome(&r).unwrap(), json!({"model":"claude-fable-5","provider":"anthropic"}));
        std::fs::write(dir.join("r2.result.json"), json!({"v":1,"id":"other","ok":true}).to_string()).unwrap();
        assert!(read_control_result(h.path(), "s1", "r2").is_none(), "編號對不上不採用");
        std::fs::write(dir.join("r3.result.json"), "{壞").unwrap();
        assert!(read_control_result(h.path(), "s1", "r3").is_none());
        std::fs::write(dir.join("r4.result.json"), "x".repeat(5000)).unwrap();
        assert!(read_control_result(h.path(), "s1", "r4").is_none(), "太大不讀");
        let e = |v: Value| control_outcome(&v).unwrap_err();
        assert!(e(json!({"ok":false,"error":"not_found"})).contains("找不到這個模型"));
        assert!(e(json!({"ok":false,"error":"no_api_key"})).contains("沒有設定金鑰"));
        assert!(e(json!({"ok":false,"error":"ambiguous","providers":["a","b"]})).contains("a、b"));
        assert_eq!(e(json!({"ok":false,"error":"failed"})), "pi 切換模型失敗");
        assert_eq!(e(json!({"ok":false})), "pi 切換模型失敗");
    }

    #[test]
    fn 切換模型_找視窗_寫請求_等到結果() {
        let h = home();
        put_window(h.path(), "s1", "pi-a", 100);
        let calls = std::cell::Cell::new(0u32);
        let sleep = |_ms: u64| {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                // 擴充收到的請求內容要對
                let dir = control_dir(h.path()).join("s1");
                let reqs: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().collect();
                assert_eq!(reqs.len(), 1, "只有一個請求檔");
                let req: Value = serde_json::from_str(&std::fs::read_to_string(reqs[0].path()).unwrap()).unwrap();
                assert_eq!((req["model"].as_str(), req["provider"].as_str()), (Some("claude-sonnet-5"), Some("anthropic")));
                fake_extension(h.path(), "s1", json!({"ok":true,"model":"claude-sonnet-5","provider":"anthropic","at":NOW}));
            }
        };
        let r = set_model(h.path(), "s1", "anthropic/claude-sonnet-5", None, &env(&sleep, 10_000)).unwrap();
        assert_eq!(r, json!({"model":"claude-sonnet-5","provider":"anthropic"}));
        assert_eq!(calls.get(), 2);
    }

    fn put_window_ext(home: &Path, sid: &str, name: &str, ext: u64, state: &str) {
        let d = windows_dir(home);
        std::fs::create_dir_all(&d).unwrap();
        let v = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": sid, "name": name, "pid": 100, "cwd": "D:/g/x", "state": state, "at": NOW });
        std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
    }

    #[test]
    fn 改名_新擴充_寫set_name請求_等到結果_忙時排隊_舊擴充直接請更新不寫請求() {
        let h = home();
        put_window_ext(h.path(), "s1", "pi-a", 2, "idle");
        let sleep = |_ms: u64| {
            let dir = control_dir(h.path()).join("s1");
            let req: Value = std::fs::read_dir(&dir).unwrap().flatten().find(|e| !e.file_name().to_string_lossy().contains("result")).map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).unwrap()).unwrap()).unwrap();
            assert_eq!((req["op"].as_str(), req["name"].as_str()), (Some("set_name"), Some("小葛")));
            fake_extension(h.path(), "s1", json!({"ok":true,"name":"小葛","at":NOW}));
        };
        assert_eq!(set_name(h.path(), "s1", "小葛", &env(&sleep, 10_000)).unwrap(), json!({"name":"小葛"}));
        // 忙：寫好請求就回排隊
        let h2 = home();
        put_window_ext(h2.path(), "s2", "pi-b", 2, "busy");
        let r = set_name(h2.path(), "s2", "小葛", &env(&|_| panic!("忙的時候不等"), 10_000)).unwrap();
        assert_eq!(r["queued"], json!(true));
        assert_eq!(std::fs::read_dir(control_dir(h2.path()).join("s2")).unwrap().count(), 1, "請求留著，做完這一輪擴充就會處理");
        // 舊擴充（沒有 ext）：不寫請求、直接請更新
        let h3 = home();
        put_window(h3.path(), "s3", "pi-c", 100);
        assert_eq!(set_name(h3.path(), "s3", "小葛", &env(&|_| panic!("不等"), 10_000)).unwrap_err(), OLD_EXT_RENAME);
        assert!(!control_dir(h3.path()).join("s3").exists(), "舊擴充不寫請求");
        // 擴充回失敗
        let h4 = home();
        put_window_ext(h4.path(), "s4", "pi-d", 2, "idle");
        let sleep4 = |_ms: u64| fake_extension(h4.path(), "s4", json!({"ok":false,"error":"failed","at":NOW}));
        assert_eq!(set_name(h4.path(), "s4", "小葛", &env(&sleep4, 10_000)).unwrap_err(), "pi 改名失敗");
    }

    #[test]
    fn 同名的兩扇視窗_切換模型與改名只動被指定的那一扇() {
        let h = home();
        put_window_ext(h.path(), "sA", "同名", 2, "idle");
        put_window_ext(h.path(), "sB", "同名", 2, "busy");
        let r = set_model(h.path(), "sB", "claude-sonnet-5", None, &env(&|_| panic!("忙的時候不等"), 10_000)).unwrap();
        assert_eq!(r["queued"], json!(true));
        assert_eq!(std::fs::read_dir(control_dir(h.path()).join("sB")).unwrap().count(), 1);
        assert!(!control_dir(h.path()).join("sA").exists(), "同名的另一扇沒被動到");
        let r = set_name(h.path(), "sB", "小葛", &env(&|_| panic!("忙的時候不等"), 10_000)).unwrap();
        assert_eq!(r["queued"], json!(true));
        assert!(!control_dir(h.path()).join("sA").exists(), "改名也一樣");
        assert_eq!(live_window(h.path(), "sA", NOW, |_| true).map(|w| w.pid), Some(100));
        assert!(live_window(h.path(), "sZ", NOW, |_| true).is_none());
    }

    #[test]
    fn 切換模型_失敗情形_沒有視窗_壞名稱_逾時_擴充回錯() {
        let h = home();
        put_window(h.path(), "s1", "pi-a", 100);
        let no_sleep = |_ms: u64| {};
        assert!(set_model(h.path(), "s9", "m", None, &env(&no_sleep, 1000)).unwrap_err().contains("找不到這個 pi 視窗"));
        assert!(set_model(h.path(), "s1", "bad name", None, &env(&no_sleep, 1000)).unwrap_err().contains("不合法"));
        let dead = SetModelEnv { now: &|| NOW, alive: &|p| p != 100, sleep: &no_sleep, wait_ms: 1000, poll_ms: 500 };
        assert!(set_model(h.path(), "s1", "m", None, &dead).unwrap_err().contains("找不到這個 pi 視窗"), "pid 已死的視窗不算");
        let n = std::cell::Cell::new(0u32);
        let sl = |_ms: u64| n.set(n.get() + 1);
        assert!(set_model(h.path(), "s1", "m", None, &env(&sl, 1500)).unwrap_err().contains("沒有回應"));
        assert_eq!(n.get(), 3, "等 1500ms、每 500ms 看一次");
        let sleep_err = |_ms: u64| fake_extension(h.path(), "s1", json!({"ok":false,"error":"not_found","at":NOW}));
        assert!(set_model(h.path(), "s1", "nope", None, &env(&sleep_err, 10_000)).unwrap_err().contains("找不到這個模型"));
    }
}
