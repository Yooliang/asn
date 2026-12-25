use super::*;
use super::super::login::Ask;
use std::cell::{Cell, RefCell};

struct NoPhone;
impl Phone for NoPhone {
    fn ask_code(&self, _url: &str, _wait: Duration) -> Ask {
        Ask::TimedOut
    }
}

#[derive(Default)]
struct Calls {
    install: Cell<u32>,
    login: Cell<u32>,
}

fn run_full(existing: Existing, install: Result<&str, &str>, state: LoginState, login: Outcome) -> (Done, Vec<Event>, Calls) {
    run_full_path(existing, install, state, login, None)
}

fn run_full_path(existing: Existing, install: Result<&str, &str>, state: LoginState, login: Outcome, on_path: Option<String>) -> (Done, Vec<Event>, Calls) {
    run_full_cancel(existing, install, state, login, on_path, 0)
}

/// `cancel_at_poll`：第幾次問「有沒有取消」開始回 true（0＝從不取消）
fn run_full_cancel(existing: Existing, install: Result<&str, &str>, state: LoginState, login: Outcome, on_path: Option<String>, cancel_at_poll: u32) -> (Done, Vec<Event>, Calls) {
    let calls = Calls::default();
    let (cancel_at, polls) = (Cell::new(cancel_at_poll), Cell::new(0));
    let ev = RefCell::new(vec![]);
    let state = RefCell::new(Some(state));
    let login = RefCell::new(Some(login));
    let existing = RefCell::new(Some(existing));
    let steps = Steps {
        inspect: &|| existing.borrow_mut().take().unwrap(),
        install: &|| {
            calls.install.set(calls.install.get() + 1);
            install.map(|s| s.to_string()).map_err(|e| e.to_string())
        },
        state: &|| state.borrow_mut().take().unwrap(),
        cancelled: &|| cancel_at.get() != 0 && { let n = polls.get() + 1; polls.set(n); n >= cancel_at.get() },
        on_path: &|| on_path.clone(),
        login: &|_, rep| {
            calls.login.set(calls.login.get() + 1);
            rep(Step::UrlSent);
            login.borrow_mut().take().unwrap()
        },
        relogin_evidence: &|| {
            EVIDENCE_ASKED.with(|n| n.set(n.get() + 1));
            EVIDENCE.with(|e| e.get())
        },
    };
    let r = run_with(&steps, &NoPhone, &|e| ev.borrow_mut().push(e));
    (r, ev.into_inner(), calls)
}

fn run(existing: Existing, install: Result<&str, &str>, state: LoginState, login: Outcome) -> (Finish, Vec<Event>, Calls) {
    let (d, ev, c) = run_full(existing, install, state, login);
    (d.finish, ev, c)
}

#[test]
fn 壞掉重裝_事件和結果都帶原因_簽章不對和跑不起來說法不同() {
    let (d, ev, _) = run_full(Existing::Broken(BrokenKind::BadSignature, "簽署者不是 Anthropic".into()), Ok("2.1.309"), LoginState::Out, Outcome::Verified);
    assert_eq!(d.finish, Finish::Ready("2.1.309".into()));
    assert_eq!(d.replaced, Some(BrokenKind::BadSignature));
    assert!(ev.contains(&Event::Installing(Some(BrokenKind::BadSignature))), "{ev:?}");
    let before = Event::Installing(Some(BrokenKind::BadSignature)).to_json()["text"].as_str().unwrap().to_string();
    assert!(before == "這台電腦上的 Claude Code 看起來不是官方版本，將重新安裝", "{before}");
    let j = d.to_json();
    assert!(j["replaced"].as_str().unwrap().contains("可能被換過"), "{j}");
    assert_eq!(j["replaced_kind"], "bad_signature");
    assert!(!j.to_string().contains("Anthropic"), "細節（系統錯誤）不上畫面：{j}");

    let (d, ev, _) = run_full(Existing::Broken(BrokenKind::CannotRun, "逾時".into()), Ok("2.1.309"), LoginState::Out, Outcome::Verified);
    assert_eq!(d.replaced, Some(BrokenKind::CannotRun));
    assert!(ev.contains(&Event::Installing(Some(BrokenKind::CannotRun))));
    let j = d.to_json();
    assert!(j["replaced"].as_str().unwrap().contains("跑不起來") && !j["replaced"].as_str().unwrap().contains("被換過"), "{j}");
    assert_eq!(j["replaced_kind"], "cannot_run");
}

