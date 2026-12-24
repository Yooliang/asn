use super::inbox_ledger::*;
use serde_json::Value;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../../shared/test-vectors/inbox-ledger.json")).expect("vectors parse")
}

fn call(rule: &str, input: &Value) -> Value {
    match rule {
        "hot_row" => ledger_hot_row(input),
        "scan" => ledger_scan(input),
        "intake" => ledger_intake(input),
        "fill" => ledger_fill(input),
        "letter_step" => ledger_letter_step(input),
        "letters" => ledger_letters(input),
        "letter_phase" => ledger_letter_phase(input),
        "advance" => ledger_advance(input),
        "window" => ledger_window(input),
        "cut" => ledger_cut(input),
        "old_days" => ledger_old_days(input),
        other => panic!("unknown fn {other}"),
    }
}

#[test]
fn inbox_ledger_5162_vectors() {
    let v = vectors();
    assert_eq!(ledger_limits(), v["limits"]);
    let cases = v["cases"].as_array().expect("cases");
    assert!(cases.len() >= 60);
    let wrong: Vec<String> = cases
        .iter()
        .filter_map(|c| {
            let got = call(c["fn"].as_str().unwrap_or(""), &c["in"]);
            (got != c["out"]).then(|| format!("{}\n  got  {}\n  want {}", c["name"], got, c["out"]))
        })
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn inbox_ledger_5162_letter_stories() {
    for story in vectors()["stories"].as_array().expect("stories") {
        let mut letter = Value::Null;
        for (i, step) in story["steps"].as_array().expect("steps").iter().enumerate() {
            let got = ledger_letter_step(&serde_json::json!({"letter": letter, "event": step["event"]}));
            assert_eq!(got["refused"], step["refused"], "{} step {}", story["name"], i + 1);
            letter = got["letter"].clone();
            let phase = ledger_letter_phase(&serde_json::json!({"letter": letter, "now": step["now"]}));
            assert_eq!(phase["phase"], step["phase"], "{} step {}", story["name"], i + 1);
        }
        assert_eq!(letter, story["final"], "{}", story["name"]);
    }
}

#[test]
fn inbox_ledger_5162_hot_rows_limit() {
    let now = 1_798_070_400_000_i64;
    let seat = serde_json::json!({"read_seq": 0, "visible_from_seq": 0, "cursor": {"delivered_seq": 0, "acked_seq": 0, "acked_ahead": []}});
    let rows = |n: i64| (1..=n).map(|seq| serde_json::json!({"v": 1, "k": "msg", "seq": seq, "at_ms": now, "msg": {"from": "p:x", "body": ""}, "per": {}})).collect::<Vec<_>>();
    assert_eq!(ledger_cut(&serde_json::json!({"rows": rows(5000), "seats": {"p:a": seat}, "now": now}))["keep_from"], Value::Null);
    let got = ledger_cut(&serde_json::json!({"rows": rows(5002), "seats": {"p:a": seat}, "now": now}));
    assert_eq!(got, serde_json::json!({"ok": true, "files": [{"day": "2026-12-24", "from": 1, "to": 2}], "keep_from": 3, "lagging": []}));
}
