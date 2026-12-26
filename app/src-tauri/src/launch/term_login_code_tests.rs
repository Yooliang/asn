use super::*;
use crate::launch::term::login_send::LoginAt;

const LF: &str = "\r\n";

fn shot(file: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/login-code").join(file)).unwrap().replace(LF, "\n")
}

fn fresh() -> String {
    shot("claude-login-code-go-back.txt")
}

fn typed() -> String {
    fresh().replacen("> \n", "> FAKECODE#FAKESTATE\n", 1)
}

fn wrong() -> String {
    shot("claude-login-code-bad-code.txt")
}

fn rig_with(screen: String) -> Rig {
    fix_nonce();
    let rig = mux_rig().0;
    let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
    let pane = rig.svc.snapshot_p(&id, true).unwrap().pane_id;
    *rig.runner.inner.list_json.borrow_mut() = format!(r#"[{{"pane_id":{pane},"tab_id":1,"title":"✳ 小乙","workspace":"asn-{id}","cursor_x":2,"cursor_y":0}}]"#);
    *rig.runner.inner.screen.borrow_mut() = screen;
    rig
}

const CODE: &str = "FAKECODE#FAKESTATE";
const CLEAR: &str = "\u{15}";
const ENTER_KEY: &str = "\r";
const GONE: &str = "● 已登入\n\n──────\n❯ \n──────\n";

fn twice(screens: Vec<String>) -> Vec<String> {
    screens.into_iter().flat_map(|s| [s.clone(), s]).collect()
}

fn then(rig: &Rig, screens: Vec<String>) {
    *rig.runner.inner.screens.borrow_mut() = screens;
}

fn want(rig: &Rig) -> String {
    rig.svc.window_phone_offer("小乙").unwrap().hash
}

fn go(rig: &Rig, hash: &str) -> Result<(), String> {
    rig.svc.login_code_send(LoginAt::Window("小乙"), hash, CODE.as_bytes())
}

fn leak_free(err: &str) {
    assert!(!err.contains("FAKECODE") && !err.contains("FAKESTATE") && !err.contains("http"), "錯誤字串不能帶授權碼或網址：{err}");
}

#[test]
fn _3867_取框只給固定句子_雜湊不隨輸入列的字或貼錯的提示變() {
    let a = want(&rig_with(fresh()));
    assert_eq!(a, want(&rig_with(typed())));
    assert_eq!(a, want(&rig_with(wrong())));
    let rig = rig_with(fresh());
    let o = rig.svc.window_phone_offer("小乙").unwrap();
    assert!(o.is_login_code() && !o.is_login());
    assert!(o.options.is_empty() && o.options_full.is_empty() && !o.text.contains("http"));
    assert!(sent(&rig).is_empty(), "取框不送任何鍵");
}

#[test]
fn _8042_全新的電腦貼授權碼_送得出去() {
    let (page, filled) = (shot("claude-login-code-first-start.txt"), shot("../claude-2.1.358/first-start-code-typed.txt"));
    let rig = rig_with(page.clone());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = GONE.into();
    then(&rig, [twice(vec![page]), twice(vec![filled.clone()]), vec![filled, GONE.into(), GONE.into()]].concat());
    assert_eq!(go(&rig, &hash), Ok(()));
    assert_eq!(sent(&rig), [CODE, ENTER_KEY]);
}

#[test]
fn _3867_取網址_雜湊對得上才給_換了一頁就不給() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    let url = rig.svc.login_url(LoginAt::Window("小乙"), &hash).unwrap();
    assert!(url.starts_with("https://claude.ai/oauth/authorize?code=true&client_id="));
    assert!(rig.svc.login_url(LoginAt::Window("小乙"), &"0".repeat(64)).unwrap_err().contains("畫面變了"));
    let other = rig_with(fresh().replacen("response_type=code", "response_type=token", 1));
    assert!(other.svc.login_url(LoginAt::Window("小乙"), &hash).is_err());
    assert!(sent(&rig).is_empty() && sent(&other).is_empty());
}

