use super::*;
use crate::bridge::engines::codex_state::OpenCodex;
use crate::bridge::partner_ops::codex_window::{CODEX_SWITCH, CODEX_WINDOW_GONE};
use std::cell::RefCell;

thread_local! {
    static OPEN: RefCell<Option<Option<(String, OpenCodex)>>> = const { RefCell::new(None) };
}

pub(super) fn on() -> bool {
    OPEN.with(|o| o.borrow().is_some()) || CODEX_SWITCH
}

pub(super) fn open(sid: &str) -> Option<OpenCodex> {
    OPEN.with(|o| o.borrow().clone().flatten()).filter(|(id, _)| id == sid).map(|(_, w)| w)
}

const LINE: &str = "codex -c check_for_update_on_startup=false -m gpt-old -s workspace-write resume 小丙";

fn opened(events: &str, reopened: &'static str) -> (Rig, String) {
    let r = rig(Opt::default());
    let rollout = r.tmp.path().join("rollout.jsonl");
    let turn = json!({ "type": "turn_context", "payload": { "model": "gpt-6-sol", "effort": "high" } });
    std::fs::write(&rollout, format!("{turn}\n{events}")).unwrap();
    OPEN.with(|o| *o.borrow_mut() = Some(Some((SID_A.into(), OpenCodex { cwd: r.tmp.path().to_string_lossy().into(), rollout }))));
    let os = r.os();
    os.table.lock().unwrap().push(Proc { pid: 4100, ppid: 0, name: "codex".into() });
    os.cmd.lock().unwrap().insert(4100, LINE.into());
    os.alive.lock().unwrap().insert(4100);
    let id = rig_engine(&r, "codex", "小丙", Some(SID_A), None).to_string();
    let os = r.env.os.clone();
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        os.table.lock().unwrap().push(Proc { pid: 4200, ppid: 0, name: "codex".into() });
        os.alive.lock().unwrap().insert(4200);
        os.cmd.lock().unwrap().insert(4200, reopened.into());
    }));
    (r, id)
}

fn event(kind: &str) -> String {
    json!({ "type": "event_msg", "payload": { "type": kind } }).to_string() + "\n"
}

fn ask(r: &Rig, id: &str, op: &str, extra: Value) -> OpResult {
    let mut v = json!({ "name": "小丙", "partner_id": id });
    for (k, x) in extra.as_object().cloned().unwrap_or_default() {
        v[k] = x;
    }
    r.ops.execute(&mk_op(op, v))
}

#[test]
fn issue_6996_真機查過之前_codex_整條是關著的() {
    assert!(!CODEX_SWITCH, "真機確認切得成再開，並改掉這一條");
    let r = rig(Opt::default());
    let id = rig_engine(&r, "codex", "小丙", Some(SID_A), None).to_string();
    for op in ["info", "model"] {
        assert_eq!(ask(&r, &id, op, json!({ "model": "gpt-6-luna" })).detail, UNSUPPORTED);
    }
}

#[test]
fn issue_6996_讀得到目前的型號與思考強度_也知道是不是正在做事() {
    for (events, status) in [(event("task_started") + &event("task_complete"), "idle"), (event("task_started"), "busy"), (event("turn_aborted") + &event("task_started") + &event("token_count"), "busy"), (String::new(), "busy")] {
        let (r, id) = opened(&events, "");
        let v = ask(&r, &id, "info", json!({})).result.unwrap();
        assert_eq!(v, json!({ "engine": "codex", "status": status, "model": "gpt-6-sol", "effort": "high" }), "{events}");
        assert!(r.terminated().is_empty());
    }
}

#[test]
fn issue_6996_只換思考強度_型號照對話裡在用的帶_只重開一次() {
    let (r, id) = opened(&event("task_complete"), "codex -m gpt-6-sol -c model_reasoning_effort=max resume 小丙");
    let res = ask(&r, &id, "model", json!({ "effort": "max" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap(), json!({ "engine": "codex", "pid": 4200, "model": "gpt-6-sol", "effort": "max" }));
    let opened = r.launched();
    assert_eq!(opened.len(), 1);
    assert_eq!(opened[0].2, ["codex", "-c", "check_for_update_on_startup=false", "-s", "workspace-write", "-m", "gpt-6-sol", "-c", "model_reasoning_effort=max", "resume", "小丙"].map(String::from));
    assert_eq!(r.terminated(), vec![4100]);
}

#[test]
fn issue_6996_正在做事_沒開著_開不了新視窗_都不動原本的() {
    let (r, id) = opened(&event("task_started"), "");
    assert!(ask(&r, &id, "model", json!({ "model": "gpt-6-luna" })).detail.contains("對話進行中"));
    let (r2, id2) = opened(&event("task_complete"), "");
    *r2.env.blocked.lock().unwrap() = Some("這台沒有桌面".into());
    assert!(ask(&r2, &id2, "model", json!({ "model": "gpt-6-luna" })).detail.contains("原本的視窗沒有關閉"));
    assert_eq!(ask(&r2, &id2, "close", json!({})).detail, UNSUPPORTED);
    OPEN.with(|o| *o.borrow_mut() = Some(None));
    assert_eq!(ask(&r2, &id2, "model", json!({ "model": "gpt-6-luna" })).detail, CODEX_WINDOW_GONE);
    for x in [&r, &r2] {
        assert!(x.terminated().is_empty() && x.launched().is_empty());
    }
}
