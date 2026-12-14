use super::*;

const SID: &str = "sid-220";

fn target(r: &Rig) -> switch::Target {
    switch::Target { pid: 220, session_id: SID.into(), name: "夥伴".into(), cwd: r.work.to_string_lossy().into_owned(), status: Some("idle".into()), args: vec![] }
}

fn control_id() -> String {
    format!("local-model-220-{NOW}")
}

#[test]
fn _4039_電腦版本機切換_有外掛先走外掛_不關視窗不重開() {
    let r = rig(Opt::default());
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": control_id(), "ok": true, "detail": "已切換" } }));
    let v = r.ops.model_via_plugin(&target(&r), "haiku").expect("有外掛不能退回重開");
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["model"], "haiku");
    assert_eq!(v["newPid"], 220);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _4184_電腦版本機切換_控制檔送出的指令是換型號_帶的是傳進來的型號() {
    let r = rig(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW - 10, "state": "idle", "plugin": "asn@0.3.20", "turnId": "t1" }));
    let seen = Arc::new(Mutex::new(None::<Value>));
    let (control, status, seen2) = (r.control.join(format!("{SID}.json")), r.status.join(format!("{SID}.json")), seen.clone());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let c: Value = serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap();
        *seen2.lock().unwrap() = Some(c.clone());
        std::fs::write(&status, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": true, "detail": "已切換" } }).to_string()).unwrap();
    }));
    let v = r.ops.model_via_plugin(&target(&r), "haiku").expect("有外掛不能退回重開");
    assert_eq!(v["ok"], true, "{v}");
    let c = seen.lock().unwrap().clone().expect("外掛要收到控制檔");
    assert_eq!((c["op"].as_str(), c["arg"].as_str(), c["id"].as_str()), (Some("model"), Some("haiku"), Some(control_id().as_str())), "{c}");
}

#[test]
fn _4039_電腦版本機切換_沒有外掛就交還呼叫端走重開() {
    let r = rig(Opt::default());
    assert!(r.ops.model_via_plugin(&target(&r), "haiku").is_none());
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _4039_電腦版本機切換_外掛回報失敗_照實說_不關視窗() {
    let r = rig(Opt::default());
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": control_id(), "ok": false, "detail": "這個模型這個帳號不能用" } }));
    let v = r.ops.model_via_plugin(&target(&r), "haiku").expect("外掛有回報就不能退回重開");
    assert_eq!(v["ok"], false);
    assert_eq!(v["reason"], "這個模型這個帳號不能用");
    assert_eq!(v["closed"], false);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _4039_電腦版本機切換_同一位夥伴有別的操作在做就不動手_做完才放行() {
    let r = rig(Opt::default());
    let partner = crate::bridge::alert_key::test_partner("夥伴");
    let key = vec![partner.to_string()];
    assert!(r.ops.claim(&key));
    let busy = r.ops.local_model_guard(&partner).err().expect("別的操作佔著時不能搶");
    assert_eq!(busy["ok"], false);
    assert_eq!(busy["reason"], super::mod_ops::LOCAL_BUSY_MODEL);
    assert_eq!(busy["closed"], false);
    r.ops.release(&key);
    let guard = r.ops.local_model_guard(&partner).expect("放掉之後可以搶");
    assert!(r.ops.local_model_guard(&partner).is_err(), "拿著時別人搶不到");
    drop(guard);
    assert!(r.ops.local_model_guard(&partner).is_ok(), "丟掉守衛就放掉");
}

#[test]
fn _4039_電腦版本機切換_等外掛最久一百秒_比遠端的十分鐘短_也不放長短的設定() {
    assert_eq!(super::mod_ops::local_wait_ms(600_000), 100_000);
    assert_eq!(super::mod_ops::local_wait_ms(5_000), 5_000);
    let t = crate::launch::switch::Timing::real();
    let reopen_worst_ms = t.close_grace_ms + t.gone_wait_ms + t.appear_wait_ms + crate::launch::win_term::RELAUNCH_WAIT_MS;
    assert!(super::mod_ops::local_wait_ms(u64::MAX) + reopen_worst_ms <= crate::launch::MODEL_SWITCH_OUTER_SECS * 1000, "外掛等滿之後再退回重開，總共不能超過桌面命令的外層逾時");
}

#[test]
fn _4126_查詢目前模型_有外掛照狀態檔_沒外掛回無() {
    let r = rig(Opt::default());
    assert!(r.ops.plugin_model(SID, 220).is_none());
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "model": "claude-sonnet-4-5" }));
    assert_eq!(r.ops.plugin_model(SID, 220), Some(Some("claude-sonnet-4-5".to_string())));
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW - crate::bridge::roster::MOD_STATUS_MAX_AGE_MS - 1, "state": "idle", "model": "claude-sonnet-4-5" }));
    assert!(r.ops.plugin_model(SID, 220).is_none(), "狀態檔過期但程序還活著，確認框不能說不關窗");
}
