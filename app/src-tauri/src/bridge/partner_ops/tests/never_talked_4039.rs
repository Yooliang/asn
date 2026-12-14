use super::*;

const SID: &str = "sid-220";

fn never_talked(r: &Rig) {
    std::fs::remove_file(r.projects.join("D--Github-工作").join(format!("{SID}.jsonl"))).unwrap();
}

fn untouched(r: &Rig) {
    assert!(r.terminated().is_empty(), "原視窗不能被關");
    assert!(r.launched().is_empty(), "不能開新視窗");
}

#[test]
fn _4039_還沒講過話的夥伴切換模型_不關原視窗_白話說沒換() {
    let r = rig(Opt::default());
    never_talked(&r);
    let res = r.run("model", json!({ "model": "haiku" }));
    assert_eq!(res.status, "failed");
    assert_eq!(res.detail, crate::launch::switch::NEVER_TALKED_MODEL);
    untouched(&r);
}

#[test]
fn _4039_還沒講過話的夥伴改名走重開這條路_同樣不關原視窗() {
    let r = rig(Opt::default());
    never_talked(&r);
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.starts_with("這位夥伴還沒講過話，沒有對話可以接著開，名字沒換"), "{}", res.detail);
    untouched(&r);
}

#[test]
fn _4039_講過話的夥伴照舊切換與改名() {
    let r = rig(Opt::default());
    assert_eq!(r.run("model", json!({ "model": "haiku" })).status, "ok");
    let r = rig(Opt::default());
    assert_eq!(r.run("rename", json!({ "new_name": "新名字" })).status, "ok");
}

#[test]
fn _4039_有外掛的視窗還沒講過話也能切換_不走重開所以不需要對話紀錄() {
    let r = rig(Opt::default());
    never_talked(&r);
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "已切換" } }));
    let res = r.run("model", json!({ "model": "haiku" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    untouched(&r);
}
