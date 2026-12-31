use super::*;
use serde_json::json;

#[test]
fn _1917_grok_的額度只有每週那一條_太舊_未來的_沒讀到都當不確定() {
    let now = crate::quota_core::parse_iso_secs("2026-12-27T10:00:00Z").unwrap();
    let week = |at: &str| vec![json!({ "name": "weekly", "left_pct": 40, "resets_at": null, "read_at": at })];
    assert_eq!(weekly_quota(&week("2026-12-27T09:50:00Z"), now), Quota::WeeklyOnly { week: 40.0 });
    for at in ["2026-12-27T09:00:00Z", "2026-12-27T10:10:00Z", "壞掉"] {
        assert_eq!(weekly_quota(&week(at), now), Quota::Unknown, "{at}");
    }
    assert_eq!(weekly_quota(&[], now), Quota::Unknown);
    let left = |_| week("2026-12-27T09:50:00Z");
    assert_eq!(own_quota("grok", now, left), Quota::WeeklyOnly { week: 40.0 });
    assert_eq!(own_quota("gemini", now, left), Quota::Unknown, "別家不能拿 Grok 的額度當自己的");
}
