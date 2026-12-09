//! 電腦版意外關閉之後，開起來時通知本人一次（#3217）。
//!
//! 起因：asn.exe 因記憶體用盡被系統中止，沒有守護（預設關）也沒有任何通知，夥伴全部離線，要等人發現。
//! 做法：新程序開起來時（`note_start` 清記號之前）看上次留下的痕跡——心跳檔裡的程序已不在、沒有「正常結束」記號、
//! 不是安裝程式動的手、也不是 ASN 自己重開（`--after-pid`）——就是上次意外結束。判定的當下寫一個記號檔，
//! 等後台連得上再送 `app_crash_notice`（整台電腦的事，不帶視窗名、不帶文字，文字固定在後台）。
//! 一次啟動只判定一次；後台有結果就刪記號，連不上或後台寄不出才一分鐘後再試，一小時還送不出就放棄、記一行 log。
//! 斷電、強制關機也算意外關閉（本來就沒有機會留下正常結束記號）。
//!
//! 每一個沒做成的地方都會在 ui.log 留一行白話：寫不下記號、記號壞掉、太久以前的當掉不報、記號刪不掉。
use super::{installing_at, note_start, read_alive, user_quit, Alive, INSTALLING_FILE};
use serde_json::{json, Value};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const MARK_FILE: &str = "crash-notice";
/// 安裝程式裝完留在安裝資料夾的記號（installer-hooks.nsh 的 POSTINSTALL 寫；和守護用的 `asn-installing` 是兩回事，
/// 守護的那個裝完就刪，這個留到新版開起來判定完才刪）。檔名要和 installer-hooks.nsh 一致（有測試核對）
pub const INSTALLED_FILE: &str = "asn-installed";
/// 「剛裝過」記號超過這麼久就當作不存在，殘留的不能永遠壓住真的當機
pub const INSTALLED_STALE_MS: u64 = 24 * 3_600_000;
/// 記號超過這麼久還沒送出去就放棄（網路一直不通；通知已經過時）
pub const GIVE_UP_MS: u64 = 3_600_000;
pub const RETRY_MS: u64 = 60_000;
/// 最後一次心跳比現在早超過這麼久，就不再說「剛才意外關閉」：太久以前的事，通知寫「剛才」會說謊
pub const TOO_OLD_MS: u64 = 6 * 3_600_000;
pub const ACTION: &str = "app_crash_notice";
const HOUR_MS: u64 = 3_600_000;

/// 上次是怎麼結束的
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Last {
    /// 正常結束、第一次開、舊的還在跑、安裝程式動的手、ASN 自己重開
    Normal,
    /// 意外關閉
    Crashed,
    /// 看起來是意外關閉，但已是很久以前的事
    TooOld,
}

/// 判斷上次是不是意外結束（純函式）。`running`＝心跳檔的程序還活著而且確實是 asn.exe；
/// `installing`＝安裝程式動的手；`relaunched`＝這個新程序是 ASN 自己重開的（帶 `--after-pid`）
pub fn judge(alive: Option<Alive>, me: u32, now: u64, running: bool, installing: bool, user_quit: bool, relaunched: bool) -> Last {
    let Some(a) = alive.filter(|a| a.pid != me) else { return Last::Normal };
    if running || installing || user_quit || relaunched {
        return Last::Normal;
    }
    if now.saturating_sub(a.t) > TOO_OLD_MS { Last::TooOld } else { Last::Crashed }
}

fn mark_path(dir: &Path) -> PathBuf {
    dir.join(MARK_FILE)
}

fn file_ms(p: &Path) -> Option<u64> {
    std::fs::metadata(p).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

/// 安裝程式裝完的記號：修改時間不早於舊程序最後一次心跳（＝心跳之後才裝的，舊程序是被安裝程式帶走的），而且沒超過一天
pub fn installed_after(marker: &Path, heartbeat_ms: u64, now: u64) -> bool {
    file_ms(marker).is_some_and(|t| t >= heartbeat_ms && now.saturating_sub(t) <= INSTALLED_STALE_MS)
}

/// 刪檔；本來就不在不算，刪不掉記一行（`what`＝這個檔是什麼）
fn drop_file(p: &Path, what: &str, log: &impl Fn(&str)) {
    match std::fs::remove_file(p) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => log(&format!("{what}刪不掉（{e}）")),
    }
}

/// 判定的結果
#[derive(Debug, PartialEq, Eq)]
pub enum Mark {
    /// 不是意外關閉
    Not,
    /// 是，記號已寫
    Written,
    /// 是，但已是很久以前的事（約幾小時前），不通知
    TooOld(u64),
    /// 是，但記號寫不下（原文錯誤），這次不會通知
    Failed(String),
}

