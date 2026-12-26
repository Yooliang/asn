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
    window_rig_in(mux_rig().0, screen, exe, tagged)
}

fn window_rig_in(rig: Rig, screen: String, exe: &str, tagged: bool) -> Rig {
    fix_nonce();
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
fn _7818_新版的信任資料夾按同意_游標到位才按_enter() {
    let (no, yes) = (fixture("../claude-2.1.358/trust-folder.txt"), fixture("../claude-2.1.358/trust-folder-yes.txt"));
    let rig = rig_with(no.clone());
    let o = offer(&rig).unwrap();
    assert_eq!(labels(&o), vec![(1, "No, exit"), (2, "Yes, I trust this folder")]);
    then(&rig, checks(vec![no, yes, AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 2), Ok(()));
    assert_eq!(sent(&rig), [DOWN, ENTER]);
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
fn _7993_第一次用_claude_兩頁各按一次繼續_都只按_enter() {
    let page = |file: &str| fixture(&format!("../claude-2.1.358/{file}.txt"));
    let (theme, notes, bypass) = (page("first-run-theme"), page("first-run-notes"), page("bypass-warning"));
    let rig = rig_with(theme.clone());
    let first = offer(&rig).unwrap();
    assert_eq!(labels(&first), vec![(1, "繼續")]);
    then(&rig, checks(vec![theme, notes.clone()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &first.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER]);
    then(&rig, vec![]);
    *rig.runner.inner.screen.borrow_mut() = notes.clone();
    assert!(rig.svc.window_phone_answer("小乙", &first.hash, 1).unwrap_err().contains("變了"), "舊的那一框不能按到下一頁");
    let second = offer(&rig).unwrap();
    assert!(second.hash != first.hash && second.text.contains("Security notes:"));
    then(&rig, checks(vec![notes, bypass]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &second.hash, 1), Ok(()));
    assert_eq!(sent(&rig), [ENTER, ENTER], "略過權限警告那頁不會跟著被按");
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
fn _7806_真畫面從頭走一次_淡色提示不擋_跳出指令清單照樣按_enter() {
    for from in ["", "wez-"] {
        let shot = |page: &str| fixture(&format!("../claude-2.1.358/{from}{page}.txt"));
        let (plain, boxed, typed) = (shot("login-expired"), shot("login-expired-box.ansi"), shot("login-typed.ansi"));
        let row = boxed.lines().position(|l| l.contains("\u{1b}[0;2mnce")).unwrap();
        let rig = rig_with(plain.clone());
        let list = rig.runner.inner.list_json.borrow().replace(&format!(r#""cursor_y":{}"#, input_row()), &format!(r#""cursor_y":{row}"#));
        *rig.runner.inner.list_json.borrow_mut() = list;
        let look = || vec![plain.clone(), plain.clone(), boxed.clone()];
        then(&rig, look());
        let o = offer(&rig).unwrap();
        assert_eq!(labels(&o), vec![(1, "登入")], "{from}");
        then(&rig, [look(), look(), vec![typed, method()]].concat());
        assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()), "{from}");
        assert_eq!(sent(&rig), ["/login", ENTER], "{from}");
    }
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
fn 已在名單的夥伴停在登入_本機對話框與遠端請求同一份名單() {
    for screen in [expired(""), method()] {
        let rig = tagged_rig_with(screen);
        rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).expect("夥伴代號那條也取得到登入框");
        assert!(o.is_login());
        assert_eq!(labels(&o), vec![(1, "登入")]);
        assert!(sent(&rig).is_empty(), "取框不送任何鍵");
    }
    let notice = PartnerNotice { name: "小乙".into(), code: "login", partner_id: Some(code_of("小乙")) };
    assert_eq!(askable(&[notice], &[]), vec![code_of("小乙")], "停在登入要在名單裡，對話框才有那顆登入鈕");
}

#[test]
fn 視窗與夥伴的框帶什麼種類_信任資料夾是視窗_登入是登入_夥伴的信任資料夾不帶() {
    use crate::perm_remote::{Entry, Origin};
    let launch = "0a1b2c3d-1111-4222-8333-444455556666".to_string();
    let win = |o: PhoneOffer| Entry { origin: Origin::Window { notice: PartnerNotice { name: "小乙".into(), code: "trust", partner_id: None }, launch_id: launch.clone() }, offer: o };
    let rig = rig_with(trust());
    let body = win(offer(&rig).unwrap()).body();
    assert_eq!((body["ask_kind"].as_str(), body["launch_id"].as_str()), (Some("window"), Some(launch.as_str())));
    assert_eq!(body["window_name"], "小乙");
    assert_eq!(body["options_full"].as_array().unwrap().len(), 2);
    for screen in [method(), real_method(), expired("")] {
        let rig = rig_with(screen);
        let e = win(offer(&rig).unwrap());
        assert_eq!(e.key(), "win:小乙");
        let body = e.body();
        assert_eq!(body["ask_kind"], "login");
        assert_eq!(body["options_full"], serde_json::json!([{ "n": 1, "label": "登入", "kind": "other" }]));
        assert_eq!(body["prompt_text"], "需要登入");
        let text = body.to_string();
        assert!(!text.contains("Console") && !text.contains("subscription") && !text.contains("http"), "{text}");
    }
    let rig = tagged_rig_with(trust());
    rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
    let partner = Entry { origin: Origin::Partner(code_of("小乙")), offer: rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap() };
    assert!(partner.body().get("ask_kind").is_none() && partner.body().get("launch_id").is_none(), "名單上的夥伴問信任資料夾照舊，不進能力閘門");
    assert_eq!(partner.key(), code_of("小乙").to_string());
    let rig = tagged_rig_with(expired(""));
    rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
    let login = Entry { origin: Origin::Partner(code_of("小乙")), offer: rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap() };
    assert_eq!(login.body()["ask_kind"], "login", "名單上的夥伴登入失效也要過能力閘門");
    assert!(login.body().get("launch_id").is_none());
}

#[test]
fn 守門_名單上的夥伴只用一份名單_進定時請求要過能力閘門() {
    let perm = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("view/perm_remote.rs"));
    let tick = perm.split("pub async fn tick(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    for need in ["current_offers(", "e.body()", "send_create(", "create_failed("] {
        assert!(tick.contains(need), "tick 要用 {need}");
    }
    let offers = perm.split("async fn current_offers(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(offers.contains("term::askable_partners()"), "夥伴那份和本機對話框用同一份名單");
    assert!(offers.contains("current_window_offers("));
    let windows = perm.split("pub async fn current_window_offers(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(windows.contains("window_launch::lookup("), "沒有開窗編號的視窗不傳");
    let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("view/ask_local.rs"));
    assert!(local.contains("askable_partners()"), "本機對話框也看那份名單");
    assert!(!local.contains("window_phone") && !local.contains("current_window_offers"), "本機對話框不接視窗名那條");
    let phone = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/claude_screen/phone.rs"));
    assert!(phone.contains("pub const LOGIN_ASKABLE: bool = true;"));
    assert_eq!(phone.matches("LOGIN_ASKABLE").count(), 2, "登入進不進清單只有這一處決定");
    assert!(phone.contains("(LOGIN_ASKABLE && code == status_code(ClaudeScreenKind::Login))"));
}

#[test]
fn 對話框要問的視窗_只有沒進名單的五種() {
    let notice = |code, label: &str, id: Option<crate::partner::id::PartnerId>| PartnerNotice { name: label.into(), code, partner_id: id };
    let got = askable_windows(&[
        notice("trust", "甲", None),
        notice("login", "乙", None),
        notice("bypass_warning", "丙", None),
        notice("permission", "丁", None),
        notice("trust", "戊", Some(code_of("戊"))),
        notice("usage_menu", "己", None),
        notice("first_run", "庚", None),
        notice("startup_ask", "辛", None),
    ]);
    assert_eq!(got.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(), vec!["甲", "乙", "丙", "庚", "辛"]);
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
    assert_eq!(send.matches("send_input(").count(), 2, "只有固定指令與授權碼兩處送字");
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
    let perm_code = root.join("view/perm_login_code.rs");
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
    let code_tests = [root.join("view/perm_login_code_tests.rs"), root.join("launch/term_window_startup_tests.rs"), root.join("launch/term_login_code_tests.rs")];
    for f in files.iter().filter(|f| !f.starts_with(&term_dir) && **f != term_rs && **f != perm && **f != perm_code && **f != tests && !code_tests.contains(f)) {
        let text = std::fs::read_to_string(f).unwrap();
        for name in ["window_phone_offer", "window_phone_answer", "askable_window_notices", "login_command_send", "window_login_url", "window_login_code_send"] {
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

#[test]
fn 視窗名那條取框與送字前都核對視窗的程序還在_不在了就不給框也不送() {
    let rig = window_rig_in(make(default_profiles(), vec![]), trust(), "C:/bin/claude.exe", false);
    let o = offer(&rig).expect("程序還在：取得到框");
    *rig.runner.inner.proc_dead.borrow_mut() = true;
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 2).unwrap_err().contains("已經結束"), "送字前核對");
    assert!(sent(&rig).is_empty());
    let rig = window_rig_in(make(default_profiles(), vec![]), trust(), "C:/bin/claude.exe", false);
    *rig.runner.inner.proc_dead.borrow_mut() = true;
    assert!(offer(&rig).unwrap_err().contains("已經結束"), "取框前核對");
}

#[test]
fn 視窗名那條程序編號被別的程序用掉_也不給框也不送() {
    let rig = window_rig_in(make(default_profiles(), vec![]), trust(), "C:/bin/claude.exe", false);
    let o = offer(&rig).unwrap();
    let pid = rig.svc.snapshot_p(&rig.svc.partner_term_id("小乙").unwrap(), true).unwrap().window.gui_pid;
    rig.runner.inner.pid_started.borrow_mut().insert(pid, vec![Some(9_999_999)]);
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 2).unwrap_err().contains("已經結束"));
    assert!(sent(&rig).is_empty());
}

#[test]
fn 登入送字那一步_兩次檢查之間換成另一種登入畫面_什麼都不送() {
    let rig = rig_with(expired(""));
    let o = offer(&rig).unwrap();
    then(&rig, [login_checks(expired("")), checks(vec![method()])].concat());
    assert!(rig.svc.window_phone_answer("小乙", &o.hash, 1).unwrap_err().contains("畫面變了"));
    assert!(sent(&rig).is_empty());
}

#[test]
fn 守門_登入送字前重核對雜湊_寫在送字之前() {
    let send = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/login_send.rs")).replace("\r\n", "\n");
    let guard = "phone_offer(&DisplayName::new(\"\"), &screen, prompt, Some(&now_snap.cwd)).hash != want";
    assert!(send.contains(guard), "送字前要拿現在的畫面重算雜湊、和按下去的那一份比");
    assert!(send.find(guard).unwrap() < send.find("send_input(").unwrap(), "先核對雜湊再送字");
    assert!(send.find(guard).unwrap() > send.find("check()?").unwrap(), "核對的是剛重查的畫面");
}

#[test]
fn 守門_視窗名那條取框與送字都經程序核對() {
    let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term/screen_actions.rs")).replace("\r\n", "\n");
    let body = src.split("pub(super) fn window_screen_checked(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(body.contains("self.verify_window(&snap)?"), "取框與送字重查都走這一支，核對視窗的程序");
    assert!(body.find("self.verify_window(").unwrap() < body.find("self.screen_of_live_window(").unwrap(), "先核對程序再讀畫面");
}

mod startup_ask { include!("term_window_startup_tests.rs"); }
