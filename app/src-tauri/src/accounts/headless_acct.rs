//! 無視窗版回報「這台使用中的 Claude 帳號」（#2856）。
//!
//! 電腦版靠 setup.rs 的背景迴圈定期呼叫 `acct_remote::report`；無視窗版沒有 Tauri，那個迴圈不會跑，
//! 後台就沒有這台的帳號名冊，桌面版看這台夥伴的額度列只能寫「帳號不明」。這裡補上同一條路：
//! - 讀帳號：沿用 `claude_login::read_login`（只取 `.claude.json` 的 `oauthAccount.emailAddress`，不開權杖檔），位置規則同電腦版（CLAUDE_CONFIG_DIR 優先）。
//! - 組內容：沿用 `acct_remote::build_report`，只放使用中的那一個帳號（email、使用中），方案留空；沒有任何權杖、帳號編號。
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

/// 要回報的帳號清單：登入了就是那一個（使用中）；沒登入或讀不到就是空的
pub fn accounts_of(login: &Login) -> Vec<AccountInfo> {
    match login {
        Login::In(email) => vec![AccountInfo { email: email.clone(), current: true, ..Default::default() }],
        Login::NotLoggedIn | Login::Unreadable(_) => vec![],
    }
}

/// 讀不到登入時給 bridge.log 的一行（白話＋原因）；正常（登入或沒登入）不用記，回 None。原因是固定字串，不含檔案內容
pub fn unreadable_line(login: &Login) -> Option<String> {
    match login {
        Login::Unreadable(why) => Some(format!("讀不到這台的 Claude 登入，帳號回報送空名單，額度列會寫帳號不明（{why}）")),
        Login::In(_) | Login::NotLoggedIn => None,
    }
}

/// 定時回報：啟動後 5 秒起每 5 分鐘一次（同電腦版）。失敗也繼續，下一輪再試
pub async fn run(relay: Arc<Relay>, log: Arc<BridgeLog>) {
    let report_log = Arc::new(Mutex::new(crate::acct_remote::ReportLog::new()));
    let last_unreadable: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    crate::acct_remote::report_loop(Duration::from_secs(5), Duration::from_secs(300), move || {
        let (relay, log, report_log, last) = (relay.clone(), log.clone(), report_log.clone(), last_unreadable.clone());
        async move {
            let login = tokio::task::spawn_blocking(|| read_in(&claude_accounts::claude_home(), std::env::var_os("CLAUDE_CONFIG_DIR"))).await.map_err(|e| {
                let msg = format!("讀不到這台的 Claude 登入（背景工作失敗）：{e}");
                log.line(&msg);
                msg
            })?;
            // 讀不到的原因同一句只記一次，恢復後再讀不到會再記
            let now = unreadable_line(&login);
            if *last.lock().unwrap_or_else(|e| e.into_inner()) != now {
                if let Some(l) = &now {
                    log.line(l);
                }
                *last.lock().unwrap_or_else(|e| e.into_inner()) = now;
            }
            let r = crate::acct_remote::report(&relay, &accounts_of(&login), None, &HashMap::new(), &[], &[], &[], false, (None, Sub::Unknown), &|l| log.line(&l)).await;
            if let Some(l) = report_log.lock().unwrap_or_else(|e| e.into_inner()).line(&r) {
                log.line(&l);
            }
            r
        }
    })
    .await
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
}