#[test]
fn _3867_送授權碼_重查一致才送_先送碼再送_enter_讀到頁面離開才算完成() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = GONE.into();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()]), vec![typed(), GONE.into(), GONE.into()]].concat());
    assert_eq!(go(&rig, &hash), Ok(()));
    assert_eq!(sent(&rig), [CODE, ENTER_KEY]);
}

#[test]
fn _3867_畫面換了_什麼都不送() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    then(&rig, twice(vec![fresh().replacen("response_type=code", "response_type=token", 1)]));
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.contains("畫面變了"));
    leak_free(&err);
    assert!(sent(&rig).is_empty());
    *rig.runner.inner.screen.borrow_mut() = GONE.into();
    then(&rig, Vec::new());
    assert!(go(&rig, &hash).is_err());
    assert!(sent(&rig).is_empty());
}

#[test]
fn _3867_輸入列原本有字_先清掉才送_清不掉就不送() {
    let rig = rig_with(typed());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = GONE.into();
    then(&rig, [twice(vec![typed()]), twice(vec![typed()]), twice(vec![fresh()]), twice(vec![typed()]), vec![GONE.into(), GONE.into()]].concat());
    assert_eq!(go(&rig, &hash), Ok(()));
    assert_eq!(sent(&rig), [CLEAR, CODE, ENTER_KEY]);
    let rig = rig_with(typed());
    let hash = want(&rig);
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.contains("清不掉"));
    leak_free(&err);
    assert_eq!(sent(&rig), [CLEAR], "清不掉就不送碼、不按 Enter");
}

#[test]
fn _3867_打進去之後輸入列沒有變_不按_enter_並清掉() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.starts_with("授權碼沒有打進輸入列"));
    leak_free(&err);
    assert_eq!(sent(&rig), [CODE, CLEAR], "只有碼與清除，沒有 Enter");
}

#[test]
fn _3867_貼錯碼_回報不完整並清掉輸入列_不重送() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = fresh();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()]), vec![typed(), wrong()]].concat());
    let err = go(&rig, &hash).unwrap_err();
    assert_eq!(err, "授權碼不完整，請整串重貼（中間的 # 也要）");
    assert_eq!(sent(&rig), [CODE, ENTER_KEY, CLEAR], "只送一次，之後只清輸入列");
}

#[test]
fn _3867_看不出結果_回報看不出來_清不掉就講白話() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = typed();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()])].concat());
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.starts_with("按了 Enter，但看不出有沒有登入成功"));
    assert!(err.contains("輸入列裡可能還留著授權碼"), "清不掉要講白話，不能靜默");
    leak_free(&err);
    assert_eq!(sent(&rig), [CODE, ENTER_KEY, CLEAR]);
}

#[test]
fn _3867_終端送不進去_回固定句子_不帶碼() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("send-text".into());
    let err = go(&rig, &hash).unwrap_err();
    assert_eq!(err, "授權碼送不進終端，沒有送出");
    leak_free(&err);
}

#[test]
fn _3867_只有_enter_送不進去_碼已在輸入列_要嘗試清掉並講白話_不帶碼() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = typed();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()])].concat());
    *rig.runner.inner.fail_substr.borrow_mut() = Some(ENTER_KEY.into());
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.starts_with("授權碼送不進終端，沒有送出"), "{err}");
    assert!(err.contains("輸入列裡可能還留著授權碼"), "碼已經在輸入列：清不掉要講白話，不能只說沒送出：{err}");
    leak_free(&err);
    assert_eq!(sent(&rig), [CODE, ENTER_KEY, CLEAR], "Enter 失敗之後仍要嘗試清輸入列");
}

#[test]
fn _3867_清輸入列前畫面已經不是這一頁_不送清除鍵() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = GONE.to_string();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()])].concat());
    *rig.runner.inner.fail_substr.borrow_mut() = Some(ENTER_KEY.into());
    let err = go(&rig, &hash).unwrap_err();
    assert_eq!(err, "授權碼送不進終端，沒有送出", "{err}");
    assert_eq!(sent(&rig), [CODE, ENTER_KEY], "已經離開登入頁，不能把清除鍵送給別的畫面");
}