#[test]
fn 重裝失敗_說法要說沒裝成_那支程式還在原位() {
    let (d, _, _) = run_full(Existing::Broken(BrokenKind::BadSignature, "x".into()), Err("下載失敗"), LoginState::Out, Outcome::Verified);
    assert_eq!(d.finish, Finish::Failed("下載失敗".into()));
    assert_eq!(d.replaced, Some(BrokenKind::BadSignature));
    assert!(!d.installed);
    let t = d.to_json()["replaced"].as_str().unwrap().to_string();
    assert_eq!(t, "原本的 Claude Code 看起來不是官方版本，重新安裝失敗，那支程式還在原位，請先不要使用");
    assert!(!t.contains("才重新安裝的"), "沒裝成就不能說成已經處理好了");
    // 跑不起來的版本
    let (d, _, _) = run_full(Existing::Broken(BrokenKind::CannotRun, "x".into()), Err("下載失敗"), LoginState::Out, Outcome::Verified);
    assert!(d.to_json()["replaced"].as_str().unwrap().contains("重新安裝失敗"));
    // 裝成功但後面登入失敗：程式確實換掉了，用「才重新安裝的」
    let (d, _, _) = run_full(Existing::Broken(BrokenKind::BadSignature, "x".into()), Ok("2.1.309"), LoginState::Out, Outcome::Failed("x".into()));
    assert!(d.installed && d.to_json()["replaced"].as_str().unwrap().contains("才重新安裝的"));
}

#[test]
fn 回報到手機的欄位_成功失敗_重裝說明() {
    let (d, _, _) = run_full(Existing::Missing, Ok("2.1.309"), LoginState::Out, Outcome::Verified);
    let (ok, text, replaced) = d.report_fields();
    assert!(ok && text.contains("2.1.309") && replaced.is_none());
    let (d, _, _) = run_full(Existing::Broken(BrokenKind::BadSignature, "x".into()), Err("下載失敗"), LoginState::Out, Outcome::Verified);
    let (ok, text, replaced) = d.report_fields();
    assert!(!ok && text == "下載失敗");
    assert!(replaced.unwrap().contains("那支程式還在原位"));
}

#[test]
fn 取消_在每一步之間生效_取消後的步驟都不做() {
    // 第 1 次問（開始前）就取消：什麼都不做
    let (d, _, c) = run_full_cancel(Existing::Missing, Ok("1.0.0"), LoginState::Out, Outcome::Verified, None, 1);
    assert_eq!(d.finish, Finish::Cancelled);
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    // 第 2 次問（要安裝之前）取消：不安裝
    let (d, _, c) = run_full_cancel(Existing::Missing, Ok("1.0.0"), LoginState::Out, Outcome::Verified, None, 2);
    assert_eq!(d.finish, Finish::Cancelled);
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    // 第 3 次問（裝完、看登入狀態之前）取消：裝了，但不登入
    let (d, _, c) = run_full_cancel(Existing::Missing, Ok("1.0.0"), LoginState::Out, Outcome::Verified, None, 3);
    assert_eq!(d.finish, Finish::Cancelled);
    assert_eq!((c.install.get(), c.login.get()), (1, 0));
    // 已裝好的電腦，第 3 次問（要登入之前）取消：不登入
    let (d, _, c) = run_full_cancel(Existing::Healthy("1.0.0".into()), Err("x"), LoginState::Out, Outcome::Verified, None, 3);
    assert_eq!(d.finish, Finish::Cancelled);
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    assert_eq!(Finish::Cancelled.to_json()["cancelled"], true);
}

