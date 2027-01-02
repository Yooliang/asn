use super::*;
use std::cell::RefCell;

thread_local! {
    static LAUNCHED_ARGS: RefCell<Vec<Vec<String>>> = const { RefCell::new(Vec::new()) };
}

pub(super) fn record(config: &LaunchConfig) {
    let args = config.profiles.get("pi").map(|p| p.args.clone()).unwrap_or_default();
    LAUNCHED_ARGS.with(|l| l.borrow_mut().push(args));
}

fn launched_args() -> Vec<Vec<String>> {
    LAUNCHED_ARGS.with(|l| l.borrow().clone())
}

const PI_SCRIPT: &str = "\"C:\\Program Files\\nodejs\\node.exe\" \"C:\\npm\\node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.js\"";

fn user_pi(tail: &str) -> (Rig, u32) {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    r.os().cmd.lock().unwrap().insert(pid, format!("{PI_SCRIPT} {tail}"));
    (r, pid)
}

fn adopt(r: &Rig, pid: u32) -> OpResult {
    r.run("handover", json!({ "name": format!("pi #{pid}"), "new_name": "Pi妹妹" }))
}

#[test]
fn _4975_原本的型號與供應商帶到新的_金鑰與外掛與第一句話不帶() {
    let (r, pid) = user_pi("--provider minimax --model glm-4.6:high -e /opt/ext/review.ts --thinking high --api-key sk-真的金鑰 --agent-dir /srv/other @notes.md \"先看這個\"");
    let res = adopt(&r, pid);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let args = launched_args().pop().unwrap();
    assert_eq!(args, ["--provider", "minimax", "--model", "glm-4.6:high"].map(String::from));
    let v = res.result.unwrap();
    assert_eq!(v["dropped_args"], json!(["-e", "--thinking", "--api-key", "--agent-dir"]));
    assert!(res.detail.contains("4 個參數沒帶過來"), "{}", res.detail);
    assert!(!res.detail.contains("sk-") && !v.to_string().contains("sk-"), "金鑰的值不進結果");
}

#[test]
fn _4975_沒有額外參數的_pi_照舊() {
    let (r, pid) = user_pi("");
    let res = adopt(&r, pid);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(launched_args().pop().unwrap().is_empty());
    assert!(!res.detail.contains("沒帶過來") && res.result.unwrap()["dropped_args"] == json!([]));
}

#[test]
fn _4975_沒開起來時給的手動接回指令帶同樣的型號_也看作業系統的寫法() {
    let (r, pid) = user_pi("--model glm-4.6 --api-key sk-真的金鑰");
    r.env.pi_launch_fail.store(true, Ordering::SeqCst);
    let res = adopt(&r, pid);
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的 pi 已關閉"), "{}", res.detail);
    let pos = |t: &str| res.detail.find(t).unwrap_or_else(|| panic!("{t}：{}", res.detail));
    assert!(pos("--model") < pos("glm-4.6") && pos("glm-4.6") < pos("--session") && pos("--session") < pos(&format!("{SID_A}.jsonl")), "{}", res.detail);
    assert!(!res.detail.contains("sk-"), "手動指令不含金鑰：{}", res.detail);
}
