use super::*;
use super::super::mod_ops::effort_verdict;

pub(super) const SID: &str = "sid-220";

fn target(r: &Rig) -> switch::Target {
    switch::Target { pid: 220, session_id: SID.into(), name: "夥伴".into(), cwd: r.work.to_string_lossy().into_owned(), status: Some("idle".into()), args: vec![] }
}

pub(super) type Reply = Box<dyn Fn(&Value) -> Option<(bool, String)> + Send>;

pub(super) fn answering(reply: Reply) -> (Rig, Arc<Mutex<Vec<Value>>>, std::path::PathBuf) {
    let r = rig(Opt { mod_wait: 1500, mod_probe: PROBE_NEVER, ..Opt::default() });
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW - 10, "state": "idle" }));
    let settings = r.sessions.parent().unwrap().join("settings.json");
    let seen = Arc::new(Mutex::new(vec![]));
    let (control, status, seen2) = (r.control.join(format!("{SID}.json")), r.status.join(format!("{SID}.json")), seen.clone());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let Ok(text) = std::fs::read_to_string(&control) else { return };
        let c: Value = serde_json::from_str(&text).unwrap();
        if seen2.lock().unwrap().contains(&c) {
            return;
        }
        seen2.lock().unwrap().push(c.clone());
        if let Some((ok, detail)) = reply(&c) {
            std::fs::write(&status, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": ok, "detail": detail } }).to_string()).unwrap();
        }
    }));
    (r, seen, settings)
}

pub(super) fn sent(seen: &Arc<Mutex<Vec<Value>>>) -> Vec<String> {
    seen.lock().unwrap().iter().map(|c| match c["op"].as_str() {
        Some("model") => format!("model {}", c["arg"].as_str().unwrap()),
        _ => format!("/{} {}", c["command"].as_str().unwrap(), c["args"].as_str().unwrap()),
    }).collect()
}

pub(super) fn say_set(c: &Value) -> Option<(bool, String)> {
    Some((true, if c["op"] == "model" { "已切換".into() } else { format!("Set effort level to {} (saved as your default for new sessions)", c["args"].as_str().unwrap()) }))
}

