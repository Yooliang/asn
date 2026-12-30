use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_kit_tests::*;
use serde_json::{json, Value};

#[test]
fn 領取_給全文_推已讀_記誰領的_處理完水位才動() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    let got = ok(d.claim(A, "w1", T0));
    assert_eq!(got["fresh"][0]["msg"]["body"], "第1則：請幫我看這張圖");
    assert_eq!((&got["until"], &got["more"]), (&json!(T0 + 10 * MINUTE), &json!(false)));
    let seat = d.state()["seats"][A].clone();
    assert_eq!((&seat["read_seq"], &seat["cursor"]["acked_seq"]), (&json!(2), &json!(0)));
    assert!(!d.text("ledger.jsonl").contains("請幫我看"), "帳本不記內文");
    let marked = ok(d.mark(A, json!({"step": "done", "by": "w1", "seqs": [1, 2], "reply_seq": 9}), T0));
    assert_eq!((&marked["acked_seq"], &marked["marked"]), (&json!(2), &json!([[1, "done"], [1, "replied"], [2, "done"], [2, "replied"]])));
    let again = ok(d.mark(A, json!({"step": "done", "by": "w1", "seqs": [1]}), T0));
    assert_eq!((&again["marked"], &again["refused"]), (&json!([]), &json!([[1, "settled"]])));
}

#[test]
fn 領取_同一個編號再領是延長並給回同一批_別人領不到_逾時換人() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 25);
    let first = ok(d.claim(A, "w1", T0));
    assert_eq!((seqs(&first["claimed"]).len(), &first["more"]), (20, &json!(true)));
    let renewed = ok(d.claim(A, "w1", T0 + 9 * MINUTE));
    assert_eq!((&renewed["renewed"], seqs(&renewed["again"])), (&json!(true), seqs(&first["claimed"])));
    assert_eq!(renewed["again"][0]["msg"], first["fresh"][0]["msg"], "交出去的途中當掉，再領一次拿得到內文");
    assert_eq!(seqs(&ok(d.claim(A, "w2", T0 + 15 * MINUTE))["claimed"]), vec![21, 22, 23, 24, 25]);
    let late = ok(d.claim(A, "w3", T0 + 20 * MINUTE));
    assert_eq!(seqs(&late["again"]), (1..=20).collect::<Vec<_>>());
}

#[test]
fn 時鐘倒退_領走的與等重試的都不會卡住() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    ok(d.claim(A, "w1", T0));
    ok(d.mark(A, json!({"step": "failed", "by": "w1", "seqs": [2], "why": "引擎沒起來"}), T0));
    assert_eq!(ok(d.claim(A, "w2", T0))["claimed"], json!([]));
    assert_eq!(seqs(&ok(d.claim(A, "w2", T0 - 60 * MINUTE))["claimed"]), vec![1, 2]);
}

#[test]
fn 失敗到第四次就是終局_講出來一次_水位越過它() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    for i in 1..=4 {
        ok(d.claim(A, "w1", T0));
        let got = ok(d.mark(A, json!({"step": "failed", "by": "w1", "seqs": [1], "soon": true, "why": "x".repeat(500)}), T0));
        assert_eq!(got["gave_up"], if i == 4 { json!([1]) } else { json!([]) });
    }
    assert_eq!(d.cursor(A)["acked_seq"], 1);
    assert!(d.text("ledger.jsonl").len() < 2000, "原因只留開頭");
}

#[test]
fn 標記_沒有的訊息與加入以前的不收() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0), (B, 1)]);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view(1, true), view(2, true)], B: [view(2, true)]}), 0, 3)));
    let got = ok(d.mark(B, json!({"step": "done", "by": "w1", "seqs": [0, 1, 2, 3, 99]}), T0));
    assert_eq!((&got["marked"], &got["refused"]), (&json!([[2, "done"]]), &json!([[0, "no_message"], [1, "no_message"], [3, "no_message"], [99, "no_message"]])));
    for bad in [json!({"step": "claimed", "by": "x", "seqs": [2]}), json!({"step": "done", "seqs": []}), json!({"step": "done", "seqs": ["2"]}), json!({})] {
        assert_eq!(d.mark(A, bad, T0), json!({"error": "bad_request"}));
    }
}

