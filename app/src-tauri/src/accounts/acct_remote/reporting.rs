//! 回報的流程：決定要不要切、定期回報迴圈、回報失敗的記錄、列清單／發請求／查狀態。
use super::*;

/// 決定一筆指令：取出（每個編號只處理一次）→ 沒確認就拒絕 → 在本機切換。回傳（結果狀態, 說明）；沒有這個編號回 None。
/// `switch` 由呼叫端注入（正式是 `claude_accounts::local_switch`），測試用假的。
pub fn decide(taken: &mut HashMap<String, (String, Instant)>, id: &str, allowed: bool, switch: impl FnOnce(&str) -> Result<String, String>) -> Option<(&'static str, String)> {
    let (email, _) = taken.remove(id)?;
    if !allowed {
        return Some(("denied", DENIED_BY_USER.into()));
    }
    Some(match switch(&email) {
        Ok(notice) => ("ok", notice),
        Err(e) => ("failed", e),
    })
}

// ---------- 送給收發室的動作 ----------
/// 被退回（HTTP 400）時的退路見 [`report_attempts`]：拿掉 gemini 再送，再不行只送 Claude；其他錯誤不退步
#[allow(clippy::too_many_arguments)]
pub async fn report(relay: &Relay, list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>, grok: &[crate::grok_accounts::GrokAccount], codex_windows: &[Value], gemini: &[Value], login_failed: bool, sub: (Option<String>, Sub), quota_fail: Option<&crate::claude_quota::FailReport>, log: &impl Fn(String)) -> Result<Value, String> {
    let extras = crate::quota_readers::report_extras(crate::heartbeat::now_ms() as i64);
    let attempts = with_reader_rows(with_quota_fail(with_sub_state(with_login_failed(report_attempts(list, codex, claude_windows, grok, codex_windows, gemini), login_failed), sub.0.as_deref(), sub.1), quota_fail), &extras);
    let now = crate::heartbeat::now_ms() as i64;
    let first = attempts.first().cloned();
    if super::report_rest::may_rest(relay) {
        let before = relay.acct_sent.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(answer) = first.as_ref().and_then(|b| super::report_rest::rested(before.as_ref(), b, now)) {
            return Ok(answer);
        }
    }
    let r = send_attempts(attempts, |body| relay.api("acct_report", Some(body)), log).await;
    *relay.acct_sent.lock().unwrap_or_else(|e| e.into_inner()) = match (&r, first) {
        (Ok(v), Some(b)) => Some(super::report_rest::sent(&b, v.clone(), now)),
        _ => None,
    };
    // 後台把壞的帳號丟掉、其餘照收（#2510）：回的還是成功，只記一行 log（筆數與原因代碼），不當失敗、不停用回報，下一輪照常
    if let Ok(v) = &r {
        if let Some(line) = dropped_line(v) {
            log(line);
        }
    }
    r
}

#[derive(Default, Debug)]
pub struct OtherLogins {
    pub codex: Option<CodexLogin>,
    pub codex_windows: Vec<Value>,
    pub grok: Vec<crate::grok_accounts::GrokAccount>,
}

pub fn other_logins(work_dir: &Path) -> OtherLogins {
    other_logins_in(&crate::codex_accounts::codex_home(), crate::grok_accounts::report_list(), work_dir, crate::heartbeat::now_ms() as i64)
}

pub fn other_logins_in(codex_dir: &Path, grok: Vec<crate::grok_accounts::GrokAccount>, work_dir: &Path, now_ms: i64) -> OtherLogins {
    let codex = crate::codex_accounts::current(codex_dir).ok().flatten();
    let codex_windows = codex.as_ref().filter(|c| c.mode == "chatgpt").map(|c| crate::codex_quota::windows_for(work_dir, &c.email, now_ms)).unwrap_or_default();
    OtherLogins { codex, codex_windows, grok }
}