#[test]
fn _3867_輸入列原本有字_清之前畫面換頁_碼不送出() {
    let rig = rig_with(typed());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = GONE.to_string();
    then(&rig, twice(vec![typed()]));
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.contains("清不掉"), "{err}");
    leak_free(&err);
    assert!(!sent(&rig).iter().any(|s| s == CODE), "換頁之後不能把碼送進那個窗格：{:?}", sent(&rig));
}

#[test]
fn _3867_按過_enter_之後讀不到畫面_不確定清掉沒有_句子仍講可能還留著() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = typed();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()])].concat());
    *rig.runner.inner.fail_substr.borrow_mut() = Some(ENTER_KEY.into());
    *rig.runner.inner.get_fail_after.borrow_mut() = Some(4);
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.contains("輸入列裡可能還留著授權碼"), "讀不到畫面時不確定有沒有清掉：{err}");
    leak_free(&err);
    assert_eq!(sent(&rig), [CODE, ENTER_KEY], "讀不到畫面就不送清除鍵");
}

#[test]
fn _3867_送字檔只有這一處送授權碼_不寫_log_不碰網址() {
    let send = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/login_send.rs")).replace("\r\n", "\n");
    let body = send.split("fn login_code_send(").nth(1).unwrap();
    assert_eq!(body.matches("send_input(").count(), 1);
    assert!(body.find("login_code_view(").unwrap() < body.find("send_input(").unwrap(), "先重查再送字");
    assert!(body.find("send_input(").unwrap() < body.find("send_enter(").unwrap());
    assert!(body.find("login_code_wait(").unwrap() < body.find("send_enter(").unwrap(), "確認輸入列有東西才按 Enter");
    for banned in ["elog!", "println!", "eprintln!", "log_event", "ui_log", "format!(", "dbg!", "panic!", "{:?}"] {
        assert!(!send.contains(banned), "登入送字的檔案不寫 log、不格式化：{banned}");
    }
}

fn real_screen(file: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(file)).unwrap().replace(LF, "\n")
}

#[test]
fn _8042_登入成功那一頁替他按過去_夥伴接著開始() {
    for (page, done) in [("login-code/claude-login-code-go-back.txt", "claude-2.1.358/login-done.txt"), ("login-code/claude-login-code-first-start.txt", "claude-2.1.358/first-start-login-done.txt")] {
        let (page, done) = (real_screen(page), real_screen(done));
        let filled = page.replacen("> \n", "> FAKECODE#FAKESTATE\n", 1);
        let rig = rig_with(page.clone());
        let hash = want(&rig);
        *rig.runner.inner.screen.borrow_mut() = GONE.into();
        then(&rig, [twice(vec![page]), twice(vec![filled.clone()]), vec![filled, done.clone(), done.clone(), done]].concat());
        assert_eq!(go(&rig, &hash), Ok(()));
        assert_eq!(sent(&rig), [CODE, ENTER_KEY, ENTER_KEY]);
    }
}

#[test]
fn _8042_登入成功那一頁按不過去_照實說登入好了_只按一次() {
    let done = real_screen("claude-2.1.358/login-done.txt");
    let rig = rig_with(fresh());
    let hash = want(&rig);
    *rig.runner.inner.screen.borrow_mut() = done;
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()]), vec![typed()]].concat());
    let err = go(&rig, &hash).unwrap_err();
    assert!(err.starts_with("登入好了") && err.contains("按 Enter"), "{err}");
    leak_free(&err);
    assert_eq!(sent(&rig), [CODE, ENTER_KEY, ENTER_KEY]);
}

#[test]
fn _8042_登入成功那一頁讀不到畫面_不當成已經過去() {
    let done = real_screen("claude-2.1.358/login-done.txt");
    for readable in 0..12 {
        let rig = rig_with(fresh());
        let hash = want(&rig);
        *rig.runner.inner.screen.borrow_mut() = done.clone();
        then(&rig, [twice(vec![fresh()]), twice(vec![typed()]), vec![typed()]].concat());
        *rig.runner.inner.get_fail_after.borrow_mut() = Some(readable);
        assert!(go(&rig, &hash).is_err(), "讀得到 {readable} 次");
        assert!(sent(&rig).iter().filter(|k| k.as_str() == ENTER_KEY).count() <= 2, "讀得到 {readable} 次，Enter 按多了");
    }
}

