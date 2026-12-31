//! 無視窗版回報「這台使用中與帳號庫裡的 Claude 帳號」（#2856、#3166），並接手機或別台送來的切換指令（#3166）。
//!
//! 電腦版靠 setup.rs 的背景迴圈定期呼叫 `acct_remote::report`；無視窗版沒有 Tauri，那個迴圈不會跑，
//! 後台就沒有這台的帳號名冊，桌面版看這台夥伴的額度列只能寫「帳號不明」。這裡補上同一條路：
//! - 讀帳號：沿用 `claude_login::read_login`（只取 `.claude.json` 的 `oauthAccount.emailAddress`，不開權杖檔），位置規則同電腦版（CLAUDE_CONFIG_DIR 優先）。
//! - 組內容：沿用 `acct_remote::build_report`，放帳號庫裡的帳號（`claude_accounts::local_list`，只有 email、方案、使用中）；
//!   庫裡沒有、但這台確實登入著的那一個也放進去（標使用中）。沒有任何權杖、帳號編號。
//! - 切換指令：沿用 `acct_remote::run_incoming`（和電腦版同一個迴圈）。沒有畫面可以按確認：本人簽章且免確認的照常切，要確認的當場回報失敗，不自動放行。
//! - 送出與失敗記錄：沿用 `acct_remote::report`、`ReportLog`。
//! 沒登入或讀不到：送空名單（電腦版帳號庫是空的時候也是送空名單），額度列維持「帳號不明」，讀不到的原因寫進 bridge.log。
use crate::bridge::core::BridgeLog;
use crate::claude_accounts::{self, AccountInfo, Sub};
use crate::claude_login::{self, Login};
use crate::relay::Relay;
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// 讀這台目前登入的 Claude 帳號（`home` 與 `cfg_env` 由呼叫端給，測試指到暫存資料夾）
pub fn read_in(home: &Path, cfg_env: Option<OsString>) -> Login {
    claude_login::read_login_retry(&claude_login::live_json_path(home, cfg_env), Duration::from_millis(150))
}

pub fn live_login_paths() -> (std::path::PathBuf, Option<OsString>) {
    (claude_accounts::claude_home(), std::env::var_os("CLAUDE_CONFIG_DIR"))
}

/// 要回報的帳號清單：帳號庫的清單，加上這台目前登入、但還不在庫裡的那一個（標使用中）；庫裡已有的以庫為準，只確保它標了使用中。
/// 沒登入或讀不到：只有庫裡的清單（沒有人標使用中）
pub fn accounts_with_library(login: &Login, library: Vec<AccountInfo>) -> Vec<AccountInfo> {
    let mut out = library;
    if let Login::In(email) = login {
        out.iter_mut().for_each(|a| a.current = a.email == *email);
        if !out.iter().any(|a| a.current) {
            out.extend(accounts_of(login));
        }
    }
    out
}

/// 目前登入的那一個（使用中）；沒登入或讀不到就是空的
pub fn accounts_of(login: &Login) -> Vec<AccountInfo> {
    match login {
        Login::In(email) => vec![AccountInfo { email: email.clone(), current: true, ..Default::default() }],
        Login::NotLoggedIn | Login::Unreadable(_) => vec![],
    }
}