#[test]
fn _6993_有外掛_先換模型再換思考強度_不關視窗() {
    let (r, seen, _) = answering(Box::new(say_set));
    let v = r.ops.switch_via_plugin(&target(&r), Some("claude-opus-5-5"), Some("high")).expect("有外掛不能退回重開");
    assert_eq!((&v["ok"], &v["model"], &v["effort"], &v["newPid"]), (&json!(true), &json!("claude-opus-5-5"), &json!("high"), &json!(220)), "{v}");
    assert_eq!(sent(&seen), ["model claude-opus-5-5", "/effort high"]);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _6993_只換其中一項_就只送那一項() {
    for (model, effort, want) in [(None, Some("max"), vec!["/effort max"]), (Some("haiku"), None, vec!["model haiku"])] {
        let (r, seen, _) = answering(Box::new(say_set));
        assert_eq!(r.ops.switch_via_plugin(&target(&r), model, effort).unwrap()["ok"], true);
        assert_eq!(sent(&seen), want);
    }
}

#[test]
fn _6993_沒有外掛_交還呼叫端走重開() {
    let r = rig(Opt::default());
    assert!(r.ops.switch_via_plugin(&target(&r), Some("haiku"), Some("high")).is_none());
    assert!(r.ops.switch_via_plugin(&target(&r), None, Some("high")).is_none());
}

#[test]
fn _6993_模型沒換成_就不再換思考強度() {
    let (r, seen, _) = answering(Box::new(|_| Some((false, "這個模型不能用".into()))));
    let v = r.ops.switch_via_plugin(&target(&r), Some("haiku"), Some("high")).unwrap();
    assert_eq!((&v["ok"], &v["reason"]), (&json!(false), &json!("這個模型不能用")), "{v}");
    assert_eq!(sent(&seen), ["model haiku"]);
}

#[test]
fn _6993_模型換了但思考強度沒換_兩件事都講清楚() {
    let (r, _, _) = answering(Box::new(|c| if c["op"] == "model" { Some((true, "已切換".into())) } else { Some((true, "Not applied: CLAUDE_CODE_EFFORT_LEVEL=low overrides effort this session".into())) }));
    let v = r.ops.switch_via_plugin(&target(&r), Some("haiku"), Some("high")).unwrap();
    assert_eq!((&v["ok"], &v["stage"], &v["model"], &v["closed"]), (&json!(false), &json!("effort"), &json!("haiku"), &json!(false)), "{v}");
    let why = v["reason"].as_str().unwrap();
    assert!(why.starts_with("模型已換成 haiku，但是思考強度沒換") && why.contains("CLAUDE_CODE_EFFORT_LEVEL"), "{why}");
}

#[test]
fn _6993_等不到思考強度的回報_說可能還沒換_不說成功() {
    let (r, _, _) = answering(Box::new(|c| (c["op"] == "model").then(|| (true, "已切換".into()))));
    let v = r.ops.switch_via_plugin(&target(&r), Some("haiku"), Some("high")).unwrap();
    assert_eq!(v["ok"], false, "{v}");
    assert!(v["reason"].as_str().unwrap().contains("思考強度可能還沒換"), "{v}");
}

#[test]
fn _6993_思考強度的回覆_只有明講換成同一檔才算() {
    assert_eq!(effort_verdict("high", "Set effort level to high (this session only)"), Ok(()));
    assert_eq!(effort_verdict("xhigh", "\u{1b}Set effort\n level to xhigh: deeper"), Ok(()));
    for said in ["Set effort level to high", "Effort isn't used on Haiku 4.5", "Not applied: x. Set effort level to max", "Couldn't set effort level: 沒權限", "已執行 /effort", ""] {
        assert!(effort_verdict("max", said).is_err(), "{said}");
    }
    assert!(effort_verdict("max", "Set effort level to high").unwrap_err().contains("看不出"), "被降檔不能說換成了");
}

fn put(file: &std::path::Path, v: &Value) {
    std::fs::write(file, v.to_string()).unwrap();
}

fn get(file: &std::path::Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
}

#[test]
fn _6993_換一位的思考強度_整台的預設不跟著改() {
    let (r, _, settings) = answering(Box::new(|_| None));
    let before = json!({ "theme": "dark", "modelSettings": { "claude-opus-5-5": { "effortLevel": "low", "autoCompactWindow": "auto" }, "claude-haiku-5-5": { "autoCompactWindow": 200000 } } });
    put(&settings, &before);
    let files = crate::claude_dirs::Dirs::from(vec![settings.clone()]);
    let kept = super::super::mod_ops::keep_default_effort(&files, &r.log);
    put(&settings, &json!({ "theme": "light", "effortLevel": "high", "modelSettings": { "claude-opus-5-5": { "effortLevel": "high", "autoCompactWindow": 300000 }, "claude-haiku-5-5": { "effortLevel": "high", "autoCompactWindow": 200000 }, "claude-sonnet-5-5": { "effortLevel": "high" } } }));
    kept.restore(&r.log);
    assert_eq!(get(&settings), json!({ "theme": "light", "modelSettings": { "claude-opus-5-5": { "effortLevel": "low", "autoCompactWindow": 300000 }, "claude-haiku-5-5": { "autoCompactWindow": 200000 } } }), "只還原思考強度，其他新改的留著");
}

#[test]
fn _6993_走外掛換完_預設檔裡新寫的思考強度拿掉() {
    let file = Arc::new(Mutex::new(std::path::PathBuf::new()));
    let f2 = file.clone();
    let (r, _, settings) = answering(Box::new(move |c| {
        put(&f2.lock().unwrap(), &json!({ "theme": "dark", "modelSettings": { "claude-opus-5-5": { "effortLevel": "high" } } }));
        say_set(c)
    }));
    *file.lock().unwrap() = settings.clone();
    put(&settings, &json!({ "theme": "dark" }));
    assert_eq!(r.ops.switch_via_plugin(&target(&r), None, Some("high")).unwrap()["ok"], true);
    assert_eq!(get(&settings), json!({ "theme": "dark" }));
}

#[test]
fn _6993_目前的思考強度照外掛狀態檔_過期或不認得就不回() {
    let r = rig(Opt::default());
    for (doc, want) in [
        (json!({ "sessionId": SID, "at": NOW, "state": "idle", "effort": "xhigh" }), Some("xhigh")),
        (json!({ "sessionId": SID, "at": NOW, "state": "idle", "effort": "超高" }), None),
        (json!({ "sessionId": SID, "at": NOW, "state": "idle" }), None),
        (json!({ "sessionId": SID, "at": NOW - crate::bridge::roster::MOD_STATUS_MAX_AGE_MS - 1, "state": "idle", "effort": "low" }), None),
    ] {
        r.status_file(SID, doc);
        assert_eq!(r.ops.plugin_effort(SID, 220).as_deref(), want);
    }
}

#[test]
fn _6993_桌面命令把模型與思考強度都交給外掛那條路() {
    let src = include_str!("../../../lib/partner_cmds.rs");
    assert!(src.contains("o.switch_via_plugin(t, model.as_deref(), effort.as_deref())"));
    assert!(src.contains("ops.plugin_effort(&sid, pid as u32)"));
}
