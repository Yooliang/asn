use super::*;

const DOWN: &str = "\u{1b}[B";
const ENTER: &str = "\r";
const RULE: &str = "────────────────────────────────────────";
const AFTER: &str = "● 接著做\n\n──────\n❯ \n──────\n";

fn fixture(file: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/term-screens").join(file)).unwrap().replace("\r\n", "\n")
}

fn trust() -> String {
    fixture("claude-trust-folder.txt")
}

fn trust_on_yes() -> String {
    trust().replace(" ❯ No, exit", "   No, exit").replace("   Yes, I trust this folder", " ❯ Yes, I trust this folder")
}

fn method() -> String {
    fixture("claude-login-method.txt")
}

fn real_method() -> String {
    fixture("claude-login-method-2.1.346.txt")
}

fn expired(inside: &str) -> String {
    format!("{}\n{RULE}\n❯ {inside}\n{RULE}\n  ? for shortcuts\n", fixture("claude-login-expired.synthetic.txt"))
}

fn input_row() -> i64 {
    expired("").lines().position(|l| l.starts_with('❯')).unwrap() as i64
}

fn rig_with(screen: String) -> Rig {
    window_rig(screen, "C:/bin/claude.exe", false)
}

fn window_rig(screen: String, exe: &str, tagged: bool) -> Rig {
    fix_nonce();
    let (rig, _) = mux_rig();
    let spec = if exe.contains("codex") { super::super::win_term::WinSpec { kind: super::super::win_term::KIND_WINDOW, ..claude_spec(None) } } else { claude_spec(None) };
    let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
    if tagged {
        rig.svc.test_tag_rows();
    }
    let pane = rig.svc.snapshot_p(&id, true).unwrap().pane_id;
    *rig.runner.inner.list_json.borrow_mut() = format!(r#"[{{"pane_id":{pane},"tab_id":1,"title":"✳ 小乙","workspace":"asn-{id}","cursor_x":2,"cursor_y":{}}}]"#, input_row());
    *rig.runner.inner.screen.borrow_mut() = screen;
    rig
}

fn tagged_rig_with(screen: String) -> Rig {
    window_rig(screen, "C:/bin/claude.exe", true)
}

fn then(rig: &Rig, screens: Vec<String>) {
    *rig.runner.inner.screens.borrow_mut() = screens;
}

fn checks(screens: Vec<String>) -> Vec<String> {
    screens.into_iter().flat_map(|s| [s.clone(), s]).collect()
}

fn login_checks(screen: String) -> Vec<String> {
    vec![screen.clone(), screen.clone(), screen]
}

fn offer(rig: &Rig) -> Result<PhoneOffer, String> {
    rig.svc.window_phone_offer("小乙")
}

fn labels(o: &PhoneOffer) -> Vec<(u32, &str)> {
    o.options_full.iter().map(|x| (x.n, x.label.as_str())).collect()
}

#[test]
fn 沒有夥伴代號也取得到信任資料夾的框_不靠程序樹() {
    let rig = rig_with(trust());
    rig.runner.inner.descendants.borrow_mut().clear();
    assert!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).is_err(), "夥伴代號那條在確認不了程序時照舊不給");
    let o = offer(&rig).unwrap();
    assert_eq!(o.name, "小乙");
    assert!(o.text.contains("Accessing workspace:") && o.text.contains("trustdir"), "{}", o.text);
    assert_eq!(labels(&o), vec![(1, "No, exit"), (2, "Yes, I trust this folder")]);
    assert!(sent(&rig).is_empty(), "只取框不送任何鍵");
}

