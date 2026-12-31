use crate::cli::send::over_limit_note;
use serde_json::json;

#[test]
fn 群組點名超過上限會印沒點到誰_沒有或舊後台不印() {
    for r in [json!({"seq": 1}), json!({"seq": 1, "over_limit": []}), json!({"seq": 1, "over_limit": "x"})] {
        assert_eq!(over_limit_note(&r), None);
    }
    let n = over_limit_note(&json!({"seq": 1, "over_limit": ["a8（甲）", " ", "a9（甲）"]})).unwrap();
    assert_eq!(n, "提醒：一則最多點名 8 位，a8（甲）、a9（甲） 沒有點到。請再傳一則點他們。");
}