pub fn dropped_line(resp: &Value) -> Option<String> {
    let n = resp["dropped"].as_array().map_or(0, |a| a.len());
    if n == 0 {
        return None;
    }
    let mut counts: Vec<(String, usize)> = vec![];
    for i in 0..n {
        let code = resp["dropped_reasons"][i].as_str().filter(|c| !c.is_empty() && c.len() <= 24 && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')).unwrap_or("other");
        match counts.iter_mut().find(|(c, _)| c == code) {
            Some((_, k)) => *k += 1,
            None => counts.push((code.to_string(), 1)),
        }
    }
    let why: Vec<String> = counts.into_iter().map(|(c, k)| format!("{c}×{k}")).collect();
    Some(format!("帳號回報有 {n} 筆被後台略過（原因：{}），其餘照常收下", why.join("、")))
}

#[derive(Default)]
pub struct LoginTold(std::sync::atomic::AtomicBool);

impl LoginTold {
    pub const fn new() -> Self {
        LoginTold(std::sync::atomic::AtomicBool::new(false))
    }

    pub fn differs(&self, failed: bool) -> bool {
        self.0.load(std::sync::atomic::Ordering::Relaxed) != failed
    }

    pub async fn send<T>(&self, failed: bool, report: impl std::future::Future<Output = Result<T, String>>) -> Result<T, String> {
        let sent = report.await?;
        self.0.store(failed, std::sync::atomic::Ordering::Relaxed);
        Ok(sent)
    }
}

pub async fn report_loop<F, Fut, T, C, Turned>(polls: crate::poll_pace::PollWatch, first: std::time::Duration, every: std::time::Duration, turned: C, tick: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
    C: Fn() -> Turned,
    Turned: std::future::Future<Output = bool>,
{
    report_loop_on(&crate::claude_login::WAKE, polls, first, every, turned, tick).await
}

#[cfg(test)]
pub(crate) async fn report_loop_with<F, Fut, T>(wake: &tokio::sync::Notify, first: std::time::Duration, every: std::time::Duration, tick: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    report_loop_on(wake, crate::poll_pace::PollWatch::still(), first, every, || async { false }, tick).await
}

pub(super) fn report_due(polls: &crate::poll_pace::PollWatch, every: std::time::Duration, sent: bool, since: std::time::Duration) -> bool {
    !sent || since >= polls.every(crate::poll_pace::Poll::Mail, every)
}

pub(crate) async fn report_loop_on<F, Fut, T, C, Turned>(wake: &tokio::sync::Notify, mut polls: crate::poll_pace::PollWatch, first: std::time::Duration, every: std::time::Duration, turned: C, mut tick: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
    C: Fn() -> Turned,
    Turned: std::future::Future<Output = bool>,
{
    tokio::time::sleep(first).await;
    let mut nudged = true;
    loop {
        let sent = super::report_rest::NUDGED.scope(nudged, tick()).await.is_ok();
        let at = tokio::time::Instant::now();
        loop {
            nudged = tokio::select! {
                _ = polls.refill() => true,
                _ = wake.notified() => true,
                _ = tokio::time::sleep(every) => false,
            };
            if nudged {
                break;
            }
            if report_due(&polls, every, sent, at.elapsed()) {
                break;
            }
            if turned().await {
                nudged = true;
                break;
            }
        }
    }
}

pub(crate) async fn report_loop_paced<F, Fut, T>(wake: &tokio::sync::Notify, first: std::time::Duration, every: std::time::Duration, mut polls: crate::poll_pace::PollWatch, mut tick: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    tokio::time::sleep(first).await;
    loop {
        let _ = tick().await;
        tokio::select! {
            _ = polls.due(crate::poll_pace::Poll::Command, every, tokio::time::Instant::now()) => {}
            _ = wake.notified() => {}
        }
    }
}

/// 失敗每隔這麼多次才再記一筆（5 分鐘一輪＝一小時一筆）
pub(super) const REPORT_FAIL_LOG_EVERY: u32 = 12;

/// 回報結果要不要留紀錄：失敗第一次記，之後一小時一筆；恢復時記一筆。成功不記
#[derive(Default)]
pub struct ReportLog {
    pub(super) fails: u32,
}

impl ReportLog {
    pub const fn new() -> Self {
        ReportLog { fails: 0 }
    }

    pub fn line<T>(&mut self, r: &Result<T, String>) -> Option<String> {
        match r {
            Ok(_) if self.fails == 0 => None,
            Ok(_) => {
                let n = std::mem::take(&mut self.fails);
                Some(format!("帳號回報恢復（之前連續失敗 {n} 次）"))
            }
            Err(e) => {
                self.fails += 1;
                (self.fails % REPORT_FAIL_LOG_EVERY == 1).then(|| format!("帳號回報失敗（連續第 {} 次）：{e}", self.fails))
            }
        }
    }
}

/// 沒有本人簽章時給畫面的白話（#500）：沒登入與其他取不到（過期、換憑證失敗…）分開講
pub fn signin_prompt(f: crate::auth_notice::SigningFail) -> &'static str {
    match f {
        crate::auth_notice::SigningFail::NotSignedIn => "請先登入",
        _ => "登入已過期，請重新登入",
    }
}

/// 帳號切換一定要本人簽章：沒有就在打後台之前回白話，不送請求（#500，與手機一致）
pub(super) fn require_token(token: Result<String, crate::auth_notice::SigningFail>) -> Result<String, String> {
    token.map_err(|f| signin_prompt(f).to_string())
}

/// 列出別台電腦的帳號：要本人簽章；沒登入或登入過期就回白話、不打後台（#500）
pub async fn remote_list(relay: &Relay, node: &str, token: Result<String, crate::auth_notice::SigningFail>) -> Result<Value, String> {
    let token = require_token(token)?;
    if !valid_node(node) {
        return Err("設備代號不對".into());
    }
    relay.signed_required("acct_list", Some(json!({ "node": node })), Some(&token), "請先登入").await
}

pub async fn remote_request(relay: &Relay, node: &str, email: &str, vendor: &str, client_id: Option<&str>, token: Result<String, crate::auth_notice::SigningFail>) -> Result<Value, String> {
    let token = require_token(token)?;
    if !valid_node(node) {
        return Err("設備代號不對".into());
    }
    if vendor != "claude" && vendor != "grok" {
        return Err("目前只支援切換 Claude、Grok 帳號".into());
    }
    let email = claude_accounts::normalize_email(email).ok_or("email 格式不對")?;
    let body = crate::relay::with_press_id(json!({ "node": node, "vendor": vendor, "email": email }), client_id);
    relay.signed_required("acct_switch", Some(body), Some(&token), "請先登入").await
}

pub async fn remote_status(relay: &Relay, ids: Vec<String>) -> Result<Value, String> {
    if ids.is_empty() || ids.len() > 20 || !ids.iter().all(|i| is_uuid(i)) {
        return Err("指令編號不對".into());
    }
    relay.api("acct_switch_status", Some(json!({ "ids": ids }))).await
}
