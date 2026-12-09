//! #3238：現有的 claude 跑 `--version` 結束了，輸出卻沒讀完（它留下的背景程序握著輸出管線，#3236 之後最多多等 1 秒就放手）時，
//! 不能當成「跑不起來」而重裝使用者好好的安裝；要停下來講「暫時無法確認」。
//! 真的子程序（.cmd／sh 腳本）、真的 `inspect`，只有簽章與下載是假的。
use super::super::authenticode::SignatureCheck;
use super::super::claude_install::{inspect, EXPECTED_SIGNER};
use super::super::login::Ask;
use super::super::net::Fetch;
use super::super::verified_install::{Deps, Exec, RealExec, VersionProbe};
use super::*;
use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// 畫面上的固定句子，不講「跑不起來」「壞了」，也不帶路徑與系統錯誤
const UNKNOWN: &str = "暫時無法確認這台電腦上的 Claude Code，請稍後再試";

struct NoPhone;
impl Phone for NoPhone {
    fn ask_code(&self, _url: &str, _wait: Duration) -> Ask {
        Ask::TimedOut
    }
}
struct SigOk;
impl SignatureCheck for SigOk {
    fn signer(&self, _p: &Path) -> Result<String, String> {
        Ok(EXPECTED_SIGNER.to_string())
    }
}
struct NoNet;
impl Fetch for NoNet {
    fn get_text(&self, _u: &str, _m: u64) -> Result<String, String> {
        panic!("檢查現況不能上網")
    }
    fn download(&self, _u: &str, _o: &mut dyn std::io::Write, _m: u64) -> Result<u64, String> {
        panic!("檢查現況不能上網")
    }
}

#[derive(Default)]
struct Calls {
    install: Cell<u32>,
    state: Cell<u32>,
    login: Cell<u32>,
}

/// 真的 `inspect`：簽章當作對、不上網，`--version` 真的去跑 `exe`
fn real_inspect(exe: &Path) -> Existing {
    inspect(&Deps { fetch: &NoNet, sig: &SigOk, exec: &RealExec }, exe)
}

/// 沒登入、裝得起來的假流程，記下各步驟被叫了幾次；`flow` 拿到 Steps 跑 `run_with` 或 `run_relogin_with`
fn with_steps(inspect: &dyn Fn() -> Existing, flow: impl FnOnce(&Steps) -> Done) -> (Done, Calls) {
    let calls = Calls::default();
    let steps = Steps {
        inspect,
        install: &|| {
            calls.install.set(calls.install.get() + 1);
            Ok("2.1.309".to_string())
        },
        state: &|| {
            calls.state.set(calls.state.get() + 1);
            LoginState::Out
        },
        cancelled: &|| false,
        on_path: &|| None,
        login: &|_, _| {
            calls.login.set(calls.login.get() + 1);
            Outcome::Verified
        },
        relogin_evidence: &|| None,
    };
    let done = flow(&steps);
    (done, calls)
}

