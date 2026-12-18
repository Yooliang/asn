use crate::presence_wire::*;
use serde_json::{json, Value};

const TENANT: &str = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const TOKEN: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJl";
const NODE: &str = "node-4f2a";

fn parse(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn meta(phx_ref: &str, state: &str) -> Value {
    json!({"phx_ref": phx_ref, "state": state, "partner": "p-1"})
}

fn entry(metas: Vec<Value>) -> Value {
    json!({ "metas": metas })
}

#[test]
fn _5111_加入訊息一字不差_私有頻道帶憑證與節點代號() {
    let topic = topic_of(TENANT);
    let want = format!(
        r#"{{"topic":"realtime:asn-pres-{TENANT}","event":"phx_join","payload":{{"config":{{"broadcast":{{"self":false,"ack":false}},"presence":{{"key":"{NODE}"}},"postgres_changes":[],"private":true}},"access_token":"{TOKEN}"}},"ref":"1","join_ref":"1"}}"#
    );
    assert_eq!(join_msg(&topic, NODE, TOKEN, 1), want);
}

#[test]
fn _5111_加入訊息的私有旗標與憑證與節點代號各自驗() {
    let j = parse(&join_msg(&topic_of(TENANT), NODE, TOKEN, 1));
    assert_eq!(j["payload"]["config"]["private"], true);
    assert_eq!(j["payload"]["config"]["presence"]["key"], NODE);
    assert_eq!(j["payload"]["access_token"], TOKEN);
    assert_eq!(j["topic"], format!("realtime:asn-pres-{TENANT}"));
}

#[test]
fn _5111_門鈴的加入訊息沒有憑證也不是私有() {
    let j = parse(&crate::bell::join_msg("relay-bell-abc", 1));
    assert_eq!(j["payload"]["config"]["private"], false);
    assert!(j["payload"].get("access_token").is_none());
}

#[test]
fn _5111_憑證更新訊息格式() {
    let m = parse(&token_msg(&topic_of(TENANT), "new-token", 7));
    assert_eq!(m["event"], "access_token");
    assert_eq!(m["topic"], format!("realtime:asn-pres-{TENANT}"));
    assert_eq!(m["payload"], json!({"access_token": "new-token"}));
    assert_eq!(m["ref"], "7");
}

#[test]
fn _5111_送出狀態與撤下狀態的格式() {
    let t = track_msg(&topic_of(TENANT), &json!({"partner": "p-1", "state": "busy"}), 3);
    let m = parse(&t);
    assert_eq!(m["event"], "presence");
    assert_eq!(m["payload"], json!({"type": "presence", "event": "track", "payload": {"partner": "p-1", "state": "busy"}}));
    let u = parse(&untrack_msg(&topic_of(TENANT), 4));
    assert_eq!(u["payload"], json!({"type": "presence", "event": "untrack"}));
}

#[test]
fn _5111_整份狀態解析成節點對狀態() {
    let mut book = Book::default();
    book.apply_state(&json!({"node-a": entry(vec![meta("F1", "busy")]), "node-b": entry(vec![meta("F2", "idle")])}));
    let roster = book.roster();
    assert_eq!(roster.len(), 2);
    assert_eq!(roster["node-a"], json!({"state": "busy", "partner": "p-1"}));
    assert_eq!(roster["node-b"], json!({"state": "idle", "partner": "p-1"}));
}

#[test]
fn _5111_另一台加入與離開只動那一台() {
    let mut book = Book::default();
    book.apply_state(&json!({"node-a": entry(vec![meta("F1", "busy")])}));
    book.apply_diff(&json!({"joins": {"node-b": entry(vec![meta("F2", "waiting")])}, "leaves": {}}));
    assert_eq!(book.roster().len(), 2);
    assert_eq!(book.roster()["node-b"]["state"], "waiting");
    book.apply_diff(&json!({"joins": {}, "leaves": {"node-b": entry(vec![meta("F2", "waiting")])}}));
    let roster = book.roster();
    assert_eq!(roster.len(), 1);
    assert!(roster.contains_key("node-a"));
}

#[test]
fn _5111_同一台換狀態是先離開舊的再加入新的() {
    let mut book = Book::default();
    book.apply_state(&json!({"node-a": entry(vec![meta("F1", "busy")])}));
    book.apply_diff(&json!({"joins": {"node-a": entry(vec![meta("F3", "idle")])}, "leaves": {"node-a": entry(vec![meta("F1", "busy")])}}));
    assert_eq!(book.roster()["node-a"]["state"], "idle");
}

#[test]
fn _5111_同一個代號兩條連線時_一條離開另一條還在() {
    let mut book = Book::default();
    book.apply_state(&json!({"node-a": entry(vec![meta("F1", "busy"), meta("F2", "idle")])}));
    assert_eq!(book.roster()["node-a"]["state"], "idle");
    book.apply_diff(&json!({"joins": {}, "leaves": {"node-a": entry(vec![meta("F2", "idle")])}}));
    assert_eq!(book.roster()["node-a"]["state"], "busy");
}

#[test]
fn _5111_再來一份整份狀態會取代舊的_斷線清空後沒有任何人() {
    let mut book = Book::default();
    book.apply_state(&json!({"node-a": entry(vec![meta("F1", "busy")])}));
    book.apply_state(&json!({"node-z": entry(vec![meta("F9", "idle")])}));
    assert_eq!(book.roster().keys().collect::<Vec<_>>(), vec!["node-z"]);
    book.clear();
    assert!(book.roster().is_empty());
}

#[test]
fn _5111_狀態裡的參考欄位不混進內容() {
    let mut book = Book::default();
    book.apply_state(&json!({"node-a": entry(vec![json!({"phx_ref": "F1", "phx_ref_prev": "F0", "state": "busy"})])}));
    assert_eq!(book.roster()["node-a"], json!({"state": "busy"}));
}

#[test]
fn _5111_伺服器訊息分類() {
    let t = topic_of(TENANT);
    let full = format!("realtime:{t}");
    let line = |v: Value| v.to_string();
    assert_eq!(parse_incoming(&line(json!({"topic": full, "event": "phx_reply", "ref": "1", "payload": {"status": "ok", "response": {}}})), &t, 1), Incoming::JoinReply { ok: true, reason: String::new() });
    let denied = json!({"topic": full, "event": "phx_reply", "ref": "1", "payload": {"status": "error", "response": {"reason": "Unauthorized: You do not have permissions to read from this Channel topic"}}});
    assert_eq!(parse_incoming(&line(denied), &t, 1), Incoming::JoinReply { ok: false, reason: "Unauthorized: You do not have permissions to read from this Channel topic".into() });
    assert_eq!(parse_incoming(&line(json!({"topic": full, "event": "phx_reply", "ref": "5", "payload": {"status": "ok"}})), &t, 1), Incoming::Other, "不是加入的回覆");
    assert_eq!(parse_incoming(&line(json!({"topic": "phoenix", "event": "phx_reply", "ref": "1", "payload": {"status": "ok"}})), &t, 1), Incoming::Other);
    assert_eq!(parse_incoming(&line(json!({"topic": full, "event": "presence_state", "payload": {"a": {}}})), &t, 1), Incoming::State(json!({"a": {}})));
    assert_eq!(parse_incoming(&line(json!({"topic": full, "event": "presence_diff", "payload": {"joins": {}, "leaves": {}}})), &t, 1), Incoming::Diff(json!({"joins": {}, "leaves": {}})));
    assert_eq!(parse_incoming(&line(json!({"topic": full, "event": "phx_close", "payload": {}})), &t, 1), Incoming::Down);
    assert_eq!(parse_incoming(&line(json!({"topic": full, "event": "phx_error", "payload": {}})), &t, 1), Incoming::Down);
    assert_eq!(parse_incoming(&line(json!({"topic": "realtime:別的", "event": "phx_close", "payload": {}})), &t, 1), Incoming::Other);
    assert_eq!(parse_incoming("不是 json", &t, 1), Incoming::Other);
}
