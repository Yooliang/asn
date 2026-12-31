use super::*;
use serde_json::json;

const LEFT: Quota = Quota::WeeklyOnly { week: 40.0 };

fn week(at: &str) -> Vec<Value> {
    vec![json!({ "name": "five_hour", "left_pct": 7, "resets_at": null, "read_at": at }), json!({ "name": "weekly", "left_pct": 40, "resets_at": null, "read_at": at })]
}

fn now() -> i64 {
    crate::quota_core::parse_iso_secs("2026-12-27T10:00:00Z").unwrap()
}

#[test]
fn _1917_grok_的額度只看每週那一條_太舊_未來的_沒讀到都當不確定() {
    assert_eq!(weekly_quota(&week("2026-12-27T09:50:00Z"), now()), LEFT);
    for at in ["2026-12-27T09:00:00Z", "2026-12-27T10:10:00Z", "壞掉"] {
        assert_eq!(weekly_quota(&week(at), now()), Quota::Unknown, "{at}");
    }
    assert_eq!(weekly_quota(&week("2026-12-27T09:50:00Z")[..1], now()), Quota::Unknown);
    assert_eq!(weekly_quota(&[], now()), Quota::Unknown);
}

#[test]
fn _1917_用現在登入的_grok_帳號自己的額度_別人的_沒登入_別家都當不確定() {
    let home = tempfile::tempdir().unwrap();
    let read = |email: &str| ReaderExtras { grok: [(email.to_string(), week("2026-12-27T09:50:00Z"))].into(), ..Default::default() };
    let quota = |engine: &str, email: &str| own_quota(engine, home.path(), &read(email), now());
    assert_eq!(quota("grok", "me@x.test"), Quota::Unknown, "沒登入");
    let login = crate::grok_accounts::login_dir(home.path());
    std::fs::create_dir_all(&login).unwrap();
    std::fs::write(login.join("auth.json"), json!({ "k": { "email": "me@x.test", "create_time": "2026-12-01" } }).to_string()).unwrap();
    assert_eq!(quota("grok", "me@x.test"), LEFT);
    assert_eq!(quota("grok", "other@x.test"), Quota::Unknown, "別的帳號的額度不算");
    assert_eq!(quota("gemini", "me@x.test"), Quota::Unknown, "別家不能拿 Grok 的額度當自己的");
}
