use super::ledger_hand::*;
use super::ledger_kit_tests::*;
use serde_json::{json, Value};

fn take(d: &Desk, seq: i64, by: &str, now: i64) -> Value {
    ledger_take(&d.ledger, &book(), A, seq, by, now)
}

fn waiting(d: &Desk, by: &str, now: i64) -> Vec<i64> {
    seqs(&ok(ledger_waiting(&d.ledger, &book(), A, by, now))["letters"])
}

#[test]
fn _5162_單封領取_別人領走的不列_自己領的還列_做完就不列() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    assert_eq!(waiting(&d, "one", T0), [1, 2, 3]);
    ok(take(&d, 2, "one", T0));
    assert_eq!((waiting(&d, "one", T0), waiting(&d, "two", T0)), (vec![1, 2, 3], vec![1, 3]));
    assert_eq!(take(&d, 2, "two", T0 + MINUTE)["error"], "taken");
    d.done(A, "one", &[2], T0 + MINUTE);
    assert_eq!(waiting(&d, "one", T0 + MINUTE), [1, 3]);
    assert_eq!(take(&d, 2, "one", T0 + MINUTE)["error"], "no_message");
}

#[test]
fn _5162_已讀只推到還沒領的那一則前面() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 4);
    let read = |d: &Desk| d.state()["seats"][A]["read_seq"].clone();
    ok(take(&d, 2, "one", T0));
    assert_eq!(read(&d), 0);
    ok(take(&d, 1, "one", T0));
    assert_eq!(read(&d), 2);
    ok(take(&d, 3, "one", T0));
    ok(take(&d, 4, "one", T0));
    assert_eq!(read(&d), 4);
}

#[test]
fn _5162_領取還很新就不再寫一筆_快到期才續_到期了別人能領() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    let lines = |d: &Desk| d.text("ledger.jsonl").lines().count();
    ok(take(&d, 1, "one", T0));
    ok(take(&d, 1, "one", T0 + 4 * MINUTE));
    assert_eq!(lines(&d), 1);
    ok(take(&d, 1, "one", T0 + 6 * MINUTE));
    assert_eq!(lines(&d), 2);
    assert_eq!(take(&d, 1, "two", T0 + 15 * MINUTE)["error"], "taken");
    ok(take(&d, 1, "two", T0 + 17 * MINUTE));
}

#[test]
fn _5162_一直拿著的那封_睡過頭再續不算次數_被別人領走就續不到_沒領過的照一般領取() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    let keep = |seq: i64, now: i64| ledger_keep(&d.ledger, &book(), A, seq, "one", now);
    ok(keep(1, T0));
    for i in 1..=6 {
        ok(keep(1, T0 + i * 60 * MINUTE));
    }
    assert_eq!(take(&d, 1, "two", T0 + 361 * MINUTE)["error"], "taken");
    let mine = |now: i64| ok(ledger_waiting(&d.ledger, &book(), A, "one", now))["mine"].clone();
    assert_eq!(mine(T0 + 500 * MINUTE), json!([1]), "過期了還沒被別人領走，還是自己的");
    ok(take(&d, 1, "two", T0 + 500 * MINUTE));
    assert_eq!(keep(1, T0 + 501 * MINUTE)["error"], "taken");
    ok(take(&d, 2, "one", T0));
    for i in 1..=3 {
        ok(take(&d, 2, "one", T0 + i * 60 * MINUTE));
    }
    assert_eq!(take(&d, 2, "one", T0 + 300 * MINUTE)["error"], "taken", "重開後再領的照算次數");
}

#[test]
fn _8809_時間往回調_手上那封重新押著_還不能押的先留著_別人都領不走() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    let fast = T0 + 8 * 60 * MINUTE;
    let keep = |seq: i64, now: i64| ok(ledger_keep(&d.ledger, &book(), A, seq, "one", now));
    ok(take(&d, 1, "one", fast));
    assert_eq!(keep(1, T0)["later"], Value::Null);
    assert_eq!(take(&d, 1, "two", T0 + MINUTE)["error"], "taken");

    ok(take(&d, 1, "one", fast));
    ok(take(&d, 1, "one", T0 + 5 * MINUTE));
    assert_eq!(take(&d, 1, "two", T0 + 6 * MINUTE)["error"], "taken");

    ok(take(&d, 2, "one", fast));
    ok(d.mark(A, json!({"step": "failed", "by": "one", "seqs": [2]}), fast));
    ok(take(&d, 2, "one", fast + 20 * MINUTE));
    let back = fast + 2 * 1_000;
    assert_eq!(keep(2, back)["later"], true);
    assert_eq!(take(&d, 2, "two", back)["error"], "taken");
    assert_eq!(keep(2, fast + 10 * MINUTE)["later"], Value::Null);
    assert_eq!(take(&d, 2, "two", fast + 11 * MINUTE)["error"], "taken");

    for i in 0..4 {
        ok(take(&d, 3, "one", fast + i * 60 * MINUTE));
    }
    assert_eq!(keep(3, T0)["later"], true);
    assert_eq!(take(&d, 3, "two", T0)["error"], "taken");
}

#[test]
fn _5162_不是成員_本人_空的領取編號都領不走() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    assert_eq!(ledger_take(&d.ledger, &book(), B, 1, "one", T0)["error"], "not_member");
    assert_eq!(ledger_waiting(&d.ledger, &book(), "u:1", "one", T0)["error"], "not_supported");
    assert_eq!(take(&d, 1, "", T0)["error"], "bad_request");
    assert_eq!(take(&d, 9, "one", T0)["error"], "no_message");
}