#[test]
fn 信任資料夾按同意_照夥伴那條同一套_游標到位才按_enter() {
    let rig = rig_with(trust());
    let o = offer(&rig).unwrap();
    then(&rig, checks(vec![trust(), trust_on_yes(), AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 2), Ok(()));
    assert_eq!(sent(&rig), [DOWN, ENTER]);
}

#[test]
fn 框變了或選項不在_什麼都不送() {
    let rig = rig_with(trust());
    let o = offer(&rig).unwrap();
    assert!(rig.svc.window_phone_answer("小乙", "別的雜湊", 2).unwrap_err().contains("變了"));
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 3).unwrap_err().contains("沒有這個選項"));
    *rig.runner.inner.screen.borrow_mut() = trust().replace("trustdir", "otherdir");
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 2).unwrap_err().contains("變了"));
    *rig.runner.inner.screen.borrow_mut() = AFTER.into();
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 2).is_err());
    assert!(rig.svc.window_phone_answer("不存在", &o.hash, 2).is_err());
    assert!(sent(&rig).is_empty());
}

#[test]
fn 沒有夥伴代號的框只收三種_權限框與額度選單不收() {
    assert!(offer(&rig_with(PERMISSION.into())).is_err());
    let usage = fixture("claude-limit-menu.real.txt");
    assert!(offer(&rig_with(usage)).is_err());
    assert!(offer(&rig_with(method())).is_ok());
    assert!(offer(&rig_with(trust())).is_ok());
}

#[test]
fn 視窗已經結束_不給框也不送() {
    let rig = rig_with(trust());
    let o = offer(&rig).unwrap();
    *rig.runner.inner.screen.borrow_mut() = format!("{}{DEAD_SCREEN}", trust());
    assert!(offer(&rig).is_err());
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 2).is_err());
    assert!(sent(&rig).is_empty());
}

#[test]
fn 全新視窗登入方式選單_只給登入_選第一項而且不送數字鍵() {
    let rig = rig_with(method());
    let o = offer(&rig).unwrap();
    assert_eq!(labels(&o), vec![(1, "登入")]);
    assert_eq!(o.text, "需要登入");
    assert_eq!(o.options_full[0].kind, crate::launch::claude_screen::OptionKind::Other);
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 2).unwrap_err().contains("沒有這個選項"));
    assert!(sent(&rig).is_empty());
    then(&rig, checks(vec![method(), AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER], "游標本來就在第一項：只按 Enter，不送 1、不送 /login");
}

#[test]
fn 登入方式選單的游標被移開_走方向鍵回第一項再按() {
    let on_second = method().replace("❯ 1. Claude", "  1. Claude").replace("  2. Anthropic", "❯ 2. Anthropic");
    let rig = rig_with(on_second.clone());
    let o = offer(&rig).unwrap();
    let up = "\u{1b}[A";
    then(&rig, checks(vec![on_second, method(), AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [up, ENTER]);
}

#[test]
fn 登入失效_輸入框空的才有登入鈕_按了先打指令_核對後才按_enter() {
    let rig = rig_with(expired(""));
    let o = offer(&rig).unwrap();
    assert_eq!(labels(&o), vec![(1, "登入")]);
    assert!(sent(&rig).is_empty(), "取框不送任何鍵");
    then(&rig, [login_checks(expired("")), login_checks(expired("")), vec![expired("/login"), method()]].concat());
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), ["/login", ENTER]);
}

#[test]
fn 登入失效_輸入框有字就沒有鈕_也不會送出() {
    let rig = rig_with(expired("寫到一半的字"));
    assert!(offer(&rig).is_err(), "框裡有字：指令會黏在半句話後面");
    let rig = rig_with(expired(""));
    let o = offer(&rig).unwrap();
    *rig.runner.inner.screen.borrow_mut() = expired("寫到一半的字");
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 1).is_err());
    assert!(sent(&rig).is_empty());
}

#[test]
fn 登入失效_沒有輸入框的畫面不給鈕() {
    let bare = fixture("claude-login-expired.synthetic.txt");
    assert!(offer(&rig_with(bare)).is_err());
}

#[test]
fn 登入失效_打完指令對不上就不按_enter() {
    let rig = rig_with(expired(""));
    let o = offer(&rig).unwrap();
    then(&rig, [login_checks(expired("")), login_checks(expired(""))].concat());
    *rig.runner.inner.screen.borrow_mut() = expired("寫到一半的字");
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 1).unwrap_err().contains("沒有按 Enter"));
    assert_eq!(sent(&rig), ["/login"], "只有指令，沒有 Enter");
}

