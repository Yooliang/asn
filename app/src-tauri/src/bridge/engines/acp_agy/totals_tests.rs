use super::context_tests::{begin, driver};
use super::*;

fn result_of(d: &AgyDriver, conv: &str, usage: Value) {
    begin(d);
    on_event(&d.sh, &d.a, json!({"event": "result", "result": {"conversation_id": conv, "status": "SUCCESS", "response": "", "usage": usage}}));
}

fn booked(dir: &std::path::Path, conv: &str) -> Option<(u64, u64, u64)> {
    use crate::bridge::usage_totals::{agy, recalc_agy};
    let who = format!("p_{}", "b".repeat(20)).parse().unwrap();
    let reading = agy::reading(conv)?;
    let v = recalc_agy(dir, &who, conv, reading, 1).unwrap();
    Some((v.here, v.cache_read, v.sub))
}

#[test]
fn _7144_一輪結束的整段累計記進用量帳_不用合計那一欄() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    let conv = "71440001-0000-4000-8000-000000000001";
    result_of(&d, conv, json!({"input_tokens": 2184, "output_tokens": 24, "thinking_tokens": 9, "cache_read_tokens": 7934, "total_tokens": 999_999}));
    assert_eq!(booked(dir.path(), conv), Some((2_208, 7_934, 0)));
    result_of(&d, conv, json!({"input_tokens": 5138, "output_tokens": 90}));
    assert_eq!(booked(dir.path(), conv), Some((5_228, 7_934, 0)), "沒有快取讀取那一欄：當 0，帳上不倒退");
}

#[test]
fn _7144_累計欄位缺少或亂填_整筆不收() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    for (i, usage) in [
        Value::Null,
        json!({"input_tokens": 1}),
        json!({"output_tokens": 1}),
        json!({"input_tokens": -1, "output_tokens": 1}),
        json!({"input_tokens": "1", "output_tokens": 1}),
        json!({"input_tokens": 1, "output_tokens": 1, "cache_read_tokens": "1"}),
        json!({"input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0}),
    ]
    .into_iter()
    .enumerate()
    {
        let conv = format!("71440002-0000-4000-8000-{i:012}");
        result_of(&d, &conv, usage.clone());
        assert_eq!(booked(dir.path(), &conv), None, "{usage}");
    }
}

#[test]
fn _7144_政策中止的那一輪_已經花掉的也要記() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    let conv = "71440003-0000-4000-8000-000000000001";
    d.sh.cur.lock().unwrap().as_mut().unwrap().violation = Some(("x".into(), "y".into(), None, None));
    on_event(&d.sh, &d.a, json!({"event": "result", "result": {"conversation_id": conv, "status": "ERROR", "usage": {"input_tokens": 10, "output_tokens": 2}}}));
    assert_eq!(booked(dir.path(), conv), Some((12, 0, 0)));
}