fn write_script(dir: &Path, file_stem: &str, body_win: &str, body_unix: &str) -> PathBuf {
    let p = dir.join(if cfg!(windows) { format!("{file_stem}.cmd") } else { file_stem.to_string() });
    if cfg!(windows) {
        std::fs::write(&p, format!("@echo off\r\n{body_win}\r\n")).unwrap();
    } else {
        std::fs::write(&p, format!("#!/bin/sh\n{body_unix}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    p
}

/// 印出版本、結束碼 0，但留下一個握著輸出管線的背景程序（睡 8 秒）
fn held_version(dir: &Path) -> PathBuf {
    write_script(dir, "claude-held", "start /b ping -n 9 127.0.0.1\r\necho 2.1.309 (Claude Code)\r\nexit /b 0", "sleep 8 &\necho '2.1.309 (Claude Code)'\nexit 0")
}

fn plain_version(dir: &Path, out: &str) -> PathBuf {
    write_script(dir, "claude-plain", &format!("echo {out}\r\nexit /b 0"), &format!("echo '{out}'\nexit 0"))
}

fn run(exe: &Path, relogin: bool) -> (Done, Calls, Duration) {
    let t = Instant::now();
    let (done, calls) = with_steps(&|| real_inspect(exe), |s| if relogin { run_relogin_with(s, &NoPhone, &|_| {}) } else { run_with(s, &NoPhone, &|_| {}) });
    (done, calls, t.elapsed())
}

#[test]
fn 版本指令結束後管線被背景程序握著_安裝並登入不重裝_講暫時無法確認() {
    let dir = tempfile::tempdir().unwrap();
    let (done, calls, took) = run(&held_version(dir.path()), false);
    assert_eq!(done.finish, Finish::Failed(UNKNOWN.to_string()), "{:?}", done.finish);
    assert_eq!(done.replaced, None, "沒有重裝，不能說重裝過");
    assert!(!done.installed);
    assert_eq!(calls.install.get(), 0, "輸出沒讀完不能當成跑不起來而重裝使用者好好的安裝");
    assert_eq!((calls.state.get(), calls.login.get()), (0, 0), "停下來就是停下來，不往下登入");
    assert!(!done.to_json().to_string().contains("跑不起來"), "{}", done.to_json());
    assert!(took < Duration::from_secs(20), "不能無限等：{took:?}");
}

#[test]
fn 版本指令結束後管線被背景程序握著_重新登入也停下來_講同一句() {
    let dir = tempfile::tempdir().unwrap();
    let (done, calls, _) = run(&held_version(dir.path()), true);
    assert_eq!(done.finish, Finish::Failed(UNKNOWN.to_string()), "不是「看起來壞了」那一句：{:?}", done.finish);
    assert_eq!((calls.install.get(), calls.state.get(), calls.login.get()), (0, 0, 0));
}

#[test]
fn 版本指令正常結束_照常認得版本_不重裝() {
    let dir = tempfile::tempdir().unwrap();
    let exe = plain_version(dir.path(), "2.1.309 (Claude Code)");
    assert_eq!(real_inspect(&exe), Existing::Healthy("2.1.309".to_string()));
    let (done, calls, _) = run(&exe, false);
    assert_eq!(done.finish, Finish::Ready("2.1.309".to_string()));
    assert_eq!(calls.install.get(), 0, "好好的安裝不重裝");
}

#[test]
fn 版本輸出看不懂_照舊當壞掉重裝() {
    let dir = tempfile::tempdir().unwrap();
    let exe = plain_version(dir.path(), "not-a-version");
    assert!(matches!(real_inspect(&exe), Existing::Broken(BrokenKind::CannotRun, _)), "{:?}", real_inspect(&exe));
    let (done, calls, _) = run(&exe, false);
    assert_eq!(done.replaced, Some(BrokenKind::CannotRun));
    assert_eq!(calls.install.get(), 1, "真的看不懂版本，這部分行為不變：重裝");
}

/// 只回固定的 `--version` 結果的假執行（不起任何程序）
struct FakeVer(fn() -> VersionProbe);
impl Exec for FakeVer {
    fn run_installer(&self, _e: &Path, _a: &[&str], _c: &Path, _t: Duration) -> Result<i32, String> {
        panic!("檢查現況不能執行安裝程式")
    }
    fn version_output(&self, _e: &Path, _t: Duration) -> Result<String, String> {
        panic!("檢查現況要走 version_probe，才分得出沒讀完")
    }
    fn version_probe(&self, _e: &Path, _t: Duration) -> VersionProbe {
        (self.0)()
    }
}

#[test]
fn inspect_把沒讀完分給無法確認_不分給跑不起來() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("claude.exe");
    std::fs::write(&exe, b"MZ").unwrap();
    let look = |p: fn() -> VersionProbe| inspect(&Deps { fetch: &NoNet, sig: &SigOk, exec: &FakeVer(p) }, &exe);
    assert!(matches!(look(|| VersionProbe::Incomplete), Existing::Unknown(_)));
    assert_eq!(look(|| VersionProbe::Output("2.1.316 (Claude Code)".into())), Existing::Healthy("2.1.316".into()));
    // 讀完了、真的是空的或看不懂，仍是跑不起來；起不來、逾時也是
    assert!(matches!(look(|| VersionProbe::Output(String::new())), Existing::Broken(BrokenKind::CannotRun, _)));
    assert!(matches!(look(|| VersionProbe::Failed("逾時".into())), Existing::Broken(BrokenKind::CannotRun, _)));
}

#[test]
fn 沒另外實作版本探測的執行_結果就是版本輸出() {
    struct OnlyOutput(Result<&'static str, &'static str>);
    impl Exec for OnlyOutput {
        fn run_installer(&self, _e: &Path, _a: &[&str], _c: &Path, _t: Duration) -> Result<i32, String> {
            panic!("不該執行安裝程式")
        }
        fn version_output(&self, _e: &Path, _t: Duration) -> Result<String, String> {
            self.0.map(String::from).map_err(String::from)
        }
    }
    let p = |r| OnlyOutput(r).version_probe(Path::new("x"), Duration::from_secs(1));
    assert_eq!(p(Ok("2.1.309")), VersionProbe::Output("2.1.309".into()));
    assert_eq!(p(Err("跑不起來")), VersionProbe::Failed("跑不起來".into()));
}

#[test]
fn 無法確認的細節只進_log_不上畫面() {
    let secret = "C:/Users/someone/.local/bin/claude.exe 的 --version 沒讀完";
    for relogin in [false, true] {
        let (done, calls) = with_steps(&|| Existing::Unknown(secret.to_string()), |s| if relogin { run_relogin_with(s, &NoPhone, &|_| {}) } else { run_with(s, &NoPhone, &|_| {}) });
        assert_eq!(done.finish, Finish::Failed(UNKNOWN.to_string()));
        assert!(!done.to_json().to_string().contains("someone"), "路徑不上畫面：{}", done.to_json());
        assert_eq!((calls.install.get(), calls.state.get(), calls.login.get()), (0, 0, 0));
    }
}

#[test]
fn 真的跑不起來_照舊當壞掉重裝() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("claude.exe");
    std::fs::write(&exe, b"MZ not a program").unwrap();   // 有檔案、簽章當作對，但根本不是能執行的程式
    assert!(matches!(real_inspect(&exe), Existing::Broken(BrokenKind::CannotRun, _)), "{:?}", real_inspect(&exe));
    let (done, calls, _) = run(&exe, false);
    assert_eq!(done.replaced, Some(BrokenKind::CannotRun));
    assert_eq!(calls.install.get(), 1);
}