#[test]
fn 登入失效_送字前再查一次_畫面換了或輸入框有字就什麼都不送() {
    let rig = rig_with(expired(""));
    let o = offer(&rig).unwrap();
    then(&rig, [login_checks(expired("")), checks(vec![trust()])].concat());
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 1).unwrap_err().contains("畫面變了"));
    then(&rig, [login_checks(expired("")), login_checks(expired("寫到一半的字"))].concat());
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 1).is_err());
    assert!(sent(&rig).is_empty());
}

#[test]
fn 登入失效_按了之後看不出送出_回報而不是當成功() {
    let rig = rig_with(expired(""));
    let o = offer(&rig).unwrap();
    then(&rig, [login_checks(expired("")), login_checks(expired("")), vec![expired("/login")]].concat());
    *rig.runner.inner.screen.borrow_mut() = expired("/login");
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 1).unwrap_err().contains("看不出"));
}

#[test]
fn 已在名單的夥伴停在登入_不產生請求_夥伴代號那條也取不到框() {
    for screen in [expired(""), method()] {
        let rig = tagged_rig_with(screen);
        assert!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).is_err());
        assert!(sent(&rig).is_empty());
    }
    let notice = PartnerNotice { name: "小乙".into(), code: "login", partner_id: Some(code_of("小乙")) };
    assert!(askable(&[notice], &[]).is_empty(), "登入不進對話框與請求的名單");
}

#[test]
fn 守門_登入在能力閘門之前不進定時請求() {
    let perm = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("view/perm_remote.rs"));
    let tick = perm.split("pub async fn tick(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    for banned in ["window_phone", "askable_window_notices", "current_window_offers", "LOGIN_COMMAND", "login_command_send"] {
        assert!(!tick.contains(banned), "tick 不接 {banned}");
    }
    assert!(tick.contains("askable_partners") || perm.contains("askable_partners()"), "tick 只問夥伴代號那份名單");
    let phone = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/claude_screen/phone.rs"));
    assert!(phone.contains("pub const LOGIN_ASKABLE: bool = false;"));
    assert!(phone.contains("(LOGIN_ASKABLE && code == status_code(ClaudeScreenKind::Login))"), "登入進不進清單只有這一處決定");
}

#[test]
fn 對話框要問的視窗_只有沒進名單的三種() {
    let notice = |code, label: &str, id: Option<crate::partner::id::PartnerId>| PartnerNotice { name: label.into(), code, partner_id: id };
    let got = askable_windows(&[
        notice("trust", "甲", None),
        notice("login", "乙", None),
        notice("bypass_warning", "丙", None),
        notice("permission", "丁", None),
        notice("trust", "戊", Some(code_of("戊"))),
        notice("usage_menu", "己", None),
    ]);
    assert_eq!(got.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(), vec!["甲", "乙", "丙"]);
}

