use super::*;
use crate::quota_core::iso_secs;

const NOW: i64 = 1_793_000_000_000;

#[test]
fn login_takes_newest_and_needs_key() {
    let two = br#"{"a":{"email":"Old@x.test","key":"k-old","create_time":"2026-01-01"},"b":{"email":"new@x.test","key":"k-new","create_time":"2026-06-01"}}"#;
    assert_eq!(login_of(two), Some(("new@x.test".into(), "k-new".into())));
    assert_eq!(login_of(br#"{"a":{"email":"a@x.test"}}"#), None);
    assert_eq!(login_of(br#"{"a":{"email":"a@x.test","key":""}}"#), None);
    assert_eq!(login_of(b"nope"), None);
}

#[test]
fn used_becomes_left() {
    let w = windows_of(&json!({"config": {"creditUsagePercent": 53, "currentPeriod": {"end": "2026-11-08T00:15:00.000Z"}}}), NOW);
    assert_eq!(w.len(), 1);
    assert_eq!((w[0]["name"].as_str(), w[0]["left_pct"].as_u64()), (Some("weekly"), Some(47)));
    assert_eq!(w[0]["resets_at"], "2026-11-08T00:15:00Z");
    assert_eq!(w[0]["read_at"], iso_secs(NOW));
}

#[test]
fn missing_value_is_not_zero() {
    for v in [json!({"config": {"creditUsagePercent": null}}), json!({"config": {}}), json!({}), json!({"config": {"creditUsagePercent": "53"}}), json!({"config": {"creditUsagePercent": 130}})] {
        assert!(windows_of(&v, NOW).is_empty(), "{v}");
    }
    let no_end = windows_of(&json!({"config": {"creditUsagePercent": 10, "currentPeriod": {"end": "壞"}}}), NOW);
    assert_eq!(no_end[0]["resets_at"], Value::Null, "重置時間壞掉不猜");
}

#[test]
fn 重置時間認不得時只記形狀() {
    let bad = json!({"config": {"creditUsagePercent": 10, "currentPeriod": {"end": "1762560900"}}});
    assert_eq!(reset_shape(&bad).as_deref(), Some("dddddddddd"));
    let ok = json!({"config": {"creditUsagePercent": 10, "currentPeriod": {"end": "2026-11-08T08:15:00+08:00"}}});
    assert_eq!(reset_shape(&ok), None);
    assert_eq!(windows_of(&ok, NOW)[0]["resets_at"], "2026-11-08T00:15:00Z", "Grok 帶時區偏移也有重置時間");
    assert_eq!(reset_shape(&json!({"config": {}})), None, "沒有這欄不算格式錯");
}

#[test]
fn 登入失效和其他原因寫給使用者看的字() {
    let login = Login { id: ID.into(), account: String::new(), mark: None, ready: true };
    let shown = |f: Failure| crate::quota_readers::shown(&GrokQuota, &login, &f);
    assert_eq!(shown(Failure::Auth), "Grok 登入已過期，請在這台開一次 Grok 或重新登入");
    assert_eq!(shown(Failure::Other("連線失敗".into())), "連線失敗");
    assert_eq!(shown(Failure::Other("HTTP 503".into())), "暫時讀不到額度，稍後會自動重試");
}

#[test]
fn 開關只認自己的名字_關掉就不讀也不留數字() {
    let mut s = Settings::default();
    let home = tempfile::tempdir().unwrap();
    assert!(GrokQuota.switch(home.path(), "agy", false).is_none());
    let at = Place { home: home.path(), user_home: home.path(), now_ms: NOW, free_bytes: None };
    assert_eq!(GrokQuota.logins(&at, &s).len(), 1);
    GrokQuota.switch(home.path(), "grok", false).unwrap().unwrap()(&mut s);
    assert_eq!(s, Settings { grok_usage: false, ..Default::default() });
    assert!(GrokQuota.logins(&at, &s).is_empty() && !GrokQuota.keeps(&s, "g@x.test"));
}

#[test]
fn 設定頁看得到_grok_最近一次為什麼讀不到() {
    let mut page = json!({ "status": {} });
    GrokQuota.show(Path::new("."), &Settings::default(), &HashMap::from([(ID.to_string(), "連線失敗".to_string())]), &mut page);
    assert_eq!((&page["grok"], &page["status"]["grok"]), (&json!(true), &json!("連線失敗")));
    GrokQuota.show(Path::new("."), &Settings::default(), &HashMap::new(), &mut page);
    assert_eq!(page["status"]["grok"], Value::Null);
}
