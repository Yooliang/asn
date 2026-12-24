use super::*;

const OFFICIAL: &str = include_str!("../../../tests/fixtures/codex-models/official-catalog.json");
const TRIMMED: &str = include_str!("../../../tests/fixtures/codex-models/debug-models.json");

#[test]
fn issue_6996_官方目錄_每個可選型號帶自己的思考強度檔位() {
    let r = VendorModels::from_text(Vendor::Codex, OFFICIAL);
    assert_eq!(r.efforts.len(), r.models.len(), "可選的每一個都有檔位，隱藏的不帶");
    assert_eq!(r.efforts["gpt-5.5"].last().map(String::as_str), Some("xhigh"));
    assert!(r.efforts["gpt-6.1-sol"].contains(&"ultra".to_string()));
    let v = serde_json::to_value(&r).unwrap();
    assert_eq!(v["efforts"]["gpt-6-luna"], serde_json::json!(["low", "medium", "high", "xhigh", "max"]));
}

#[test]
fn issue_6996_輸出沒有檔位_整個欄位不出現_型號照列() {
    let r = VendorModels::from_text(Vendor::Codex, TRIMMED);
    assert!(!r.models.is_empty() && r.efforts.is_empty());
    assert!(serde_json::to_value(&r).unwrap().get("efforts").is_none());
}

#[test]
fn issue_6996_怪檔位丟掉_重複只留一個() {
    let t = r#"{"models":[
        {"slug":"a","visibility":"list","default_reasoning_level":"max","supported_reasoning_levels":[{"effort":"low"},{"effort":"low"},{"effort":"Bad One"},{"effort":3},{},{"effort":"future"}]},
        {"slug":"b","visibility":"list","supported_reasoning_levels":"x"},
        {"slug":"c","visibility":"hide","supported_reasoning_levels":[{"effort":"low"}]}]}"#;
    let r = VendorModels::from_text(Vendor::Codex, t);
    assert_eq!(r.efforts.keys().collect::<Vec<_>>(), ["a"]);
    assert_eq!(r.efforts["a"], ["low", "future"]);
}

#[test]
fn issue_6996_回報給別台的摘要不帶檔位_後台還不收這個欄位() {
    let r = VendorModels::from_text(Vendor::Codex, OFFICIAL);
    let sent = serde_json::to_value(limit_for_report(vec![r.clone()])).unwrap();
    assert!(sent[0].get("efforts").is_none());
    assert_eq!(sent[0]["models"].as_array().unwrap().len(), r.models.len());
}
