#![cfg_attr(feature = "gui", allow(dead_code))]
use crate::device_id::live::{publish_reply, KeyLoader};
use crate::relay::Relay;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

pub const KEY_STATE_FILE: &str = "device-key.state";
pub const LOG_PREFIX: &str = "bind: ";
pub const SIGN_REQUIRED_MARK: &str = "HTTP 409 sign_required";
pub const UNAUTHORIZED_MARK: &str = "HTTP 401";
pub const RETRY_BASE: Duration = Duration::from_secs(600);
pub const RETRY_CAP: Duration = Duration::from_secs(3600);
pub const BIND_POLL: Duration = Duration::from_secs(5);
pub const BIND_RECHECK_SECS: u64 = 600;

pub const UNSIGNED_LOG: &str = "這台的設備金鑰還沒有登記為你本人的設備（後台已收下公鑰，只是沒有你的核准）。你的電腦和手機連這台時要自己核對指紋；要登記請在這台執行 asn-bridge remote bind";
pub const NEEDS_BIND_LOG: &str = "這台的設備金鑰換過了，後台不收還沒經過你核准的新金鑰，別台暫時連不上這台。請在這台執行 asn-bridge remote bind，並在已登入的 ASN 核准一次；核准前這裡會隔一段時間再試，間隔越拉越長";
pub const SIGNED_LOG: &str = "這台的設備金鑰已登記為你本人的設備";
pub const REVOKED_TEXT: &str = "這台的節點金鑰已不被後台接受，可能已被撤銷，請重新加入（執行 asn-bridge login）";
pub const UNSUPPORTED_TEXT: &str = "後台還沒支援這個功能，請等後台更新後再試";
pub const EXPIRED_TEXT: &str = "短碼過期了，需要的話請重新執行 asn-bridge remote bind";
pub const ALREADY_TEXT: &str = "這台的設備金鑰已經登記為你本人的設備，不需要再做。";
pub const DONE_TEXT: &str = "已完成：這台的設備金鑰已登記為你本人的設備，你的電腦和手機連這台時不用再核對指紋。";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyState {
    Signed,
    Unsigned,
    NeedsBind,
    Unknown,
}

impl KeyState {
    fn tag(self) -> &'static str {
        match self {
            KeyState::Signed => "signed",
            KeyState::Unsigned => "unsigned",
            KeyState::NeedsBind => "needs_bind",
            KeyState::Unknown => "unknown",
        }
    }

    fn from_tag(t: &str) -> Option<KeyState> {
        [KeyState::Signed, KeyState::Unsigned, KeyState::NeedsBind, KeyState::Unknown].into_iter().find(|s| s.tag() == t)
    }
}

pub fn state_of_reply(v: &Value) -> KeyState {
    match v.get("signed").and_then(Value::as_bool) {
        Some(true) => KeyState::Signed,
        Some(false) => KeyState::Unsigned,
        None => KeyState::Unknown,
    }
}

pub fn is_sign_required(err: &str) -> bool {
    err.contains(SIGN_REQUIRED_MARK)
}

pub fn next_wait(prev: Duration, cap: Duration) -> Duration {
    (prev * 2).min(cap)
}