#[test]
fn path_上已有別的方式裝的_claude_不再裝一份_回請用終端機() {
    let (d, ev, c) = run_full_path(Existing::Missing, Err("不該安裝"), LoginState::Out, Outcome::Failed("不該登入".into()), Some("C:\\Users\\x\\AppData\\Roaming\\npm\\claude.cmd".into()));
    assert_eq!(d.finish, Finish::NeedTerminal("這台電腦已經用別的方式裝了 Claude Code，請在終端機登入".to_string()));
    let (_, text, _) = d.report_fields();
    assert!(!text.contains("npm") && !text.contains("Users") && !text.contains('\\'), "路徑不能進回報：{text}");
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    assert!(!ev.iter().any(|e| matches!(e, Event::Installing(_))));
    assert!(d.to_json()["terminal"] == true);
    // 原生位置有壞掉的 claude.exe：照舊重裝（不看 PATH）
    let (d, _, c) = run_full_path(Existing::Broken(BrokenKind::CannotRun, "x".into()), Ok("2.1.309"), LoginState::Out, Outcome::Verified, Some("C:\\x\\claude.cmd".into()));
    assert_eq!(c.install.get(), 1);
    assert_eq!(d.finish, Finish::Ready("2.1.309".into()));
    // PATH 上沒有：照舊安裝
    let (_, _, c) = run_full_path(Existing::Missing, Ok("2.1.309"), LoginState::Out, Outcome::Verified, None);
    assert_eq!(c.install.get(), 1);
}

#[test]
fn 沒壞就沒有重裝原因() {
    for e in [Existing::Missing, Existing::Healthy("1.0.0".into())] {
        let (d, ev, _) = run_full(e, Ok("1.0.0"), LoginState::In, Outcome::Verified);
        assert_eq!(d.replaced, None);
        assert!(d.to_json().get("replaced").is_none());
        assert!(!ev.iter().any(|x| matches!(x, Event::Installing(Some(_)))));
    }
}

#[test]
fn 新電腦_裝好又登入成功_依序回報() {
    let (r, ev, c) = run(Existing::Missing, Ok("2.1.309"), LoginState::Out, Outcome::Verified);
    assert_eq!(r, Finish::Ready("2.1.309".into()));
    assert_eq!((c.install.get(), c.login.get()), (1, 1));
    assert_eq!(ev, vec![Event::Checking, Event::Installing(None), Event::Installed("2.1.309".into()), Event::Login(Step::UrlSent)]);
}

thread_local! {
    /// 假的「本機失效證據」（#1512 C）：每個測試自己設；預設沒有
    static EVIDENCE: Cell<Option<&'static str>> = const { Cell::new(None) };
    static EVIDENCE_ASKED: Cell<u32> = const { Cell::new(0) };
}

fn with_evidence<T>(e: Option<&'static str>, f: impl FnOnce() -> T) -> (T, u32) {
    EVIDENCE.with(|c| c.set(e));
    EVIDENCE_ASKED.with(|n| n.set(0));
    let r = f();
    let asked = EVIDENCE_ASKED.with(|n| n.get());
    EVIDENCE.with(|c| c.set(None));
    (r, asked)
}

#[test]
fn 已登入但本機有失效證據_照樣用手機重新登入_不重裝() {
    let ((r, _, c), asked) = with_evidence(Some("對話紀錄判定登入失效"), || run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::In, Outcome::Verified));
    assert_eq!(r, Finish::Ready("2.1.316".into()));
    assert_eq!((c.install.get(), c.login.get()), (0, 1), "只登入、不安裝");
    assert_eq!(asked, 1);
    // 重新登入沒成功：照實回報，不說已經好了
    let ((r, _, _), _) = with_evidence(Some("夥伴視窗的畫面要求重新登入"), || run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::In, Outcome::TimedOut));
    assert_eq!(r, Finish::TimedOut);
}

#[test]
fn 已登入而本機沒有失效證據_照舊什麼都不動() {
    let ((r, _, c), asked) = with_evidence(None, || run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::In, Outcome::Failed("不該登入".into())));
    assert_eq!(r, Finish::AlreadyReady("2.1.316".into()));
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    assert_eq!(asked, 1, "已登入時才問證據");
}

