use super::*;
use crate::bridge::forward_gate::{head_hash, letter_head};
use serde_json::json;

const N: &str = "abcdef0123456789";
const ID: &str = "11111111-2222-3333-4444-555555555555";

fn sent(p: &mut Parser, tid: &str, msg: &str) -> Vec<WorkerEvent> {
    p.feed(&json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":tid,"name":"SendMessage","input":{"to":"T-甲","message":msg}}]}}).to_string());
    p.feed(&json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":tid,"content":[{"type":"text","text":r#"{"success":true,"message":"sent","msg_id":"0699d28a-11e0-469b-98d3-b66bc077b6b3"}"#}]}]}}).to_string()).events
}

#[test]
fn _9005_新格式的信_轉交員照原樣送出才算送到_標頭被動過不算() {
    let text = crate::bridge::mail::frame::sample("本人的信");
    let mut p = Parser::new(N);
    p.register_head(ID, "T-甲", head_hash(&letter_head(&text)));
    assert!(sent(&mut p, "toolu_1", &text.replace("信任等級：owner", "信任等級：member")).is_empty());
    assert_eq!(sent(&mut p, "toolu_2", &text), vec![WorkerEvent::Sent(ID.into())]);
}

#[test]
fn _9005_給轉交員和自動回信的說明_兩種開頭都講() {
    for prompt in [system_prompt("H-收發室", N), respond_prompt("H-收發室", N, "甲", "H")] {
        assert!(prompt.contains("[RELAY 來信]") && prompt.contains("[ASN_HEAD]"));
    }
}
