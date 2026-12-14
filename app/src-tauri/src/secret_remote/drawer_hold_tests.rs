use super::confirm::{run_round, Seen};
use super::tests::{OnlyPending, Script};
use crate::askpass::server::Verdict;
use crate::login_phone::run::{hold_code, PROGRAM};
use serde_json::{json, Value};

#[tokio::test]
async fn 這台自己發起授權時_授權碼詢問不跳窗_留給抽屜收() {
    let one = |id: &str, program: &str| json!({ "id": id, "node": "NEWPC", "node_name": "新電腦", "program": program, "purpose": "x", "pub": "B".repeat(43), "seconds_left": 50, "link": Value::Null });
    let be = OnlyPending(json!({ "requests": [one("11111111-1111-1111-1111-111111111111", PROGRAM), one("33333333-3333-3333-3333-333333333333", "git.exe")] }));
    let conf = Script::new(Verdict::Cancelled);
    let seen = Seen::default();
    let asked = || conf.seen_req.lock().unwrap().iter().map(|r| r.program.clone()).collect::<Vec<_>>();
    hold_code(u64::MAX);
    run_round(&be, Some("T"), &conf, &seen).await.unwrap();
    assert_eq!(asked(), ["git.exe"]);
    hold_code(0);
    run_round(&be, Some("T"), &conf, &seen).await.unwrap();
    assert_eq!(asked(), ["git.exe", PROGRAM], "放開之後照常跳，沒有被記成看過");
}
