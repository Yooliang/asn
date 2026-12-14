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
