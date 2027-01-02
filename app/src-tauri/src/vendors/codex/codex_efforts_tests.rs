use crate::agent_tools::models::{limit_for_report, ModelEntry, Vendor, VendorModels, REPORT_MAX_BYTES};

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
    let many: Vec<_> = ('a'..='n').map(|c| serde_json::json!({ "effort": c.to_string() })).collect();
    let t = serde_json::json!({ "models": [{ "slug": "a", "visibility": "list", "supported_reasoning_levels": many }] }).to_string();
    assert_eq!(VendorModels::from_text(Vendor::Codex, &t).efforts["a"].len(), 12);
}

#[test]
fn issue_6996_檔位名最長十六個字_多一個就丟掉() {
    let (fits, long) = ("a".repeat(16), "b".repeat(17));
    let t = serde_json::json!({ "models": [{ "slug": "a", "visibility": "list", "supported_reasoning_levels": [{ "effort": long }, { "effort": fits }] }] }).to_string();
    assert_eq!(VendorModels::from_text(Vendor::Codex, &t).efforts["a"], [fits]);
}

#[test]
fn issue_6996_回報給別台的摘要帶著檔位_截掉的型號檔位也一起拿掉() {
    let r = VendorModels::from_text(Vendor::Codex, OFFICIAL);
    let sent = serde_json::to_value(limit_for_report(vec![r.clone()])).unwrap();
    assert_eq!(sent[0]["efforts"], serde_json::to_value(&r.efforts).unwrap());
    let id = |i: usize| format!("gpt-6-{}{i:03}", "x".repeat(80));
    let levels: Vec<String> = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].map(String::from).to_vec();
    let mut big = r;
    big.models = (0..300).map(|i| ModelEntry { id: id(i), name: id(i).chars().take(80).collect() }).collect();
    big.efforts = (0..300).map(|i| (id(i), levels.clone())).collect();
    let pi = VendorModels { vendor: "pi".into(), efforts: Default::default(), ..big.clone() };
    let out = limit_for_report(vec![big, pi]);
    assert!(serde_json::to_string(&out).unwrap().len() <= REPORT_MAX_BYTES);
    assert!(!out[0].models.is_empty() && !out[1].models.is_empty());
    assert_eq!(out[0].efforts.keys().cloned().collect::<Vec<_>>(), out[0].models.iter().map(|m| m.id.clone()).collect::<Vec<_>>());
}
