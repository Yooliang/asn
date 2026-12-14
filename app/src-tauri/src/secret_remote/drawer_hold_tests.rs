use super::confirm::{run_round, Seen};
use super::tests::{OnlyPending, Script};
use crate::askpass::server::Verdict;
use crate::login_phone::run::{hold_code, PROGRAM};
use serde_json::{json, Value};

#[tokio::test]
async fn 這台自己發起授權時_只有那一台的授權碼詢問不跳窗() {
    let one = |id: &str, node: &str, program: &str| json!({ "id": id, "node": node, "node_name": "新電腦", "program": program, "purpose": "x", "pub": "B".repeat(43), "seconds_left": 50, "link": Value::Null });
    let be = OnlyPending(json!({ "requests": [
        one("11111111-1111-1111-1111-111111111111", "HOLDPC", PROGRAM),
        one("33333333-3333-3333-3333-333333333333", "HOLDPC", "git.exe"),
        one("55555555-5555-5555-5555-555555555555", "OTHERPC", PROGRAM),
    ] }));
    let conf = Script::new(Verdict::Cancelled);
    let seen = Seen::default();
    let asked = || conf.seen_req.lock().unwrap().iter().map(|r| r.program.clone()).collect::<Vec<_>>();
    hold_code("HOLDPC", u64::MAX);
    run_round(&be, Some("T"), &conf, &seen).await.unwrap();
    assert_eq!(asked(), ["git.exe", PROGRAM], "別台的授權碼詢問照跳");
    hold_code("HOLDPC", 0);
    run_round(&be, Some("T"), &conf, &seen).await.unwrap();
    assert_eq!(asked(), ["git.exe", PROGRAM, PROGRAM], "放開之後照常跳，沒有被記成看過");
}