#[test]
fn 沒登入或看不出登入狀態時_不問證據_照原本的規則() {
    let ((_, _, c), asked) = with_evidence(Some("x"), || run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::Out, Outcome::Verified));
    assert_eq!((c.login.get(), asked), (1, 0), "沒登入本來就登入，不用證據");
    let ((r, _, c), asked) = with_evidence(Some("x"), || run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::Unknown("讀不到".into()), Outcome::Verified));
    assert!(matches!(r, Finish::Failed(_)), "看不出登入狀態：就算有證據也不登入（不蓋掉現有的登入）");
    assert_eq!((c.login.get(), asked), (0, 0));
}

#[test]
fn 已裝好又已登入_安裝和登入都不能被呼叫() {
    let (r, ev, c) = run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::In, Outcome::Failed("不該登入".into()));
    assert_eq!(r, Finish::AlreadyReady("2.1.316".into()), "版本用現有的，不比頻道版本");
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    assert!(!ev.contains(&Event::Installing(None)));
}

#[test]
fn 剛裝完才發現已登入_不說沒有重新安裝_沿用現有登入() {
    for existing in [Existing::Missing, Existing::Broken(BrokenKind::BadSignature, "簽章不對".into())] {
        let (r, _, c) = run(existing, Ok("2.1.309"), LoginState::In, Outcome::Failed("不該登入".into()));
        assert_eq!(r, Finish::InstalledKeptLogin("2.1.309".into()));
        assert_eq!((c.install.get(), c.login.get()), (1, 0), "裝了、沒登入");
        let j = r.to_json();
        assert_eq!(j["ok"], true);
        assert!(j["text"].as_str().unwrap().contains("已安裝") && !j["text"].as_str().unwrap().contains("沒有重新安裝"), "{j}");
        assert!(j.get("already").is_none(), "不能標成本來就好");
    }
    // 本來就好才是「什麼都沒動」
    let j = Finish::AlreadyReady("2.1.309".into()).to_json();
    assert!(j["text"].as_str().unwrap().contains("沒有重新安裝"));
}

#[test]
fn 已裝好但沒登入_只登入不重裝() {
    let (r, _, c) = run(Existing::Healthy("2.1.316".into()), Err("不該安裝"), LoginState::Out, Outcome::Verified);
    assert_eq!(r, Finish::Ready("2.1.316".into()));
    assert_eq!((c.install.get(), c.login.get()), (0, 1));
}

#[test]
fn 裝壞了才重裝() {
    let (r, _, c) = run(Existing::Broken(BrokenKind::BadSignature, "簽章不對".into()), Ok("2.1.309"), LoginState::Out, Outcome::Verified);
    assert_eq!(r, Finish::Ready("2.1.309".into()));
    assert_eq!(c.install.get(), 1);
}

#[test]
fn 看不出登入狀態_停下來回報_不登入() {
    let (r, _, c) = run(Existing::Healthy("2.1.316".into()), Err("x"), LoginState::Unknown("輸出看不懂".into()), Outcome::Verified);
    assert!(matches!(&r, Finish::Failed(e) if e.contains("輸出看不懂") && e.contains("沒有繼續")), "{r:?}");
    assert_eq!((c.install.get(), c.login.get()), (0, 0), "不確定就一個都不動");
}

#[test]
fn 安裝失敗_不看登入_不開始登入() {
    let (r, ev, c) = run(Existing::Missing, Err("雜湊不符"), LoginState::Out, Outcome::Verified);
    assert_eq!(r, Finish::Failed("雜湊不符".into()));
    assert_eq!(c.login.get(), 0);
    assert_eq!(ev, vec![Event::Checking, Event::Installing(None)]);
}

