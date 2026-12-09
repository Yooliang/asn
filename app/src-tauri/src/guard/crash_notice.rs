//! 電腦版意外關閉之後，開起來時通知本人一次（#3217）。
//!
//! 起因：asn.exe 因記憶體用盡被系統中止，沒有守護（預設關）也沒有任何通知，夥伴全部離線，要等人發現。
//! 做法：新程序開起來時（`note_start` 清記號之前）看上次留下的痕跡——心跳檔裡的程序已不在、沒有「正常結束」記號、
//! 不是安裝程式動的手、也不是 ASN 自己重開（`--after-pid`）——就是上次意外結束。判定的當下寫一個記號檔，
//! 等後台連得上再送 `app_crash_notice`（整台電腦的事，不帶視窗名、不帶文字，文字固定在後台）。
//! 一次啟動只判定一次；後台回覆（任何狀態碼）就刪記號，連不上才一分鐘後再試，一小時還送不出就放棄、記一行 log。
use super::{installing_at, read_alive, user_quit, Alive};
use serde_json::{json, Value};
use std::future::Future;
use std::path::{Path, PathBuf};

pub const MARK_FILE: &str = "crash-notice";
/// 記號超過這麼久還沒送出去就放棄（網路一直不通；通知已經過時）
pub const GIVE_UP_MS: u64 = 3_600_000;
pub const RETRY_MS: u64 = 60_000;
pub const ACTION: &str = "app_crash_notice";

/// 判斷上次是不是意外結束（純函式）。`running`＝心跳檔的程序還活著而且確實是 asn.exe；
/// `relaunched`＝這個新程序是 ASN 自己重開的（帶 `--after-pid`）
pub fn crashed_last_time(alive: Option<Alive>, me: u32, running: bool, installing: bool, user_quit: bool, relaunched: bool) -> bool {
    alive.is_some_and(|a| a.pid != me) && !running && !installing && !user_quit && !relaunched
}

fn mark_path(dir: &Path) -> PathBuf {
    dir.join(MARK_FILE)
}

/// 開起來時、`note_start` 之前呼叫：判成意外結束就寫記號並回 true
pub fn mark_if_crashed(dir: &Path, me: u32, relaunched: bool, installing: bool, now: u64) -> bool {
    let alive = read_alive(dir);
    let running = alive.is_some_and(|a| crate::heartbeat::pid_alive(a.pid) && crate::heartbeat::is_asn_process(a.pid) == Some(true));
    if !crashed_last_time(alive, me, running, installing, user_quit(dir), relaunched) {
        return false;
    }
    crate::settings::atomic::write(&mark_path(dir), now.to_string().as_bytes(), crate::settings::atomic::STATE).is_ok()
}

/// 安裝程式正在跑的記號（看這支 asn.exe 旁邊）
pub fn installing_now() -> bool {
    std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.join(super::INSTALLING_FILE))).is_some_and(|m| installing_at(&m))
}

/// 開機時呼叫（`note_start` 之前）：判成意外結束就寫記號、記一行 ui.log，等後台連得上再通知本人
pub fn mark_on_start(dir: &Path, me: u32, relaunched: bool, log: impl Fn(&str)) {
    if mark_if_crashed(dir, me, relaunched, installing_now(), crate::heartbeat::now_ms()) {
        log("上次電腦版是意外關閉的（沒有正常結束記號），開起來後會通知本人一次");
    }
}

/// 一次嘗試的結果：刪記號結束（附一行 log）或稍後再試
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    Done(String),
    Retry(String),
}

/// 後台的回覆怎麼處理（純函式）：200 看 notify；403／404／500 等（節點停用、舊後台、新後台套舊資料庫）只記一行不重試；
/// 502／503／504 與連不上當暫時性，稍後再試
pub fn step_of(r: Result<(u16, Value), String>) -> Step {
    match r {
        Ok((200, v)) => Step::Done(format!("電腦版上次意外關閉：已請後台通知本人（notify={}）", v.get("notify").and_then(Value::as_str).unwrap_or(""))),
        Ok((s @ (502 | 503 | 504), _)) => Step::Retry(format!("電腦版上次意外關閉：後台暫時回 {s}，稍後再試")),
        Ok((s, _)) => Step::Done(format!("電腦版上次意外關閉：後台回 {s}，只留本機紀錄，不重試")),
        Err(e) => Step::Retry(format!("電腦版上次意外關閉：通知送不出去（{e}），稍後再試")),
    }
}

/// 有記號就送，送到有結果為止（`call` 送一次請求；`sleep` 等一輪）。沒有記號什麼都不做
pub async fn send_pending<C, CF, S, SF>(dir: &Path, now: impl Fn() -> u64, call: C, sleep: S, log: impl Fn(&str))
where
    C: Fn() -> CF,
    CF: Future<Output = Result<(u16, Value), String>>,
    S: Fn(u64) -> SF,
    SF: Future<Output = ()>,
{
    let Some(since) = std::fs::read_to_string(mark_path(dir)).ok().and_then(|s| s.trim().parse::<u64>().ok()) else { return };
    loop {
        if now().saturating_sub(since) > GIVE_UP_MS {
            let _ = std::fs::remove_file(mark_path(dir));
            log("電腦版上次意外關閉：過了一小時還送不出通知，不再送");
            return;
        }
        match step_of(call().await) {
            Step::Done(l) => {
                let _ = std::fs::remove_file(mark_path(dir));
                log(&l);
                return;
            }
            Step::Retry(l) => {
                log(&l);
                sleep(RETRY_MS).await;
            }
        }
    }
}

/// 正式送法：節點取自金鑰，不帶任何參數
pub async fn send_via(relay: &crate::relay::Relay, dir: PathBuf, log: impl Fn(&str)) {
    send_pending(&dir, crate::heartbeat::now_ms, || relay.api_status(ACTION, json!({})), |ms| tokio::time::sleep(std::time::Duration::from_millis(ms)), log).await
}

#[cfg(test)]
mod tests;
