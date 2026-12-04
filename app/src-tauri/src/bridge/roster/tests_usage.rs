// 用量列（#2708）的名單請求測試；tests.rs 已近行數上限，另開此檔。
use super::*;

#[test]
fn partner_body_用量欄位_沒有列就不多欄位_有列才帶_不進指紋() {
    let w = Window::claude("甲", Some("busy".into()), "/x", 1, 0, Some("sess-aaaa".into()));
    let base = partner_body(std::slice::from_ref(&w), None);
    assert_eq!(partner_body_with_usage(std::slice::from_ref(&w), None, &[]), base, "沒有用量列：請求和舊版一模一樣");
    assert!(base.get("usage").is_none());
    let row = json!({"session_id": "sess-aaaa", "new_tokens": 1, "output_tokens": 2, "cache_read_tokens": 3, "sub_tokens": 0, "compact": 1, "age_s": 0});
    let with = partner_body_with_usage(std::slice::from_ref(&w), None, std::slice::from_ref(&row));
    assert_eq!(with["usage"], json!([row]));
    assert_eq!(with["windows"], base["windows"], "視窗那一段不受影響");
    // 指紋只看名字、狀態、說明：用量不在輸入裡
    assert_eq!(local_fingerprint(std::slice::from_ref(&w)), local_fingerprint(&[w]));
}