#[test]
fn 登入的各種結果_原樣對應() {
    let go = |o| run(Existing::Healthy("1.0.0".into()), Err("x"), LoginState::Out, o).0;
    assert_eq!(go(Outcome::Declined), Finish::Declined);
    assert_eq!(go(Outcome::TimedOut), Finish::TimedOut);
    assert_eq!(go(Outcome::NeedTerminal("t".into())), Finish::NeedTerminal("t".into()));
    assert_eq!(go(Outcome::Failed("x".into())), Finish::Failed("x".into()));
}

#[test]
fn 回報文字固定_不帶網址與授權碼() {
    for e in [Event::Checking, Event::Installing(None), Event::Installed("2.1.309".into()), Event::Login(Step::WaitingUrl), Event::Login(Step::UrlSent), Event::Login(Step::CodeSent), Event::Login(Step::CodeIncomplete), Event::Login(Step::Checking)] {
        let t = e.to_json().to_string();
        assert!(!t.contains("http"), "{t}");
    }
    assert_eq!(Finish::Ready("2.1.309".into()).to_json()["ok"], true);
    assert_eq!(Finish::AlreadyReady("2.1.309".into()).to_json()["already"], true);
    assert!(!Event::Installed("2.1.309".into()).to_json()["text"].as_str().unwrap().contains("登入"), "已就緒的文字不提登入");
    assert_eq!(Finish::Declined.to_json()["ok"], false);
}

/// 重新登入（#1592）的假流程：安裝動作一被呼叫就記一次（而且一律回錯），登入動作也記一次
fn run_relogin(existing: Existing, state: LoginState, login: Outcome, on_path: Option<String>) -> (Done, Vec<Event>, Calls) {
    let calls = Calls::default();
    let ev = RefCell::new(vec![]);
    let state = RefCell::new(Some(state));
    let login = RefCell::new(Some(login));
    let existing = RefCell::new(Some(existing));
    let steps = Steps {
        inspect: &|| existing.borrow_mut().take().unwrap(),
        install: &|| {
            calls.install.set(calls.install.get() + 1);
            Err("不該安裝".to_string())
        },
        state: &|| state.borrow_mut().take().unwrap(),
        cancelled: &|| false,
        on_path: &|| on_path.clone(),
        login: &|_, rep| {
            calls.login.set(calls.login.get() + 1);
            rep(Step::UrlSent);
            login.borrow_mut().take().unwrap()
        },
        relogin_evidence: &|| {
            EVIDENCE_ASKED.with(|n| n.set(n.get() + 1));
            EVIDENCE.with(|e| e.get())
        },
    };
    let r = run_relogin_with(&steps, &NoPhone, &|e| ev.borrow_mut().push(e));
    (r, ev.into_inner(), calls)
}

#[test]
fn 重新登入_沒裝好一律擋下_不安裝也不登入() {
    let ((d, ev, c), asked) = with_evidence(Some("x"), || run_relogin(Existing::Missing, LoginState::Out, Outcome::Verified, None));
    assert_eq!(d.finish, Finish::Failed(REFUSE_NOT_INSTALLED.to_string()));
    assert!(!d.installed && d.replaced.is_none());
    assert_eq!((c.install.get(), c.login.get(), asked), (0, 0, 0));
    assert!(!ev.contains(&Event::Installing(None)));
    assert!(REFUSE_NOT_INSTALLED.contains("這台電腦還沒安裝 Claude Code") && REFUSE_NOT_INSTALLED.contains("允許從手機安裝並登入"));
    // 壞掉的也不重裝
    let ((d, _, c), _) = with_evidence(Some("x"), || run_relogin(Existing::Broken(BrokenKind::BadSignature, "x".into()), LoginState::Out, Outcome::Verified, None));
    assert_eq!(d.finish, Finish::Failed(REFUSE_BROKEN.to_string()));
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    assert!(d.replaced.is_none(), "沒有重裝，就不能有重裝說明");
    // PATH 上有別的方式裝的：請本人在終端機處理，不動
    let ((d, _, c), _) = with_evidence(None, || run_relogin(Existing::Missing, LoginState::Out, Outcome::Verified, Some("C:/x/claude.exe".into())));
    assert!(matches!(d.finish, Finish::NeedTerminal(_)));
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    assert!(!d.to_json().to_string().contains("C:/x"), "路徑不回報");
}

