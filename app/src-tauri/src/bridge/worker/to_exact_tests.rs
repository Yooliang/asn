use super::*;
use serde_json::json;

const N: &str = "abcdef0123456789";
const A: &str = "00000000-0000-0000-0000-00000000000a";
const OK: &str = r#"{"success":true,"message":"sent","msg_id":"0699d28a-11e0-469b-98d3-b66bc077b6b3"}"#;
const ADDR: &str = r"uds:\\.\pipe\LOCAL\cc-msg 甲";

fn send(tid: &str, to: &str) -> String {
    let msg = format!("[RELAY 來信] trust=member from=W/X to=T-甲 id={A} engine=claude reply=yes\n內文");
    json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":tid,"name":"SendMessage","input":{"to":to,"message":msg,"recipient":to,"summary":"x","type":"message","recipient_kind":"session"}}]}}).to_string()
}
fn done_ok(tid: &str) -> String {
    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":tid,"content":[{"type":"text","text":OK}]}]}}).to_string()
}
fn turn_end() -> String {
    json!({"type":"result","result":"","duration_ms":3,"total_cost_usd":0.5}).to_string()
}

#[test]
fn _2484_收件人是_uds_位址時原樣比對_差一個字就算送錯() {
    let mut p = Parser::new(N);
    p.register(A, ADDR);
    p.feed(&send("toolu_1", ADDR));
    assert_eq!(p.feed(&done_ok("toolu_1")).events, vec![WorkerEvent::Sent(A.into())], "原樣相同：送達");
    for (i, near) in [ADDR.replace(' ', "\u{3000}"), ADDR.replace("uds:", "UDS:")].into_iter().enumerate() {
        let mut q = Parser::new(N);
        q.register(A, ADDR);
        let tid = format!("toolu_n{i}");
        q.feed(&send(&tid, &near));
        q.feed(&done_ok(&tid));
        assert_eq!(q.feed(&turn_end()).events, vec![WorkerEvent::Misrouted { id: A.into(), expected: ADDR.into(), actual: near.clone() }], "只差一點也算送錯：{near:?}");
    }
}
