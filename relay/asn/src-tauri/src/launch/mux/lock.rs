//! 啟動鎖：同一時間只有一個程序在起終端服務，過期的鎖會被清掉。
use super::*;

/// 啟動鎖：`create_new` 拿到才算，內容寫「pid 建立時間」。過期看**寫鎖的那個程序還在不在**（建立時間對得上），不看檔案時間；
/// 內容還沒寫好（空的、看不懂）才退回看檔案時間（超過 `LOCK_STALE`）。
/// 清過期的鎖時先改名到自己的暫存名、再讀一次，內容跟判過期時一樣才刪；不一樣（別人剛清掉舊鎖、建了自己的新鎖）就改回去。
/// 這樣兩個 ASN 同時判定過期時，後到的那個不會把先到那個的新鎖刪掉（#606 審查）。離開時刪掉
pub(super) struct StartLock(pub(super) PathBuf);

impl StartLock {
    pub(super) fn acquire(p: &Path, r: &dyn Runner) -> Result<Self, String> {
        Self::acquire_within(p, r, tries(START_WAIT))
    }
    /// 別人拿著就立刻回錯，不等
    pub(super) fn try_acquire(p: &Path, r: &dyn Runner) -> Result<Self, String> {
        Self::acquire_within(p, r, 0)
    }
    pub(super) fn acquire_within(p: &Path, r: &dyn Runner, mut left: u32) -> Result<Self, String> {
        let me = std::process::id();
        let mine = format!("{me} {}", r.started_ms(me).unwrap_or(0));
        loop {
            match std::fs::OpenOptions::new().write(true).create_new(true).open(p) {
                Ok(mut f) => {
                    use std::io::Write;
                    let _ = f.write_all(mine.as_bytes());
                    return Ok(StartLock(p.to_path_buf()));
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let seen = std::fs::read_to_string(p).unwrap_or_default();
                    if lock_stale(p, &seen, r) {
                        let tmp = p.with_file_name(format!("start.lock.stale.{me}"));
                        if std::fs::rename(p, &tmp).is_ok() {
                            if std::fs::read_to_string(&tmp).unwrap_or_default() == seen {
                                let _ = std::fs::remove_file(&tmp);
                            } else if std::fs::rename(&tmp, p).is_err() {
                                let _ = std::fs::remove_file(&tmp);
                            }
                        }
                        continue;
                    }
                    if left == 0 {
                        return Err("另一個 ASN 正在啟動終端服務，等太久了；請稍後再試".into());
                    }
                    left -= 1;
                    r.sleep(POLL);
                }
                Err(e) => return Err(format!("拿終端服務啟動鎖失敗：{e}")),
            }
        }
    }
}

/// 鎖過期了沒：內容是「pid 建立時間」就看那個程序還在不在；內容還沒寫好就看檔案時間
pub(super) fn lock_stale(p: &Path, content: &str, r: &dyn Runner) -> bool {
    let mut it = content.split_whitespace();
    match (it.next().and_then(|x| x.parse::<u32>().ok()), it.next().and_then(|x| x.parse::<u64>().ok())) {
        (Some(pid), Some(at)) => r.started_ms(pid) != Some(at),
        _ => std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|m| m.elapsed().ok()).is_some_and(|age| age >= LOCK_STALE),
    }
}

impl Drop for StartLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