pub fn write_state(dir: &Path, state: KeyState) -> Result<(), String> {
    crate::settings::atomic::write(&dir.join(KEY_STATE_FILE), state.tag().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
}

pub fn log_is_bind_only(path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else { return false };
    text.lines().filter(|l| !l.trim().is_empty()).all(|l| {
        l.split_once(' ').is_some_and(|(ms, rest)| !ms.is_empty() && ms.bytes().all(|b| b.is_ascii_digit()) && rest.starts_with(LOG_PREFIX))
    })
}

pub fn read_state(dir: &Path) -> Option<KeyState> {
    KeyState::from_tag(std::fs::read_to_string(dir.join(KEY_STATE_FILE)).ok()?.trim())
}

pub fn status_line(state: Option<KeyState>) -> String {
    match state {
        Some(KeyState::Signed) => "設備金鑰：已登記為你本人的設備".to_string(),
        Some(KeyState::Unsigned) => "設備金鑰：還沒登記為你本人（要免核對指紋，請在這台執行 asn-bridge remote bind）".to_string(),
        Some(KeyState::NeedsBind) => "設備金鑰：這台的設備金鑰還沒被你的帳號核准，請在這台執行 asn-bridge remote bind".to_string(),
        Some(KeyState::Unknown) => "設備金鑰：後台沒有回報是否已登記為你本人（可能後台還沒更新）".to_string(),
        None => "設備金鑰：還不知道（等 asn-bridge run 啟動並上傳公鑰之後才會知道）".to_string(),
    }
}

fn record<S: Fn(&str) + ?Sized>(dir: &Path, state: KeyState, say: &S) {
    if let Err(e) = write_state(dir, state) {
        say(&format!("設備金鑰的狀態存不下來：{e}"));
    }
}

fn say_state<S: Fn(&str) + ?Sized>(state: KeyState, say: &S) {
    match state {
        KeyState::Signed => say(SIGNED_LOG),
        KeyState::Unsigned => say(UNSIGNED_LOG),
        KeyState::NeedsBind => say(NEEDS_BIND_LOG),
        KeyState::Unknown => {}
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Retry {
    pub base: Duration,
    pub cap: Duration,
}

pub const RETRY: Retry = Retry { base: RETRY_BASE, cap: RETRY_CAP };

enum Attempt {
    Known(KeyState),
    Blocked(String),
    Failed(String),
}

async fn attempt<S: Fn(&str) + ?Sized>(relay: &Relay, dir: &Path, load: KeyLoader, say: &S) -> Attempt {
    match publish_reply(relay, dir, load).await {
        Ok(v) => {
            let state = state_of_reply(&v);
            record(dir, state, say);
            say_state(state, say);
            Attempt::Known(state)
        }
        Err(e) if is_sign_required(&e) => {
            record(dir, KeyState::NeedsBind, say);
            say(&format!("{NEEDS_BIND_LOG}（後台回覆：{e}）"));
            Attempt::Blocked(e)
        }
        Err(e) => Attempt::Failed(e),
    }
}

pub async fn publish_once<S: Fn(&str) + ?Sized>(relay: &Relay, dir: &Path, load: KeyLoader, say: &S) -> Option<KeyState> {
    match attempt(relay, dir, load, say).await {
        Attempt::Known(s) => Some(s),
        Attempt::Blocked(_) => Some(KeyState::NeedsBind),
        Attempt::Failed(e) => {
            say(&format!("上傳設備公鑰失敗：{e}"));
            None
        }
    }
}

pub async fn publish_until_known<S: Fn(&str) + ?Sized>(relay: &Relay, dir: &Path, load: KeyLoader, say: &S, retry: Retry) -> KeyState {
    let mut blocked_wait = retry.base;
    loop {
        match attempt(relay, dir, load.clone(), say).await {
            Attempt::Known(state) => return state,
            Attempt::Blocked(_) => {
                tokio::time::sleep(blocked_wait).await;
                blocked_wait = next_wait(blocked_wait, retry.cap);
            }
            Attempt::Failed(e) => {
                say(&format!("上傳設備公鑰失敗：{e}"));
                tokio::time::sleep(retry.base).await;
            }
        }
    }
}

#[cfg(desktop)]
pub fn spawn_publish(relay: &std::sync::Arc<Relay>, work_dir: &Path) -> crate::rt::JoinHandle<()> {
    let (relay, dir) = (relay.clone(), work_dir.to_path_buf());
    crate::rt::spawn(async move {
        let log = crate::bridge::core::BridgeLog::new(Some(dir.join("bridge.log")));
        let say = |line: &str| log.line(&format!("{LOG_PREFIX}{line}"));
        publish_until_known(&relay, &dir, std::sync::Arc::new(crate::device_id::live::key), &say, RETRY).await;
    })
}

pub fn instructions(user_code: &str, expires_in: u64) -> Vec<String> {
    vec![
        "這台主機的設備金鑰還沒有登記為你本人的設備。登記後，你的電腦和手機連這台時就不用再核對指紋。".to_string(),
        format!("{}：", crate::device_login::ENTER_CODE_TEXT),
        format!("短碼：{user_code}"),
        crate::device_login::ENTER_CODE_WHERE.to_string(),
        format!("（短碼 {} 分鐘內有效，只能用一次；等待核准中，按 Ctrl+C 可取消）", (expires_in / 60).max(1)),
    ]
}

pub fn start_error_text(status: u16, code: &str) -> String {
    match (status, code) {
        (404, _) => UNSUPPORTED_TEXT.to_string(),
        (403, "not_allowed") => "這台主機不能使用綁定短碼".to_string(),
        (429, _) => "短時間內要得太頻繁了，請稍後再試".to_string(),
        (401 | 403, _) => "這台的節點金鑰後台不認，請確認這台已用 asn-bridge login 加入".to_string(),
        _ => "沒有要到短碼，請稍後再試".to_string(),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum BindEnd {
    AlreadySigned,
    Done,
}

pub async fn bind(relay: &Relay, dir: &Path, load: KeyLoader, say: &dyn Fn(&str), log: &dyn Fn(&str), poll: Duration) -> Result<BindEnd, String> {
    let sign_pub = {
        let (d, l) = (dir.to_path_buf(), load.clone());
        let key = tokio::task::spawn_blocking(move || l(&d)).await.map_err(|e| e.to_string())??;
        key.public_b64()
    };
    match publish_reply(relay, dir, load.clone()).await {
        Ok(v) => {
            let state = state_of_reply(&v);
            record(dir, state, log);
            if state == KeyState::Signed {
                return Ok(BindEnd::AlreadySigned);
            }
        }
        Err(e) if is_sign_required(&e) => record(dir, KeyState::NeedsBind, log),
        Err(e) => {
            log(&format!("上傳設備公鑰失敗：{e}"));
            if crate::relay::is_tenant_inactive(&e) {
                return Err(crate::relay::TENANT_INACTIVE_TEXT.to_string());
            }
            if e.contains(UNAUTHORIZED_MARK) {
                return Err(REVOKED_TEXT.to_string());
            }
            return Err("連不上後台或後台暫時有問題，請檢查網路後再執行一次".to_string());
        }
    }
    let (status, v) = relay.api_status("device_key_bind_start", json!({ "sign_pub": sign_pub })).await.map_err(|e| {
        log(&format!("要短碼失敗：{e}"));
        "連不上後台，請檢查網路後再執行一次".to_string()
    })?;
    let code_of = v.get("error").and_then(Value::as_str).unwrap_or("");
    if status != 200 {
        log(&format!("要短碼被拒 HTTP {status} {code_of}"));
        if crate::relay::key_tenant_inactive(status, &v) {
            return Err(crate::relay::TENANT_INACTIVE_TEXT.to_string());
        }
        return Err(start_error_text(status, code_of));
    }
    let user_code = v.get("user_code").and_then(Value::as_str).and_then(crate::device_login::user_code);
    let (Some(user_code), expires_in) = (user_code, v.get("expires_in").and_then(Value::as_u64).unwrap_or(BIND_RECHECK_SECS)) else {
        log("後台回的短碼格式不對");
        return Err("後台回的資料格式不對，請稍後再試".to_string());
    };
    for line in instructions(&user_code, expires_in) {
        say(&line);
    }
    log("已向後台要了一組綁定短碼，等待擁有者核准");
    let started = Instant::now();
    let deadline = Duration::from_secs(expires_in) + poll;
    let mut last_err = String::new();
    loop {
        tokio::time::sleep(poll).await;
        if started.elapsed() > deadline {
            log("短碼過期，沒有等到核准");
            return Err(EXPIRED_TEXT.to_string());
        }
        match publish_reply(relay, dir, load.clone()).await {
            Ok(v) if state_of_reply(&v) == KeyState::Signed => {
                record(dir, KeyState::Signed, log);
                log(SIGNED_LOG);
                return Ok(BindEnd::Done);
            }
            Ok(_) => {}
            Err(e) if is_sign_required(&e) => {}
            Err(e) => {
                if e != last_err {
                    log(&format!("等待核准時查詢失敗，繼續等：{e}"));
                    last_err = e;
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "key_bind_tests.rs"]
pub(crate) mod tests;
