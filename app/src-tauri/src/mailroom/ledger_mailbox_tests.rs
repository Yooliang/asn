use super::ledger_cloud::{ledger_accept, ledger_boot, ledger_report, ledger_reported, ledger_sync};
use super::ledger_desk::{ledger_mailbox, ledger_mark};
use super::ledger_files::{Ledger, Writer};
use super::ledger_hand::ledger_take;
use super::ledger_upkeep::{ledger_purge, ledger_sweep, ledger_trim, ledger_wipe};
use serde_json::{json, Value};

const CASES: &str = include_str!("../../../../shared/test-vectors/ledger-files.json");

fn act(w: &Writer, op: &[Value]) -> Value {
    let (book, at) = (json!({ "room": op.get(1) }), |i: usize| op[i].as_i64().unwrap());
    let text = |i: usize| op[i].as_str().unwrap();
    match text(0) {
        "sync" => ledger_sync(w, &book, &op[2], at(3)),
        "accept" => ledger_accept(w, &book, &op[2]),
        "take" => ledger_take(&w.ledger, &book, text(2), at(3), text(4), at(5)),
        "mark" => ledger_mark(&w.ledger, &book, text(2), &op[3], at(4)),
        "report" => ledger_report(w, &book),
        "reported" => ledger_reported(w, &book, &op[2]),
        "sweep" => ledger_sweep(w, at(1)),
        "trim" => ledger_trim(w, &book, at(2)),
        "purge" => ledger_purge(w, at(1)),
        "boot" => ledger_boot(w),
        "wipe" => ledger_wipe(w),
        "mailbox" => ledger_mailbox(&w.ledger, at(1), op.get(2) == Some(&json!(true))),
        _ => Value::Null,
    }
}

#[test]
fn _5162_列信這一支和雲端代理那兩份照同一串動作_答案相同() {
    let all: Value = serde_json::from_str(CASES).unwrap();
    let mut asked = 0;
    for case in all["cases"].as_array().unwrap() {
        let d = tempfile::tempdir().unwrap();
        let w = Ledger::at(d.path()).writer().unwrap();
        for step in case["steps"].as_array().unwrap() {
            let op = step["op"].as_array().unwrap();
            let got = act(&w, op);
            match op[0].as_str().unwrap() {
                "mailbox" => assert_eq!(got, step["got"], "{}：{op:?}", case["name"]),
                "take" => assert_eq!(got["ok"], step["got"]["ok"], "{}：{op:?}", case["name"]),
                _ => continue,
            }
            asked += 1;
        }
    }
    assert_eq!(asked, 31);
}
