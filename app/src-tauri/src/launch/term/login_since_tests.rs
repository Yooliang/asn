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

const RULE: &str = "────────────────────────────────────────";
const EXPIRED: &str = "  ⎿  Login expired · Please run /login";
const REVOKED: &str = "  ⎿  OAuth token revoked · Please run /login";

fn chat(rows: &[&str]) -> String {
    format!("{}\n\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n", rows.join("\n"))
}

fn menu() -> String {
    include_str!("../../../tests/fixtures/term-screens/claude-login-method.txt").replace("\r\n", "\n")
}

fn code_page() -> String {
    include_str!("../../../tests/fixtures/login-code/claude-login-code-after-menu.txt").replace("\r\n", "\n")
}

fn watch(l: &mut LoginSince, text: &str, now: u64) {
    l.mark("a", text);
    let code = crate::launch::claude_screen::classify(text).map(|s| status_code(s.kind));
    seen(l, &code.map(|c| ("a", c)).into_iter().collect::<Vec<_>>(), now);
}

#[test]
fn _7526_甲失效_切到乙也失效_再錯一次或按登入停在貼授權碼_入口都還在() {
    let switched = logged_in_at(T0 + 30_000);
    let start = || {
        let mut l = LoginSince::default();
        watch(&mut l, &chat(&["❯ 繼續", EXPIRED]), T0);
        assert!(l.still_needed(&NEVER));
        watch(&mut l, &chat(&["❯ 繼續", EXPIRED]), T0 + 40_000);
        assert!(!l.still_needed(&switched), "切了帳號，畫面還是舊的錯誤，先不算");
        l
    };
    for again in [vec!["❯ 繼續", EXPIRED, "", "❯ 再試一次", EXPIRED], vec!["❯ 繼續", EXPIRED, "", "❯ 繼續", EXPIRED], vec!["❯ 繼續", REVOKED]] {
        let mut l = start();
        watch(&mut l, &chat(&again), T0 + 50_000);
        assert!(l.still_needed(&switched), "切換之後又錯一次：{again:?}");
        watch(&mut l, &chat(&again), T0 + 90_000);
        assert!(l.still_needed(&switched));
    }
    let mut l = start();
    watch(&mut l, &menu(), T0 + 50_000);
    assert!(l.still_needed(&switched), "走到選登入方式");
    watch(&mut l, &code_page(), T0 + 55_000);
    assert!(l.still_needed(&switched), "停在貼授權碼");
    watch(&mut l, &code_page(), T0 + 600_000);
    assert!(l.still_needed(&switched), "一直停著也還在");
    assert!(!l.still_needed(&logged_in_at(T0 + 700_000)), "登入好了就收掉");
    let mut l = LoginSince::default();
    watch(&mut l, &menu(), T0);
    watch(&mut l, &code_page(), T0 + 50_000);
    assert!(l.still_needed(&switched), "停在選登入方式時切了帳號，再走到貼授權碼");
}

#[test]
fn _7526_視窗變寬變窄_或捲掉幾行_不算又錯一次() {
    let switched = logged_in_at(T0 + 30_000);
    let mut l = LoginSince::default();
    watch(&mut l, &chat(&["❯ 前一句", EXPIRED, "", "❯ 請把這一份很長的說明整理好", EXPIRED]), T0);
    watch(&mut l, &chat(&["❯ 前一句", EXPIRED, "", "❯ 請把這一份很長的", "  說明整理好", EXPIRED]), T0 + 40_000);
    assert!(!l.still_needed(&switched));
    watch(&mut l, &chat(&["❯ 請把這一份很長的說明整理好", EXPIRED]), T0 + 50_000);
    assert!(!l.still_needed(&switched));
}

#[test]
fn _7526_在視窗裡登入成功_舊錯誤還看得到也不算() {
    let mut l = LoginSince::default();
    watch(&mut l, &chat(&["❯ 繼續", EXPIRED]), T0);
    watch(&mut l, &code_page(), T0 + 5_000);
    watch(&mut l, "Login successful. Press Enter to continue\n", T0 + 9_000);
    let after = chat(&["❯ 繼續", EXPIRED, "❯ /login", "  ⎿  Login successful"]);
    assert_eq!(crate::launch::claude_screen::classify(&after).map(|s| s.kind), Some(ClaudeScreenKind::Login), "巡檢還看得到舊錯誤");
    watch(&mut l, &after, T0 + 12_000);
    assert!(!l.still_needed(&NEVER));
    watch(&mut l, &chat(&["❯ /login", "  ⎿  Login successful", "", "❯ 繼續", EXPIRED]), T0 + 60_000);
    assert!(l.still_needed(&logged_in_at(T0 + 8_000)), "登入成功之後又壞了，照樣算");
}

#[test]
fn _7526_守門_兩條監看都把畫面交給它() {
    for src in [include_str!("watch.rs"), include_str!("account_watch.rs")] {
        let src = crate::settings::src_scan::prod_source(src);
        let (mark, publish) = (src.find("super::notices::mark_login(&id, text)").unwrap(), src.find("super::notices::publish_notices(").unwrap());
        assert!(mark < publish);
    }
}

#[test]
fn _7526_關掉的視窗和認不得的畫面_不留舊的記號() {
    let mut l = LoginSince::default();
    l.mark("a", &chat(&["❯ 繼續", EXPIRED]));
    l.mark("b", &chat(&["❯ 繼續", EXPIRED]));
    l.mark("a", "別的畫面\n");
    assert_eq!((l.marks.get("a").is_some(), l.marks.get("b").is_some()), (false, true));
    seen(&mut l, &[("a", "login")], T0);
    assert!(l.marks.get("b").is_none(), "視窗關了，記號跟著丟");
}

#[test]
fn _7526_空的提示字元不算一句話_前面那句換了就是又錯一次() {
    let mut l = LoginSince::default();
    watch(&mut l, &chat(&["❯ 繼續", "❯", EXPIRED]), T0);
    watch(&mut l, &chat(&["❯ 再試一次", "❯", EXPIRED]), T0 + 50_000);
    assert!(l.still_needed(&logged_in_at(T0 + 30_000)));
}