#[test]
fn 守門_登入只有本人按了才送_沒有別的入口() {
    let screen = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/screen_actions.rs")).replace("\r\n", "\n");
    let send = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/login_send.rs")).replace("\r\n", "\n");
    assert_eq!(screen.matches("self.login_command_send(").count(), 1, "只有選項送出那一處叫得到");
    let body = screen.split("fn phone_send_choice(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(body.contains("self.login_command_send("), "送登入指令在選項送出裡");
    assert_eq!(screen.matches("self.phone_send_choice(").count(), 2, "只有夥伴代號與視窗名兩條按了才送的入口");
    for f in ["fn phone_answer_with(", "fn window_phone_answer("] {
        let b = screen.split(f).nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(b.contains("hash") && b.contains("offer.hash != hash"), "{f} 先核對雜湊");
        assert!(b.contains("self.phone_send_choice("), "{f}");
    }
    assert_eq!(send.matches("send_input(").count(), 1, "只送一次固定指令");
    assert!(send.contains("send_input(&snap.window.sock, snap.pane_id, LOGIN_COMMAND, true)"));
    assert!(send.find("check()?").unwrap() < send.find("send_input(").unwrap(), "先重查再送字");
    assert!(send.find("login_typed").unwrap() < send.find("send_enter(").unwrap(), "核對輸入框內容才按 Enter");
    for banned in ["elog!", "println!", "eprintln!", "log_event", "ui_log", "format!(\"{", "http"] {
        assert!(!send.contains(banned), "登入送字的檔案不寫 log、不碰網址：{banned}");
    }
    for f in ["launch/term/watch.rs", "launch/term/notices.rs", "launch/term/peek.rs"] {
        let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source(f));
        assert!(!src.contains("login_command_send") && !src.contains("LOGIN_COMMAND"), "{f} 不能自己送登入");
    }
    let watch = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/watch.rs"));
    assert!(!watch.contains("window_phone_answer") && !watch.contains("phone_send_choice"), "巡檢只讀不答");
}

#[test]
fn 守門_沒有夥伴代號的取框與送字只有遠端請求那一支叫得到() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let (term_rs, term_dir, perm) = (root.join("launch/term.rs"), root.join("launch/term"), root.join("view/perm_remote.rs"));
    let mut files = Vec::new();
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }
    walk(&root, &mut files);
    assert!(files.contains(&perm));
    let tests = root.join("launch/term_window_ask_tests.rs");
    for f in files.iter().filter(|f| !f.starts_with(&term_dir) && **f != term_rs && **f != perm && **f != tests) {
        let text = std::fs::read_to_string(f).unwrap();
        for name in ["window_phone_offer", "window_phone_answer", "askable_window_notices", "login_command_send"] {
            assert!(!text.contains(name), "{} 不能叫 {name}", f.display());
        }
    }
}

#[test]
fn 實機_2_1_346_全新視窗_放登入鈕_送鍵只有_enter_不送數字也不送指令() {
    let rig = rig_with(real_method());
    let o = offer(&rig).unwrap();
    assert_eq!(labels(&o), vec![(1, "登入")]);
    then(&rig, checks(vec![real_method(), AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER]);
}

#[test]
fn 實機_2_1_346_游標在第二項_方向鍵回第一項再按_enter() {
    let on_second = real_method().replace("❯ 1. Claude", "  1. Claude").replace("  2. Anthropic", "❯ 2. Anthropic");
    let rig = rig_with(on_second.clone());
    let o = offer(&rig).unwrap();
    then(&rig, checks(vec![on_second, real_method(), AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), ["\u{1b}[A", ENTER]);
}

#[test]
fn 視窗名那條只收無代號的_claude_視窗() {
    let rig = rig_with(trust());
    assert!(offer(&rig).is_ok());
    let tagged = tagged_rig_with(trust());
    let err = offer(&tagged).unwrap_err();
    assert!(err.contains("夥伴代號"), "{err}");
    tagged.runner.inner.descendants.borrow_mut().push(SESSION_PID);
    assert!(tagged.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).is_ok(), "有代號的視窗走夥伴代號那一條");
    let hash = rig.svc.window_phone_offer("小乙").unwrap().hash;
    assert!(tagged.svc.window_phone_answer("小乙", &hash, 2).unwrap_err().contains("夥伴代號"));
    assert!(sent(&tagged).is_empty());
}

#[test]
fn 視窗名那條拒絕_codex_等其他引擎() {
    let rig = window_rig(trust(), "C:/bin/codex.exe", false);
    let err = offer(&rig).unwrap_err();
    assert!(err.contains("不是 Claude"), "{err}");
    let hash = rig_with(trust()).svc.window_phone_offer("小乙").unwrap().hash;
    assert!(rig.svc.window_phone_answer("小乙", &hash, 2).unwrap_err().contains("不是 Claude"));
    assert!(sent(&rig).is_empty());
}

#[test]
fn 視窗名那條同名兩扇照樣拒絕() {
    let rig = rig_with(trust());
    rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
    let err = offer(&rig).unwrap_err();
    assert!(err.contains("兩個同名"), "{err}");
}