/// 開起來時、`note_start` 之前判定：`exe_dir`＝asn.exe 所在的安裝資料夾（看安裝記號用；測試放暫存資料夾）
pub fn mark_if_crashed(dir: &Path, me: u32, relaunched: bool, exe_dir: Option<&Path>, now: u64) -> Mark {
    let alive = read_alive(dir);
    let running = alive.is_some_and(|a| crate::heartbeat::pid_alive(a.pid) && crate::heartbeat::is_asn_process(a.pid) == Some(true));
    let installing = exe_dir.is_some_and(|d| installing_at(&d.join(INSTALLING_FILE)))
        || alive.zip(exe_dir).is_some_and(|(a, d)| installed_after(&d.join(INSTALLED_FILE), a.t, now));
    match judge(alive, me, now, running, installing, user_quit(dir), relaunched) {
        Last::Normal => Mark::Not,
        Last::TooOld => Mark::TooOld(alive.map_or(0, |a| now.saturating_sub(a.t)) / HOUR_MS),
        Last::Crashed => match crate::settings::atomic::write(&mark_path(dir), now.to_string().as_bytes(), crate::settings::atomic::STATE) {
            Ok(()) => Mark::Written,
            Err(e) => Mark::Failed(e.to_string()),
        },
    }
}

/// 開機的整段（`note_start` 之前判定、之後才清痕跡，順序在這一個函式裡，有測試真的跑一遍）：
/// 判成意外結束就寫記號、在 ui.log 記一行；「剛裝過」記號判完就刪（只用一次）；最後 `note_start`
pub fn boot(dir: &Path, me: u32, relaunched: bool, exe_dir: Option<&Path>, now: u64, log: impl Fn(&str)) {
    match mark_if_crashed(dir, me, relaunched, exe_dir, now) {
        Mark::Not => {}
        Mark::Written => log("上次電腦版是意外關閉的（沒有正常結束記號），開起來後會通知本人一次"),
        Mark::TooOld(h) => log(&format!("上次電腦版是意外關閉的，但已是約 {h} 小時前的事，不通知本人")),
        Mark::Failed(e) => log(&format!("上次電腦版是意外關閉的，但通知記號寫不進去，這次不會通知本人（{e}）")),
    }
    if let Some(d) = exe_dir {
        drop_file(&d.join(INSTALLED_FILE), "安裝完成的記號", &log);
    }
    note_start(dir, me, now);
}

/// 正式的開機入口（lib.rs 呼叫）：取現在時間與安裝資料夾，交給 `boot`
pub fn on_start(dir: &Path, me: u32, relaunched: bool, log: impl Fn(&str)) {
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    boot(dir, me, relaunched, exe_dir.as_deref(), crate::heartbeat::now_ms(), log);
}

/// 一次嘗試的結果：刪記號結束（附一行 log）或稍後再試
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    Done(String),
    Retry(String),
}

/// 後台的回覆怎麼處理（純函式）：200 看 `notify`——`failed`（後台寄通知失敗）當暫時性、稍後再試，其餘（已寄、限流、沒有擁有者）都算有結果；
/// 403／404／500 等（節點停用、舊後台、新後台套舊資料庫）只記一行不重試；502／503／504 與連不上當暫時性，稍後再試
pub fn step_of(r: Result<(u16, Value), String>) -> Step {
    match r {
        Ok((200, v)) => match v.get("notify").and_then(Value::as_str) {
            Some("failed") => Step::Retry("電腦版上次意外關閉：後台寄通知失敗，稍後再試".into()),
            Some("sent") => Step::Done("電腦版上次意外關閉：已請後台通知本人".into()),
            Some("rate_limited") => Step::Done("電腦版上次意外關閉：短時間內已通知過本人，這次不再重複通知".into()),
            Some("skipped") => Step::Done("電腦版上次意外關閉：這台沒有綁定擁有者，沒有通知".into()),
            other => Step::Done(format!("電腦版上次意外關閉：後台回了沒見過的結果（{}），不再重試", other.unwrap_or("沒有結果"))),
        },
        Ok((s @ (502 | 503 | 504), _)) => Step::Retry(format!("電腦版上次意外關閉：後台暫時回 {s}，稍後再試")),
        Ok((s, _)) => Step::Done(format!("電腦版上次意外關閉：後台回 {s}，只留本機紀錄，不重試")),
        Err(e) => Step::Retry(format!("電腦版上次意外關閉：通知送不出去（{e}），稍後再試")),
    }
}

/// 讀記號裡的時間。沒有記號回 None（什麼都不做）；讀不出來、內容壞掉都記一行、刪掉記號、回 None，不能每次啟動都靜默略過
fn read_since(dir: &Path, log: &impl Fn(&str)) -> Option<u64> {
    let p = mark_path(dir);
    let text = match std::fs::read_to_string(&p) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            log(&format!("電腦版上次意外關閉：通知記號讀不出來（{e}），不再通知"));
            drop_file(&p, "通知記號", log);
            return None;
        }
    };
    match text.trim().parse::<u64>() {
        Ok(n) => Some(n),
        Err(_) => {
            log("電腦版上次意外關閉：通知記號的內容壞了，已刪掉，不再通知");
            drop_file(&p, "通知記號", log);
            None
        }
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
    let Some(since) = read_since(dir, &log) else { return };
    loop {
        if now().saturating_sub(since) > GIVE_UP_MS {
            drop_file(&mark_path(dir), "通知記號", &log);
            log("電腦版上次意外關閉：過了一小時還送不出通知，不再送");
            return;
        }
        match step_of(call().await) {
            Step::Done(l) => {
                drop_file(&mark_path(dir), "通知記號（下次開起來可能再通知一次）", &log);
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
