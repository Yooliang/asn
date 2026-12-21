use super::*;
use crate::bridge::roster::{apply_mod_status, Window};
use serde_json::json;

const NOW: u64 = 1_700_000_000_000;

fn put_state(dir: &std::path::Path, sid: &str, state: &str) {
    let doc = json!({"sessionId": sid, "state": state, "detail": "", "at": NOW - 1_000});
    std::fs::write(dir.join(format!("{sid}.json")), doc.to_string()).unwrap();
}

fn window(sid: &str, session_status: Option<&str>, id: Option<&str>) -> Window {
    let mut w = Window::claude("T-測試", session_status.map(String::from), "", 1, 0, Some(sid.into()));
    w.partner_id = id.map(|i| i.parse().unwrap());
    w
}

const IDS: [&str; 7] = [
    "p_00000000000000000001",
    "p_00000000000000000002",
    "p_00000000000000000003",
    "p_00000000000000000004",
    "p_00000000000000000005",
    "p_00000000000000000006",
    "p_00000000000000000007",
];

#[test]
fn _5111_真的名單走到送出的內容_等回答背景工作排程都對得上() {
    let dir = tempfile::tempdir().unwrap();
    put_state(dir.path(), "s-busy", "busy");
    put_state(dir.path(), "s-wait", "waiting_user");
    put_state(dir.path(), "s-bg", "background");
    put_state(dir.path(), "s-sched", "scheduled");
    put_state(dir.path(), "s-idle", "idle");
    let mut ws = vec![
        window("s-busy", Some("idle"), Some(IDS[0])),
        window("s-wait", Some("busy"), Some(IDS[1])),
        window("s-bg", Some("idle"), Some(IDS[2])),
        window("s-sched", Some("idle"), Some(IDS[3])),
        window("s-idle", Some("busy"), Some(IDS[4])),
        window("s-nofile", Some("idle"), Some(IDS[5])),
        window("s-unbound", Some("busy"), None),
    ];
    apply_mod_status(&mut ws, dir.path(), NOW);
    let states = presence_states(&ws, &[]);
    let got: Vec<(&str, &str)> = states.iter().map(|(k, v)| (k.as_str(), *v)).collect();
    assert_eq!(
        got,
        vec![(IDS[0], "b"), (IDS[1], "w"), (IDS[2], "b"), (IDS[3], "b"), (IDS[4], "i"), (IDS[5], "i")],
        "背景工作與排程算忙、等你回答是 w、沒有夥伴編號的不送"
    );
}

#[test]
fn _5111_不認得的狀態不送_不能被當成閒() {
    let mut ws = vec![window("s1", None, Some(IDS[0])), window("s2", Some("offline"), Some(IDS[1])), window("s3", Some("WORKING"), Some(IDS[2]))];
    ws[0].status = None;
    let states = presence_states(&ws, &[]);
    assert_eq!(states.len(), 1);
    assert_eq!(states[IDS[2]], "b", "大小寫不分，working 算忙");
}

#[test]
fn _5111_後台還不認得的編號不送() {
    let ws = vec![window("s1", Some("busy"), Some(IDS[0])), window("s2", Some("idle"), Some(IDS[1]))];
    let states = presence_states(&ws, &[IDS[0].to_string()]);
    assert_eq!(states.keys().map(String::as_str).collect::<Vec<_>>(), vec![IDS[1]]);
}
