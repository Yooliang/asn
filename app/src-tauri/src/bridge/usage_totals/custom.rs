//! 視窗是不是用自訂設定資料夾（#2708）：橋每輪掃描完公布「對話編號 → 布林」，本機畫面的用量讀法帶出。
//! 只有布林，沒有原因字串（可能含路徑）；不上傳（回報列 `WindowRow` 沒有這個欄位）。
use super::UsageView;
use crate::key_tables::SessionIdTable;
use std::sync::Mutex;

/// 橋最近一次掃描得到的「視窗是不是用自訂設定資料夾」（對話編號 → 布林）；整張表每輪換掉
static CUSTOM: Mutex<Option<SessionIdTable<bool>>> = Mutex::new(None);

/// 橋掃描完一輪後公布（只有布林，沒有原因字串）
pub fn publish_custom(rows: impl IntoIterator<Item = (String, bool)>) {
    *super::lock(&CUSTOM) = Some(rows.into_iter().collect());
}

/// 這個視窗掃描過且是自訂＝Some(true)、掃描過且不是＝Some(false)、沒掃描過＝None
pub fn custom_of(sid: &str) -> Option<bool> {
    super::lock(&CUSTOM).as_ref().and_then(|m| m.get(sid)).copied()
}

pub(super) fn with_custom(mut v: UsageView, sid: &str) -> UsageView {
    v.custom_config = custom_of(sid);
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::usage_totals::{Book, WindowRow};
    use crate::partner::id::PartnerId;
    use crate::usage::FileTokens;

    /// 只有布林交給畫面；沒掃描過是 None；不隨回報列上傳
    #[test]
    fn 自訂設定資料夾旗標_本機畫面拿得到_沒掃描過是無_不隨回報上傳() {
        let p: PartnerId = "p_cccccccccccccccccccc".parse().unwrap();
        let mut b = Book::default();
        b.put(&p, "custom-sess-1", FileTokens { input: 1, output: 1, cache_creation: 0, cache_read: 0 }, FileTokens::default(), 1);
        publish_custom([("custom-sess-1".to_string(), true), ("custom-sess-2".to_string(), false)]);
        let v = with_custom(b.view(&p, "custom-sess-1", 2).unwrap(), "custom-sess-1");
        assert_eq!(v.custom_config, Some(true));
        assert_eq!(serde_json::to_value(&v).unwrap()["custom_config"], serde_json::json!(true));
        assert_eq!(custom_of("custom-sess-2"), Some(false), "掃描過、不是自訂");
        assert_eq!(custom_of("custom-sess-never"), None, "沒掃描過：不知道");
        let row = serde_json::to_value(WindowRow { session_id: "x".into(), new_tokens: 0, output_tokens: 0, cache_read_tokens: 0, sub_tokens: 0, compact: Some(0), age_s: 0 }).unwrap();
        assert!(row.get("custom_config").is_none(), "不上傳旗標");
    }

    /// 接線釘住：橋每輪掃描完要把布林公布出來；用量讀法與重新計算都要帶上
    #[test]
    fn 守門_掃描後公布旗標_讀法都帶上() {
        let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/partner_ops/compact.rs"));
        assert!(src.contains("usage_totals::publish_custom(wins.iter()"), "compact_scan 要公布 publish_custom");
        let totals = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/usage_totals.rs"));
        assert!(totals.matches("with_custom(").count() >= 3, "current、recalc、refresh 都要帶 custom_config");
    }
}
