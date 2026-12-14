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
