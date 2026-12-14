use super::*;

fn forget_conversation(e: &Env) {
    let projects = e.dir.parent().unwrap().join("projects").join("p");
    std::fs::remove_file(projects.join("sid-220.jsonl")).unwrap();
}

#[test]
fn _4039_還沒講過話的夥伴切換模型_不關視窗_不重開_白話說沒換() {
    let (e, f) = env("idle");
    forget_conversation(&e);
    let r = run_with(&f, &e.dir, &run_req(), &|_| panic!("不該重開"), &quick());
    assert_eq!(r["ok"], false, "{r}");
    assert_eq!(r["stage"], "check");
    assert_eq!(r["reason"], NEVER_TALKED_MODEL);
    assert_eq!(r["closed"], false, "{r}");
    assert!(f.terminated.borrow().is_empty() && f.closed.borrow().is_empty(), "原視窗不能被關");
}

#[test]
fn _4039_對話紀錄是空檔也算還沒講過話() {
    let (e, f) = env("idle");
    let file = e.dir.parent().unwrap().join("projects").join("p").join("sid-220.jsonl");
    std::fs::write(&file, "").unwrap();
    let r = run_with(&f, &e.dir, &run_req(), &|_| panic!("不該重開"), &quick());
    assert_eq!(r["reason"], NEVER_TALKED_MODEL, "{r}");
    assert!(f.terminated.borrow().is_empty());
}

#[test]
fn _4039_外掛接手了就不關視窗不重開_連沒講過話也能切() {
    let (e, f) = env("idle");
    forget_conversation(&e);
    let r = run_with_plugin(&f, &e.dir, &run_req(), &|t| Some(json!({ "ok": true, "newPid": t.pid, "via": "plugin" })), &|_| panic!("不該重開"), &quick());
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["via"], "plugin");
    assert!(f.terminated.borrow().is_empty() && f.closed.borrow().is_empty());
}

#[test]
fn _4039_外掛不接手才往下走重開() {
    let (e, f) = env("idle");
    let r = run_with_plugin(&f, &e.dir, &run_req(), &|_| None, &|_| Err("wt 壞了".into()), &quick());
    assert_eq!(r["stage"], "launch", "{r}");
}

#[test]
fn _4039_對話進行中連外掛都不問() {
    let (e, f) = env("busy");
    let r = run_with_plugin(&f, &e.dir, &run_req(), &|_| panic!("忙的時候不能問外掛"), &|_| panic!("不該重開"), &quick());
    assert_eq!(r["reason"], "對話進行中，等它閒置再切換", "{r}");
}

#[test]
fn _4039_外掛沒接手_等的期間視窗變忙了_不關不重開() {
    let (e, f) = env("idle");
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with_plugin(&f, &e.dir, &run_req(), &|_| { write_session(&dir, 220, "sid-220", "擁有者", "busy", work.to_str().unwrap()); None }, &|_| panic!("不該重開"), &quick());
    assert_eq!(r["reason"], "對話進行中，等它閒置再切換", "{r}");
    assert_eq!(r["closed"], false);
    assert!(f.terminated.borrow().is_empty() && f.closed.borrow().is_empty());
}

#[test]
fn _4039_外掛沒接手_等的期間視窗換成別段對話_不關不重開() {
    let (e, f) = env("idle");
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with_plugin(&f, &e.dir, &run_req(), &|_| { write_session(&dir, 220, "sid-別段", "擁有者", "idle", work.to_str().unwrap()); None }, &|_| panic!("不該重開"), &quick());
    assert_eq!(r["ok"], false, "{r}");
    assert_eq!(r["stage"], "check");
    assert!(f.terminated.borrow().is_empty() && f.closed.borrow().is_empty());
}