#[test]
fn 重新登入_登入正常而且沒有失效證據_回登入正常_什麼都不動() {
    let ((d, _, c), asked) = with_evidence(None, || run_relogin(Existing::Healthy("2.1.316".into()), LoginState::In, Outcome::Failed("不該登入".into()), None));
    assert_eq!(d.finish, Finish::LoginHealthy);
    assert_eq!((c.install.get(), c.login.get(), asked), (0, 0, 1));
    let (ok, text, replaced) = d.report_fields();
    assert!(ok && replaced.is_none());
    assert_eq!(text, "這台電腦的 Claude 目前已經授權，不需要再授權");
}

#[test]
fn 重新登入_有失效證據或沒登入_才用手機登入_而且不安裝() {
    let ((d, _, c), asked) = with_evidence(Some("對話紀錄判定登入失效"), || run_relogin(Existing::Healthy("2.1.316".into()), LoginState::In, Outcome::Verified, None));
    assert_eq!(d.finish, Finish::Relogged("2.1.316".into()));
    assert_eq!((c.install.get(), c.login.get(), asked), (0, 1, 1));
    assert_eq!(d.report_fields().1, "Claude Code 2.1.316 已重新登入", "沒有安裝，不能說安裝了");
    let ((d, _, c), asked) = with_evidence(None, || run_relogin(Existing::Healthy("2.1.316".into()), LoginState::Out, Outcome::Verified, None));
    assert_eq!(d.finish, Finish::Relogged("2.1.316".into()));
    assert_eq!((c.install.get(), c.login.get(), asked), (0, 1, 0), "沒登入不用問證據");
    let ((d, _, c), _) = with_evidence(Some("x"), || run_relogin(Existing::Healthy("2.1.316".into()), LoginState::In, Outcome::TimedOut, None));
    assert_eq!(d.finish, Finish::TimedOut, "沒成功就照實回報");
    assert_eq!(c.install.get(), 0);
}

#[cfg(unix)]
#[test]
fn _7701_不能用的那支_不拿來登入也不重裝_寫出原因() {
    let refused = || Existing::Refused("請在這台電腦的終端機登入", "細節".into());
    let ((d, _, c), _) = with_evidence(Some("x"), || run_relogin(refused(), LoginState::Out, Outcome::Verified, None));
    assert_eq!(d.finish, Finish::NeedTerminal("請在這台電腦的終端機登入".into()));
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
    let (d, _, c) = run_full(refused(), Ok("x"), LoginState::Out, Outcome::Verified);
    assert_eq!(d.finish, Finish::NeedTerminal("請在這台電腦的終端機登入".into()));
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
}

#[test]
fn 重新登入_看不出登入狀態就停下來_不蓋掉現有的登入() {
    let ((d, _, c), _) = with_evidence(Some("x"), || run_relogin(Existing::Healthy("2.1.316".into()), LoginState::Unknown("讀不到".into()), Outcome::Verified, None));
    assert!(matches!(d.finish, Finish::Failed(_)));
    assert_eq!((c.install.get(), c.login.get()), (0, 0));
}

#[test]
fn 重新登入_結果類別是固定詞_不帶版本與路徑() {
    for (f, want) in [
        (Finish::LoginHealthy, "登入正常"), (Finish::AlreadyReady("2.1.316".into()), "登入正常"), (Finish::Ready("2.1.316".into()), "已重新登入"), (Finish::Relogged("2.1.316".into()), "已重新登入"),
        (Finish::Failed("C:/x 失敗".into()), "失敗"), (Finish::TimedOut, "逾時"), (Finish::Declined, "手機拒絕"), (Finish::Cancelled, "已取消"),
        (Finish::NeedTerminal("C:/x".into()), "需在終端機處理"), (Finish::InstalledKeptLogin("2.1.316".into()), "沿用現有登入"),
    ] {
        assert_eq!(f.tag(), want);
        assert!(!f.tag().contains("C:/") && !f.tag().contains("2.1.316"));
    }
    let j = Finish::LoginHealthy.to_json();
    assert_eq!((j["ok"].as_bool(), j["healthy"].as_bool()), (Some(true), Some(true)));
}

