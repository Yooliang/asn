use super::*;
use serde_json::json;

const LEFT: Quota = Quota::WeeklyOnly { week: 40.0 };

fn week(at: &str) -> Vec<Value> {
    vec![json!({ "name": "five_hour", "left_pct": 7, "resets_at": null, "read_at": at }), json!({ "name": "weekly", "left_pct": 40, "resets_at": null, "read_at": at })]
}

fn runs(command: &str) -> WorkerCfg {
    crate::bridge::engines::acp_config::normalize_worker(&&json!({ "name": "工人", "engine": "acp", "command": command, "protocol": "acp", "worker_id": "ka" }), Path::new("/wd"), 0).unwrap().0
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
    let read = |email: &str| ReadWindows::from([("grok", [(email.to_string(), week("2026-12-27T09:50:00Z"))].into())]);
    let quota = |engine: &str, email: &str| own_quota(&runs(engine), home.path(), &read(email), now());
    assert_eq!(quota("grok", "me@x.test"), Quota::Unknown, "沒登入");
    let login = crate::grok_accounts::login_dir(home.path());
    std::fs::create_dir_all(&login).unwrap();
    std::fs::write(login.join("auth.json"), json!({ "k": { "email": "me@x.test", "create_time": "2026-12-01" } }).to_string()).unwrap();
    assert_eq!(quota("grok", "me@x.test"), LEFT);
    assert_eq!(quota("grok", "other@x.test"), Quota::Unknown, "別的帳號的額度不算");
    assert_eq!(quota("agy", "me@x.test"), Quota::Unknown, "別家不能拿 Grok 的額度當自己的");
}

#[test]
fn _9229_minimax_的額度_知道登入哪個就用那個_不知道時只貼一把_key_才用它() {
    let read = |emails: &[&str]| ReadWindows::from([("minimax", emails.iter().map(|e| (e.to_string(), if *e == "b@x.test" { week("2026-12-27T09:50:00Z") } else { vec![] })).collect())]);
    let quota_of = |command: &str, emails: &[&str]| own_quota(&runs(command), Path::new(""), &read(emails), now());
    let quota = |emails: &[&str]| quota_of("mcode", emails);
    assert_eq!(quota(&["b@x.test"]), LEFT);
    assert_eq!(quota_of("/opt/bin/mcode", &["b@x.test"]), LEFT, "照這位夥伴自己的啟動檔認是哪一家");
    assert_eq!(quota_of("node", &["b@x.test"]), Quota::Unknown);
    assert_eq!(quota(&["a@x.test", "b@x.test"]), Quota::Unknown);
    assert_eq!(quota(&[]), Quota::Unknown);
    let _here = crate::minimax_accounts::tests::Here::two();
    assert_eq!(quota(&["a@x.test", "b@x.test"]), LEFT, "現在登入的是 b");
    assert_eq!(quota(&["a@x.test"]), Quota::Unknown, "貼的是別的帳號，不算");
}

#[test]
fn _1918_gemini_的額度_只讀到一個帳號才用_讀到兩個或太舊都當不確定() {
    let home = tempfile::tempdir().unwrap();
    let now = crate::heartbeat::now_ms() as i64;
    let quota = || own_quota(&runs("agy"), home.path(), &ReadWindows::new(), now);
    let told = |email: &str, at: i64| {
        let line = json!({ "email": email, "quota": { "gemini-weekly": { "remaining_fraction": 0.4, "reset_time": crate::quota_core::iso_secs(now + 86_400_000) } } }).to_string();
        crate::gemini_quota::record(home.path(), &crate::gemini_quota::parse_statusline(&line, at).unwrap(), at).unwrap();
    };
    assert_eq!(quota(), Quota::Unknown);
    told("old@x.test", now - 2 * 3_600_000);
    assert_eq!(quota(), Quota::Unknown, "太久以前的不算");
    told("me@x.test", now - 60_000);
    assert_eq!(quota(), LEFT);
    told("other@x.test", now - 60_000);
    assert_eq!(quota(), Quota::Unknown, "兩個帳號都剛讀過，分不出它用哪個");
}
