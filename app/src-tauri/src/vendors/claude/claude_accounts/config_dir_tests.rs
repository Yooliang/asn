use super::tests::{cj, cred, login, setup};
use super::*;
use std::fs;

#[test]
fn 設定資料夾有登入檔_使用中與清單標記都讀那一份_1941() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    fs::write(cred_path(h), r#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-A1","subscriptionType":"free"}}"#).unwrap();
    let cfg = setup();
    fs::write(cfg.path().join(".claude.json"), cj("u-b", "b@x.test")).unwrap();
    fs::write(cred_path_in(cfg.path()), cred("B1")).unwrap();
    let cur = current_login_in(h, Some(cfg.path().into())).unwrap();
    assert_eq!((cur.email.as_str(), cur.plan.as_str(), cur.saved, cur.login_incomplete), ("b@x.test", "max", true, false));
    let marked: Vec<_> = list_in(h, Some(cfg.path().into())).into_iter().filter(|a| a.current).map(|a| a.email).collect();
    assert_eq!(marked, vec!["b@x.test"]);
    let empty = setup();
    assert_eq!(current_login_in(h, Some(empty.path().into())).unwrap().email, "a@x.test");
    assert_eq!(current_login_in(h, None).unwrap().email, "a@x.test");
}