/// 重新登入的流程與入口，原始碼裡不能出現呼叫安裝或下載的地方
#[test]
fn 守門_重新登入的流程不呼叫安裝() {
    let src = include_str!("../setup.rs").replace("\r\n", "\n");
    let body = &crate::settings::src_scan::prod_source(src);
    let run = &body[body.find("pub fn run_relogin_with").unwrap()..];
    let run = &run[..run.find("\n}\n").unwrap()];
    let start = &body[body.find("pub fn start_claude_relogin").unwrap()..];
    let start = &start[..start.find("\n}\n").unwrap()];
    // 兩個入口共用同一支骨架（spawn_round）：骨架也不准出現安裝的字眼，要不要安裝只看入口交進去的那一份
    let skeleton = &body[body.find("fn spawn_round").unwrap()..];
    let skeleton = &skeleton[..skeleton.find("\n}\n").unwrap()];
    for part in [run, start, skeleton] {
        for bad in ["(s.install)", "install_here", "download", "Installing("] {
            assert!(!part.contains(bad), "{bad}");
        }
    }
    assert!(start.contains("Err(\"重新登入不會安裝任何東西\""), "入口給的安裝動作一律回錯");
    assert!(start.contains("flow: run_relogin_with") && !start.contains("run_with"), "入口只走重新登入的流程，不走安裝並登入的流程");
    assert!(start.contains("spawn_round(") && !start.contains("std::thread"), "入口只能經共用骨架開執行緒，不自己開");
    assert!(skeleton.contains("Busy::take(&BUSY)?") && skeleton.find("Busy::take(&BUSY)?") < skeleton.find("std::thread::Builder::new()"), "先取鎖再開執行緒");
    assert_eq!(body.matches("std::thread::Builder::new()").count(), 1, "整支檔只有骨架開執行緒，沒有繞過取鎖的入口");
}

#[test]
fn 同時只允許一個_第二次直接回錯_放掉後可再取() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    let first = Busy::take(&FLAG).unwrap();
    assert!(Busy::take(&FLAG).unwrap_err().contains("已經有一個"));
    assert!(FLAG.load(Ordering::SeqCst), "第二次失敗不能把別人的鎖放掉");
    drop(first);
    assert!(Busy::take(&FLAG).is_ok());
}

/// 登入要等後台（rt::block_on），從非同步工作執行緒直接呼叫會 panic；入口一律開獨立執行緒，而且鎖在開執行緒之前就取
#[test]
fn 守門_入口在獨立執行緒裡跑_鎖在開執行緒之前() {
    let src = include_str!("../setup.rs").replace("\r\n", "\n");
    let body = &crate::settings::src_scan::prod_source(src);
    let at = body.find("fn spawn_round").unwrap();
    let (take, spawn) = (body[at..].find("Busy::take(&BUSY)?").unwrap(), body[at..].find("std::thread::Builder::new()").unwrap());
    assert!(take < spawn, "要先取鎖、再開執行緒，第二次按才不會送出假的結束事件");
    for entry in ["pub fn start_claude(", "pub fn start_claude_relogin("] {
        let e = &body[body.find(entry).unwrap()..];
        assert!(e[..e.find("\n}\n").unwrap()].contains("spawn_round("), "{entry} 要走共用骨架（鎖與執行緒都在骨架裡）");
    }
}

#[test]
fn _7691_重新登入送到手機的用途是重新登入_新電腦的是新電腦() {
    let src = include_str!("../setup.rs").replace("\r\n", "\n");
    let body = &crate::settings::src_scan::prod_source(&src);
    let round = |entry: &str| body.split(entry).nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(round("pub fn start_claude_relogin(").contains("purpose: PURPOSE_RELOGIN,"));
    assert!(round("pub fn start_claude(").contains("purpose: PURPOSE,"));
    assert!(round("fn spawn_round(").contains("SecretPhone { purpose: round.purpose,"));
}
