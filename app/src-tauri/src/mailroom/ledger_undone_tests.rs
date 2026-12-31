use super::ledger_cloud::*;
use super::ledger_kit_tests::*;
use super::ledger_undone::*;
use super::ledger_upkeep::*;
use serde_json::{json, Value};

#[test]
fn 提醒與掃描的時間照共用測試資料() {
    let shared: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/inbox-ledger.json")).unwrap();
    assert_eq!(super::ledger_pace::ledger_pace(), shared["pace"]);
}

fn from_ai(seq: i64, ms: i64) -> Value {
    let mut v = view_at(seq, true, ms);
    v["from"] = json!("W~W-政策");
    v["trust"] = json!("member");
    v
}

fn with_four(d: &Desk) -> super::ledger_files::Writer {
    let w = d.writer();
    d.seated(&w, &[(A, 0), ("u:me", 0)]);
    let mine: Vec<Value> = (1..=4).map(|s| json!({"seq": s, "for_me": true, "at": at_text(T0), "from": "W~W-政策", "body": "x"})).collect();
    let list = vec![from_ai(1, T0 - 8 * DAY), from_ai(2, T0 - 6 * DAY), from_ai(3, T0), view(4, true)];
    let whole: Vec<Value> = list.iter().zip(mine).map(|(v, _)| v.clone()).collect();
    ok(ledger_accept(&w, &book(), &batch(json!({ A: list, "u:me": whole }), 0, 4)));
    w
}

fn owed(w: &super::ledger_files::Writer, now: i64) -> Value {
    ok(ledger_undone(w, now))["rooms"]["r1"].clone()
}

#[test]
fn 積了超過七天的才講_講過就不再講_後來又滿七天的另外講() {
    let d = desk();
    let w = with_four(&d);
    let first = owed(&w, T0);
    assert_eq!(first, json!({A: {"gave_up": [], "heard": [], "behind": [1]}}), "真人那一格不算");
    assert_eq!(owed(&w, T0), first, "還沒講成功的下次還在");
    ok(ledger_undone_told(&w, &json!({"r1": first})));
    assert_eq!(owed(&w, T0), Value::Null);
    assert_eq!(owed(&w, T0 + 2 * DAY)[A]["behind"], json!([2]));
    drop(w);
    let w = d.writer();
    assert_eq!(owed(&w, T0), Value::Null, "重開也記得");
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1, 2, 3, 4], T0);
    assert_eq!(owed(&w, T0 + 30 * DAY), Value::Null, "做完的不算");
}

#[test]
fn 終局失敗講一次_寄件的就是擁有者時不另外講_整理帳本之後不再記著() {
    let d = desk();
    let w = with_four(&d);
    ok(d.claim(A, "w1", T0));
    for seq in [2, 4] {
        ok(d.mark(A, json!({"step": "failed", "by": "w1", "seqs": [seq], "final": true}), T0));
    }
    d.done(A, "w1", &[1, 3], T0);
    let first = owed(&w, T0);
    assert_eq!(first, json!({A: {"gave_up": [2], "heard": [4], "behind": []}}));
    ok(ledger_undone_told(&w, &json!({"r1": {A: {"heard": [4]}}})));
    assert_eq!(owed(&w, T0)[A]["gave_up"], json!([2]), "沒講成功的下次再講");
    ok(ledger_undone_told(&w, &json!({"r1": first})));
    assert_eq!(owed(&w, T0), Value::Null);
    let told = || serde_json::from_str::<Value>(&std::fs::read_to_string(d.ledger.root.join("undone.json")).unwrap()).unwrap()["rooms"]["r1"][A].clone();
    assert_eq!(told()["gave_up"], json!([2, 4]));
    ok(ledger_trim(&w, &book(), T0 + 40 * DAY));
    ok(ledger_undone_told(&w, &json!({"r1": {A: {}}})));
    assert_eq!(told()["gave_up"], json!([]));
}

#[test]
fn 講過什麼的檔壞掉_重新講起_整台清除時一起清掉() {
    let d = desk();
    let w = with_four(&d);
    ok(ledger_undone_told(&w, &json!({"r1": owed(&w, T0)})));
    std::fs::write(d.ledger.root.join("undone.json"), "寫到一半").unwrap();
    assert_eq!(owed(&w, T0)[A]["behind"], json!([1]));
    ok(ledger_undone_told(&w, &json!({"r1": owed(&w, T0)})));
    ok(ledger_wipe(&w));
    assert!(!d.ledger.root.join("undone.json").exists());
}
