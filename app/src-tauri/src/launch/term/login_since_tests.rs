use super::*;

const T0: u64 = 1_000_000;

fn at(code: &'static str) -> PartnerNotice {
    PartnerNotice { name: "小乙".into(), code, partner_id: None }
}

fn seen(l: &mut LoginSince, windows: &[(&str, &'static str)], now: u64) {
    let rows: Vec<(String, PartnerNotice)> = windows.iter().map(|(id, code)| (id.to_string(), at(code))).collect();
    l.note(rows.iter().map(|(id, n)| (id, n)), now);
}

fn logged_in_at(t: u64) -> impl Fn(u64) -> bool {
    move |since| t > since
}

const NEVER: fn(u64) -> bool = |_| false;

#[test]
fn _7526_按了登入走到貼授權碼那一頁_還是要登入() {
    let mut l = LoginSince::default();
    seen(&mut l, &[("a", "login")], T0);
    assert!(l.still_needed(&NEVER));
    seen(&mut l, &[("a", "login_code")], T0 + 5_000);
    assert!(l.still_needed(&NEVER), "停在貼授權碼＝還沒登入好，入口不能不見");
}

#[test]
fn _7526_別的畫面不算要登入() {
    let mut l = LoginSince::default();
    for code in ["permission", "trust", "usage_limit", "usage_menu", "other_account", "question", "switch_model"] {
        seen(&mut l, &[("a", code)], T0);
        assert!(!l.still_needed(&NEVER), "{code}");
    }
}

#[test]
fn _7526_登入好了_舊的錯誤還留在畫面上也不再算() {
    let mut l = LoginSince::default();
    seen(&mut l, &[("a", "login")], T0);
    seen(&mut l, &[("a", "login")], T0 + 60_000);
    assert!(!l.still_needed(&logged_in_at(T0 + 30_000)), "從第一次看到那刻算，之後登入過就是好了");
    assert!(l.still_needed(&logged_in_at(T0 - 1)), "出錯之前的登入不算");
}

#[test]
fn _7526_登入之後別的視窗又壞了_照樣算() {
    let mut l = LoginSince::default();
    seen(&mut l, &[("a", "login")], T0);
    seen(&mut l, &[("a", "login"), ("b", "login")], T0 + 60_000);
    assert!(l.still_needed(&logged_in_at(T0 + 30_000)));
}

#[test]
fn _7526_同一扇好了又壞_重新起算() {
    let mut l = LoginSince::default();
    seen(&mut l, &[("a", "login")], T0);
    seen(&mut l, &[], T0 + 10_000);
    assert!(!l.still_needed(&NEVER), "畫面沒有了就不算");
    seen(&mut l, &[("a", "login")], T0 + 60_000);
    assert!(l.still_needed(&logged_in_at(T0 + 30_000)));
    l.clear();
    assert!(!l.still_needed(&NEVER));
}

#[test]
fn _7526_守門_監看每次發布都記_關掉就清() {
    let src = crate::settings::src_scan::prod_source(include_str!("notices.rs"));
    let body = |f: &str| src.split(f).nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(body("pub(super) fn publish_notices(").contains(".note(notices.iter(), crate::heartbeat::now_ms())"));
    assert!(body("pub(super) fn clear_published(").contains("LOGIN_SINCE.lock().unwrap_or_else(|e| e.into_inner()).clear()"));
}