#[test]
fn _7806_授權碼沒被接受_照實說_不當成登入好了_也不再送鍵() {
    let rig = rig_with(fresh());
    let hash = want(&rig);
    let (finishing, rejected) = (real_screen("claude-2.1.358/login-finishing.txt"), real_screen("claude-2.1.358/login-code-rejected.txt"));
    *rig.runner.inner.screen.borrow_mut() = rejected;
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()]), vec![typed(), finishing.clone(), finishing.clone(), finishing]].concat());
    let err = go(&rig, &hash).unwrap_err();
    assert_eq!(err, "Claude 沒有接受這串授權碼，請再按一次「登入」拿新的");
    leak_free(&err);
    assert_eq!(sent(&rig), [CODE, ENTER_KEY]);
}

#[test]
fn _7806_授權碼沒被接受之後按登入_只按_enter() {
    let rig = rig_with(real_screen("claude-2.1.358/login-code-rejected.txt"));
    let hash = want(&rig);
    let method = real_screen("term-screens/claude-login-method.txt");
    let page = real_screen("claude-2.1.358/login-code-rejected.txt");
    then(&rig, vec![page; 3]);
    *rig.runner.inner.screen.borrow_mut() = method;
    assert_eq!(rig.svc.window_phone_answer("小乙", &hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER_KEY]);
}

fn partner_rig(screen: String) -> Rig {
    let rig = rig_with(screen);
    rig.svc.test_tag_rows();
    rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
    rig
}

#[test]
fn _7526_名單上的夥伴停在貼授權碼_也取得到框和網址() {
    let rig = partner_rig(fresh());
    let who = code_of("小乙");
    let o = rig.svc.phone_offer_with(&who, Some(SESSION_PID)).unwrap();
    assert!(o.is_login_code() && !o.text.contains("http"));
    let at = LoginAt::Partner(&who, Some(SESSION_PID));
    assert!(rig.svc.login_url(at, &o.hash).unwrap().starts_with("https://claude.ai/oauth/authorize?code=true&client_id="));
    assert!(rig.svc.login_url(at, &"0".repeat(64)).unwrap_err().contains("畫面變了"));
    assert!(rig.svc.login_url(LoginAt::Partner(&who, None), &o.hash).is_err(), "確認不了他還在跑就不給");
    assert!(rig.svc.login_url(LoginAt::Partner(&code_of("別位"), Some(SESSION_PID)), &o.hash).is_err());
    assert!(rig.svc.login_url(LoginAt::Window("小乙"), &o.hash).is_err(), "在名單上的不走視窗名那條");
    assert!(rig.svc.phone_answer_with(&who, &o.hash, 1, Some(SESSION_PID)).is_err(), "這一頁沒有數字可選");
    assert!(sent(&rig).is_empty(), "取框、取網址不送任何鍵");
}

#[test]
fn _7526_名單上的夥伴_授權碼送進他那扇終端_畫面換了就不送() {
    let who = code_of("小乙");
    let at = LoginAt::Partner(&who, Some(SESSION_PID));
    let rig = partner_rig(fresh());
    let hash = rig.svc.phone_offer_with(&who, Some(SESSION_PID)).unwrap().hash;
    *rig.runner.inner.screen.borrow_mut() = GONE.into();
    then(&rig, [twice(vec![fresh()]), twice(vec![typed()]), vec![typed(), GONE.into(), GONE.into()]].concat());
    assert_eq!(rig.svc.login_code_send(at, &hash, CODE.as_bytes()), Ok(()));
    assert_eq!(sent(&rig), [CODE, ENTER_KEY]);
    let rig = partner_rig(GONE.into());
    let err = rig.svc.login_code_send(at, &hash, CODE.as_bytes()).unwrap_err();
    leak_free(&err);
    assert!(sent(&rig).is_empty());
}