pub fn unreadable_line(login: &Login) -> Option<String> {
    match login {
        Login::Unreadable(why) => Some(format!("讀不到這台的 Claude 登入，這次回報不標使用中的帳號，額度列會寫帳號不明（{why}）")),
        Login::In(_) | Login::NotLoggedIn => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Setup {
    Windows,
    ListenOnly,
}

impl Setup {
    fn compact(self) -> Option<fn() -> String> {
        (self == Setup::Windows).then_some(crate::compact_window::init_on_start as fn() -> String)
    }

    fn installs(self) -> bool {
        self == Setup::Windows
    }
}

pub async fn run(relay: Arc<Relay>, log: Arc<BridgeLog>, data_dir: std::path::PathBuf, setup: Setup) {
    claude_login::spawn_watch(claude_accounts::claude_home());
    let log2 = log.clone();
    let report_dir = data_dir.clone();
    let data_dir_auto = data_dir.clone();
    let (gate_dir, log3) = (data_dir.clone(), log.clone());
    let incoming = crate::acct_remote::run_incoming_gated(relay.clone(), data_dir, crate::acct_remote::ASK_NO_SCREEN, move |l| log2.line(&l), || {}, gate_of(gate_dir, move |l| log3.line(&l)));
    let quota_log = log.clone();
    let quota = async move {
        if let Some(compact) = setup.compact() {
            match tokio::task::spawn_blocking(compact).await {
                Ok(line) => quota_log.line(&line),
                Err(e) => quota_log.line(&format!("壓縮窗沒有檢查成：{e}")),
            }
        }
        crate::claude_quota::run_loop(crate::claude_accounts::claude_home(), crate::claude_dirs::env_value(), move |l| quota_log.line(&l)).await
    };
    let grok_log = log.clone();
    let grok = crate::grok_accounts::auto_loop(crate::grok_accounts::AUTO_FIRST, crate::grok_accounts::auto_every(), |_| {}, move |l| grok_log.line(&l));
    let auto_log = log.clone();
    let auto = claude_accounts::auto_loop_with(data_dir_auto.clone(), claude_accounts::AUTO_FIRST, claude_accounts::auto_every(), claude_accounts::claude_home, |_| {}, move |l| auto_log.line(&l));
    let (install_dir, install_log) = (data_dir_auto.clone(), log.clone());
    let installs = async move {
        if setup.installs() {
            installs_at_start(install_dir, install_log).await;
        }
    };
    let codex = crate::codex_library::keep_loop(Duration::from_secs(25), Duration::from_secs(60), |_| {});
    let readers_log = log.clone();
    let readers = crate::quota_readers::run_loop(crate::identity::home_dir(), crate::grok_accounts::grok_home(), crate::launch::term::free_memory_bytes, move |l| readers_log.line(&l));
    tokio::join!(report_loop(relay, log, report_dir), incoming, quota, auto, grok, readers, installs, codex);
}

async fn installs_at_start(data_dir: std::path::PathBuf, log: Arc<BridgeLog>) {
    let mod_log = log.clone();
    let claude = async move { mod_log.line(&crate::claude_mod::check_at_start(data_dir).await.line()) };
    let pi = async move {
        if let Some(line) = crate::launch::pi_setup::install_at_start().await {
            log.line(&line);
        }
    };
    tokio::join!(claude, pi);
}

pub fn gate_of(work_dir: std::path::PathBuf, note: impl Fn(String) + Send + Sync + 'static) -> impl Fn() -> bool + Send + Sync + 'static {
    gate_with_lines(work_dir, GATE_ON_LINE, GATE_OFF_LINE, note)
}

pub fn gate_with_lines(work_dir: std::path::PathBuf, on_line: &'static str, off_line: &'static str, note: impl Fn(String) + Send + Sync + 'static) -> impl Fn() -> bool + Send + Sync + 'static {
    let last: Mutex<Option<bool>> = Mutex::new(None);
    move || {
        let on = crate::bridge::remote_management_on(&work_dir);
        if last.lock().unwrap_or_else(|e| e.into_inner()).replace(on) != Some(on) {
            note(if on { on_line } else { off_line }.to_string());
        }
        on
    }
}

pub const GATE_OFF_LINE: &str = "遠端管理關著，這台不取別台送來的切換指令";
pub const GATE_ON_LINE: &str = "遠端管理已開，開始取別台送來的切換指令";

/// 讀登入與帳號庫，組成要回報的清單。`library` 正式是 `claude_accounts::local_list`（持帳號鎖讀），測試給指到暫存資料夾的
pub fn gather(home: &Path, cfg_env: Option<OsString>, library: impl FnOnce() -> Vec<AccountInfo>) -> (Login, Vec<AccountInfo>) {
    let login = read_in(home, cfg_env);
    let list = accounts_with_library(&login, library());
    (login, list)
}

pub async fn accounts_here(log: &impl Fn(String)) -> Result<Vec<AccountInfo>, String> {
    static UNREADABLE_TOLD: Mutex<Option<String>> = Mutex::new(None);
    let read = tokio::task::spawn_blocking(|| {
        let (home, cfg_env) = live_login_paths();
        gather(&home, cfg_env, claude_accounts::local_list)
    });
    let (login, accounts) = read.await.map_err(|e| format!("讀不到這台的 Claude 登入（背景工作失敗）：{e}"))?;
    let now = unreadable_line(&login);
    let mut told = UNREADABLE_TOLD.lock().unwrap_or_else(|e| e.into_inner());
    if *told != now {
        now.iter().cloned().for_each(log);
        *told = now;
    }
    Ok(accounts)
}

pub(crate) async fn report_once(relay: &Arc<Relay>, log: &BridgeLog, told: &Mutex<crate::acct_remote::ReportLog>, data_dir: &Path) -> Result<serde_json::Value, String> {
    let r = crate::acct_remote::report_here(relay, data_dir, &|l: String| log.line(&l)).await;
    if let Some(l) = told.lock().unwrap_or_else(|e| e.into_inner()).line(&r) {
        log.line(&l);
    }
    r
}

async fn report_loop(relay: Arc<Relay>, log: Arc<BridgeLog>, data_dir: std::path::PathBuf) {
    let told = Mutex::new(crate::acct_remote::ReportLog::new());
    let polls = relay.link.polls.watch();
    let (relay, log, told, data_dir) = (&relay, &log, &told, &data_dir);
    let turned = move || async move { crate::acct_remote::login_turned_here(relay, &|l: String| log.line(&l)).await };
    crate::acct_remote::report_loop(polls, Duration::from_secs(5), Duration::from_secs(300), turned, move || report_once(relay, log, told, data_dir)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 真實 `.claude.json` 的樣子：頂層有很多欄位，oauthAccount 夾在中間、縮排兩格
    fn real_claude_json(email: &str) -> String {
        format!(
            "{{\n  \"numStartups\": 212,\n  \"installMethod\": \"native\",\n  \"userID\": \"0123456789abcdef\",\n  \"oauthAccount\": {{\n    \"accountUuid\": \"3f9c2a40-8f1e-4c55-9a77-1b2c3d4e5f60\",\n    \"emailAddress\": \"{email}\",\n    \"organizationUuid\": \"a1b2c3d4-0000-4000-8000-000000000001\",\n    \"organizationRole\": \"admin\",\n    \"organizationName\": \"Example Org\",\n    \"displayName\": \"Example\"\n  }},\n  \"projects\": {{ \"/srv/app\": {{ \"allowedTools\": [] }} }}\n}}\n"
        )
    }

    fn home_with(json_text: Option<&str>) -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        if let Some(t) = json_text {
            std::fs::write(d.path().join(".claude.json"), t).unwrap();
        }
        // 旁邊放一份看起來像真的權杖檔：回報絕不能讀它或把內容帶出去
        std::fs::create_dir_all(d.path().join(".claude")).unwrap();
        std::fs::write(d.path().join(".claude/.credentials.json"), r#"{"claudeAiOauth":{"accessToken":"sk-ant-oat01-SECRETACCESS","refreshToken":"sk-ant-ort01-SECRETREFRESH","subscriptionType":"max"}}"#).unwrap();
        d
    }

    fn body_of(login: &Login) -> serde_json::Value {
        crate::acct_remote::build_report(&accounts_of(login), None)
    }

    #[test]
    fn 登入了就只回報使用中的那一個帳號_沒有權杖也沒有帳號編號() {
        let d = home_with(Some(&real_claude_json("Worker@Example.com")));
        let login = read_in(d.path(), None);
        assert_eq!(login, Login::In("worker@example.com".into()));
        let body = body_of(&login);
        assert_eq!(body, json!({ "accounts": [{ "vendor": "claude", "email": "worker@example.com", "plan": "", "current": true }] }));
        let text = body.to_string();
        for secret in ["SECRET", "sk-ant", "3f9c2a40", "accessToken", "refreshToken"] {
            assert!(!text.contains(secret), "回報內容不該含 {secret}：{text}");
        }
        assert_eq!(unreadable_line(&login), None);
    }

    #[test]
    fn 沒登入送空名單_不寫讀不到的記錄() {
        let d = home_with(None);
        let login = read_in(d.path(), None);
        assert_eq!(login, Login::NotLoggedIn);
        assert_eq!(body_of(&login), json!({ "accounts": [] }));
        assert_eq!(unreadable_line(&login), None);
        // 有 .claude.json 但沒有 oauthAccount 也是沒登入
        let d2 = home_with(Some("{\n  \"numStartups\": 3\n}\n"));
        assert_eq!(read_in(d2.path(), None), Login::NotLoggedIn);
    }

    #[test]
    fn 讀不到就送空名單並留白話記錄_不帶檔案內容() {
        let d = home_with(Some("{ \"oauthAccount\": { \"emailAddress\": \"worker@example.com\" "));
        let login = read_in(d.path(), None);
        assert!(matches!(login, Login::Unreadable(_)), "壞掉的檔案要判成讀不到：{login:?}");
        assert_eq!(body_of(&login), json!({ "accounts": [] }));
        let line = unreadable_line(&login).expect("讀不到要有一行記錄");
        assert!(line.contains("讀不到") && line.contains("帳號不明"), "白話：{line}");
        assert!(!line.contains("worker@example.com") && !line.contains("oauthAccount"), "不帶檔案內容：{line}");
    }

    #[test]
    fn 自訂設定資料夾優先_家目錄不同也讀得到() {
        // Claude 實際登入在 CLAUDE_CONFIG_DIR 底下的 .claude.json；家目錄那份是舊的另一個帳號
        let home = home_with(Some(&real_claude_json("old@example.com")));
        let cfg = home_with(Some(&real_claude_json("live@example.com")));
        let login = read_in(home.path(), Some(cfg.path().as_os_str().to_owned()));
        assert_eq!(login, Login::In("live@example.com".into()));
        // 設了但那邊沒有 .claude.json：退回家目錄（同電腦版 live_json_path）
        let empty = tempfile::tempdir().unwrap();
        assert_eq!(read_in(home.path(), Some(empty.path().as_os_str().to_owned())), Login::In("old@example.com".into()));
    }
    #[test]
    fn 帳號庫的帳號一起回報_目前登入的標使用中_庫裡沒有的也補上() {
        let acct = |email: &str, current: bool| AccountInfo { email: email.into(), current, saved: true, ..Default::default() };
        // 庫裡有兩個，登入的是第二個：兩個都報，只有登入的那個使用中
        let got = accounts_with_library(&Login::In("b@example.com".into()), vec![acct("a@example.com", false), acct("b@example.com", false)]);
        assert_eq!(got.iter().map(|a| (a.email.as_str(), a.current)).collect::<Vec<_>>(), [("a@example.com", false), ("b@example.com", true)]);
        // 庫是空的（還沒存過）：登入的那一個照樣報
        let got = accounts_with_library(&Login::In("c@example.com".into()), vec![]);
        assert_eq!(got.iter().map(|a| (a.email.as_str(), a.current)).collect::<Vec<_>>(), [("c@example.com", true)]);
        // 登入的不在庫裡：補在後面，庫裡的不動
        let got = accounts_with_library(&Login::In("c@example.com".into()), vec![acct("a@example.com", false)]);
        assert_eq!(got.len(), 2);
        assert!(got[0].saved && !got[1].saved, "庫裡的 saved 照舊，補的那一個不是庫裡的");
        let got = accounts_with_library(&Login::In("new@example.com".into()), vec![acct("old@example.com", true)]);
        assert_eq!(got.iter().map(|a| (a.email.as_str(), a.current)).collect::<Vec<_>>(), [("old@example.com", false), ("new@example.com", true)], "同一台只有一個使用中");
        for login in [Login::NotLoggedIn, Login::Unreadable("x".into())] {
            let got = accounts_with_library(&login, vec![acct("a@example.com", false)]);
            assert_eq!(got.len(), 1);
            assert!(!got[0].current);
        }
    }
    /// 帳號庫回報（#3166）：真的登入檔（含假權杖）存進真的帳號庫，回報內容有庫裡的帳號、沒有任何權杖
    #[test]
    fn 帳號庫裡的帳號都回報_使用中的標出來_內容沒有權杖() {
        let home = tempfile::tempdir().unwrap();
        let login_as = |email: &str, uuid: &str, tag: &str| {
            std::fs::create_dir_all(home.path().join(".claude")).unwrap();
            std::fs::write(home.path().join(".claude/.credentials.json"), format!(r#"{{"claudeAiOauth":{{"accessToken":"sk-ant-oat01-SECRET{tag}","refreshToken":"sk-ant-ort01-SECRET{tag}","subscriptionType":"max"}}}}"#)).unwrap();
            std::fs::write(home.path().join(".claude.json"), format!("{{\n  \"oauthAccount\": {{\n    \"accountUuid\": \"{uuid}\",\n    \"emailAddress\": \"{email}\"\n  }}\n}}\n")).unwrap();
        };
        login_as("one@example.com", "11111111-1111-4111-8111-111111111111", "A");
        claude_accounts::save_current(home.path()).unwrap();
        login_as("two@example.com", "22222222-2222-4222-8222-222222222222", "B");
        claude_accounts::save_current(home.path()).unwrap();
        let (login, list) = gather(home.path(), None, || claude_accounts::list_in(home.path(), None));
        assert_eq!(login, Login::In("two@example.com".into()));
        let body = crate::acct_remote::build_report(&list, None);
        let rows: Vec<(String, bool)> = body["accounts"].as_array().unwrap().iter().map(|r| (r["email"].as_str().unwrap().to_string(), r["current"].as_bool().unwrap())).collect();
        assert!(rows.contains(&("one@example.com".into(), false)) && rows.contains(&("two@example.com".into(), true)), "{rows:?}");
        let text = body.to_string();
        for secret in ["SECRET", "sk-ant", "accessToken", "refreshToken", "11111111-1111", "22222222-2222"] {
            assert!(!text.contains(secret), "回報內容不該含 {secret}：{text}");
        }
    }

    #[test]
    fn 遠端管理總開關_每次重讀_照帳號值_起始開() {
        let d = tempfile::tempdir().unwrap();
        let on = crate::bridge::remote_management_on;
        assert!(!on(d.path()), "還沒讀到帳號值，這台原本關著就關");
        assert!(crate::settings::account_security::save_from(d.path(), &serde_json::json!({ "security": {} })));
        assert!(on(d.path()), "後台回了、帳號沒設過＝照起始值（開）");
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        assert!(!on(d.path()), "帳號關了下一次就生效");
        crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
        assert!(on(d.path()));
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        assert!(!on(d.path()), "關回去下一次就生效");
        std::fs::write(crate::settings::account_security::cache_path(d.path()), "{壞掉").unwrap();
        assert!(!on(d.path()), "帳號值的副本壞了，不比這台原本的寬");
    }
    #[test]
    fn 取指令的閘_同一個閘在呼叫之間翻開關_每次都照當下的設定() {
        let d = tempfile::tempdir().unwrap();
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        let gate = gate_of(d.path().to_path_buf(), |_| {});
        assert!(!gate(), "帳號關著");
        crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
        assert!(gate(), "同一個閘，開了就取");
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        assert!(!gate(), "再關回去就不取（不是啟動時讀一次）");
    }

    #[test]
    fn 取指令的閘_狀態改變才記一行_連續關著只記一行() {
        let d = tempfile::tempdir().unwrap();
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        let logs: std::sync::Arc<Mutex<Vec<String>>> = Default::default();
        let l2 = logs.clone();
        let gate = gate_of(d.path().to_path_buf(), move |l| l2.lock().unwrap().push(l));
        for _ in 0..3 {
            gate();
        }
        assert_eq!(*logs.lock().unwrap(), [GATE_OFF_LINE], "第一輪記一行，連續關著不重複");
        crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
        gate();
        gate();
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        gate();
        assert_eq!(*logs.lock().unwrap(), [GATE_OFF_LINE, GATE_ON_LINE, GATE_OFF_LINE]);
        assert!(GATE_OFF_LINE.contains("關著") && GATE_ON_LINE.contains("已開"), "白話");
    }

    #[test]
    fn _9240_只收信的模式不動使用者的_claude_設定也不裝外掛_開視窗的模式照舊() {
        assert!(Setup::ListenOnly.compact().is_none());
        assert!(!Setup::ListenOnly.installs());
        assert!(Setup::Windows.compact().is_some());
        assert!(Setup::Windows.installs());
        let src = include_str!("../headless.rs");
        let inbox = &src[src.find("fn run_inbox(").unwrap()..];
        assert!(inbox[..inbox.find("\n}\n").unwrap()].contains("headless_acct::Setup::ListenOnly"));
        assert_eq!(src.matches("headless_acct::Setup::Windows").count(), 1);
    }
}