#[test]
fn 成員邊界_不是成員與退出的都拿不到_連舊的也不給_再加入照新的起點() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0), (B, 0)]);
    let both = |from: i64, to: i64| json!({A: (from..=to).map(|s| view(s, true)).collect::<Vec<_>>(), B: (from..=to).map(|s| view(s, true)).collect::<Vec<_>>()});
    ok(ledger_accept(&w, &book(), &batch(both(1, 3), 0, 3)));
    ok(d.claim(B, "w1", T0));
    let all = json!({"from": 1, "to": 99});
    assert_eq!(seqs(&ok(ledger_read(&d.ledger, &book(), B, &all))["messages"]), vec![1, 2, 3]);
    d.seated(&w, &[(A, 0)]);
    let no = json!({"error": "not_member"});
    for who in [B, "p:never", ""] {
        assert_eq!(ledger_read(&d.ledger, &book(), who, &all), no);
        assert_eq!(d.claim(who, "w1", T0), no);
        assert_eq!(d.mark(who, json!({"step": "done", "by": "w1", "seqs": [1]}), T0), no);
        assert_eq!(ledger_mark_read(&d.ledger, &book(), who, 3), no);
        assert_eq!(ledger_list(&d.ledger, who), json!({"ok": true, "rooms": []}));
    }
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view(4, true), view(5, true)]}), 3, 5)));
    d.seated(&w, &[(A, 0), (B, 4)]);
    ok(ledger_accept(&w, &book(), &fill_for(B, vec![view(5, true)], 4, 5)));
    assert_eq!(seqs(&ok(ledger_read(&d.ledger, &book(), B, &all))["messages"]), vec![5], "再加入照後台新給的起點");
    assert_eq!(d.state()["seats"][B]["read_seq"], 3, "書籤不往回撥");
    let mine = ok(ledger_read(&d.ledger, &book(), A, &all));
    assert!(mine["messages"].as_array().unwrap().iter().all(|m| m.get("per").is_none()), "看不到別人的格子");
}

#[test]
fn 讀_不動任何書籤() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    let before = (d.text("state.json"), d.text("ledger.jsonl"));
    ok(ledger_read(&d.ledger, &book(), A, &json!({"from": 1, "to": 3})));
    ok(ledger_list(&d.ledger, A));
    assert_eq!((d.text("state.json"), d.text("ledger.jsonl")), before);
}

#[test]
fn 已讀_真人只由畫面推_倒退的丟掉_夥伴不從這裡推() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0), ("u:me", 0)]);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view(1, true), view(2, true), view(3, true)], "u:me": [view(1, false), view(2, false), view(3, false)]}), 0, 3)));
    let read = |n| ledger_mark_read(&d.ledger, &book(), "u:me", n);
    assert_eq!(read(2)["read_seq"], 2);
    let (back, log) = super::elog::capture(|| read(1));
    assert_eq!((&back["read_seq"], log.len()), (&json!(2), 1), "倒退的丟掉並記一行");
    assert_eq!(read(99)["read_seq"], 3, "不超過寫進來的");
    assert_eq!(ledger_mark_read(&d.ledger, &book(), A, 3), json!({"error": "not_supported"}));
    assert_eq!(d.claim("u:me", "w1", T0), json!({"error": "not_supported"}));
}

#[test]
fn 清單_幾則新的_幾則待處理_最新一則不挑系統說明_一個壞掉不影響別的() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let mut long = view(2, false);
    long["body"] = json!("一二三四五六七八九十".repeat(5));
    long["attachments"] = json!([{"id": "f1", "name": "圖.png"}]);
    let mut system = view(3, false);
    system["from_kind"] = json!("system");
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view(1, true), long, system]}), 0, 3)));
    ok(ledger_sync(&w, &json!({"room": "r0"}), &members(&[(A, 0)]), T0));
    std::fs::write(d.ledger.file("r0", "state.json"), "壞").unwrap();
    let rooms = ok(ledger_list(&d.ledger, A))["rooms"].clone();
    assert_eq!(rooms[0], json!({"room": "r0", "error": "broken_state"}));
    let r1: &Value = &rooms[1];
    assert_eq!((&r1["fresh"], &r1["todo"], &r1["latest"]["seq"], &r1["latest"]["files"]), (&json!(3), &json!(1), &json!(2), &json!(1)));
    assert_eq!(r1["latest"]["preview"], "一二三四五六七八九十".repeat(3));
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1], T0);
    let r1 = ok(ledger_list(&d.ledger, A))["rooms"][1].clone();
    assert_eq!((&r1["fresh"], &r1["todo"]), (&json!(0), &json!(0)));
}

#[test]
fn _5162_問回過了沒_照位置讀_讀不到的對話列出來_不當成回過() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    ok(d.mark(A, json!({"step": "replied", "by": "reply", "seqs": [1]}), T0));
    let asks = json!([
        {"id": "x1", "room": "r1", "member": A, "seq": 1},
        {"id": "x2", "room": "r1", "member": A, "seq": 2},
        {"id": "x3", "room": "r9", "member": A, "seq": 1},
    ]);
    let got = ok(ledger_replied(&d.ledger, &asks));
    assert_eq!(got["replied"], json!(["x1"]));
    assert_eq!((got["unread"].as_array().unwrap().len(), &got["unread"][0]["room"]), (1, &json!("r9")));
}
