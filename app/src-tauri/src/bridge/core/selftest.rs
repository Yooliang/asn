//! 轉交原文替換的啟動自我測試接進橋（#780 第二段）。探針本身在 forward_selftest.rs。
//! 開了 ASN_FORWARD_EXACT 才會跑：這一版 claude 的版本和通過紀錄一樣就直接算通過，否則在背景跑探針（約 20 秒，不用登入、不花額度）。
//! 通過才讓原文替換生效；沒通過（內容不同）或測不了，轉交一律走舊辦法，log 寫明，一小時後再試；通過後每小時也重看一次版本，CLI 換版了就重測。
use super::super::forward_selftest::{self, Outcome};
use super::*;

const RETRY_MS: u64 = 3_600_000;

/// 自我測試的做法：回（claude 版本, 結果）。會阻塞，在背景執行緒跑；測試時換成假的
pub type SelftestFn = Arc<dyn Fn(&str, &std::path::Path) -> (Option<String>, Outcome) + Send + Sync>;

pub fn real_selftest(claude: &str, dir: &std::path::Path) -> (Option<String>, Outcome) {
    let Some(ver) = forward_selftest::claude_version(claude) else {
        return (None, Outcome::Unrun("讀不到 claude 的版本".into()));
    };
    let asn = env!("CARGO_PKG_VERSION");
    if forward_selftest::passed_for(dir, &ver, asn) {
        return (Some(ver), Outcome::Passed("recorded".into()));
    }
    let free = free_memory();
    if forward_selftest::too_little_memory(free) {
        return (Some(ver), Outcome::Unrun(format!("空記憶體只剩 {} MB（低於 3 GB），先不開兩個 claude 測", free.unwrap_or(0) / 1024 / 1024)));
    }
    let o = forward_selftest::probe(claude, dir, std::time::Duration::from_secs(60));
    if matches!(o, Outcome::Passed(_)) {
        let _ = forward_selftest::save_passed(dir, &ver, asn, crate::heartbeat::now_ms());
    }
    (Some(ver), o)
}

/// 改寫沒套上而把原文替換標成未驗證之後，這麼久內不再因為別封的 not-applied 重複觸發重測（毫秒）
const REINVALIDATE_GAP_MS: u64 = 600_000;

impl Core {
    /// hook 改寫沒套上（not-applied）：這一封改走退回重打（整封核對與短版保護照舊）；
    /// 原文替換立刻標成未驗證、刪掉通過紀錄、馬上重測（不等一小時），重測通過才恢復。
    /// 防震盪：已經未驗證（重測中或失敗後的一小時等待期）不再重設；測試正在跑就不重複開；剛重測過的十分鐘內不重複觸發；強制生效或沒有自我測試時只管這一封
    pub(super) fn exact_rewrite_failed(&mut self, id: &str) {
        self.rotate.short.skip_exact(id);
        super::forward_gate::remove_body(&self.cfg.work_dir, id);
        super::forward_gate::remove_applied(&self.cfg.work_dir, id);
        if !self.cfg.forward_exact || !self.cfg.forward_hook || self.cfg.forward_exact_unverified {
            self.log.line(&format!("forward-exact: rewrite not applied id={id}: selftest is off or forced, only this mail goes back to retyping"));
            return;
        }
        if !self.exact_verified {
            self.log.line(&format!("forward-exact: rewrite not applied id={id}: already unverified (retest running or waiting), this mail goes back to retyping"));
            return;
        }
        let since = self.now.saturating_sub(self.rotate.short.invalidated_at);
        if self.rotate.short.invalidated_at != 0 && since < REINVALIDATE_GAP_MS {
            self.log.line(&format!("forward-exact: rewrite not applied id={id}: retested {}s ago, not retesting again, this mail goes back to retyping", since / 1000));
            return;
        }
        self.exact_verified = false;
        self.rotate.short.invalidated_at = self.now;
        // 通過紀錄不能再信：刪掉，重測才會真的跑探針（不然同一版本一直拿舊紀錄「通過」）；刪不掉也只是多一次用舊紀錄，下次 not-applied 再處理
        let _ = std::fs::remove_file(self.cfg.work_dir.join(forward_selftest::SELFTEST_FILE));
        if self.selftest_busy {
            self.log.line(&format!("forward-exact: rewrite not applied id={id}: marked unverified (all forwards retype from now), selftest already running, not starting another"));
        } else {
            self.selftest_next_at = self.now;
            self.log.line(&format!("forward-exact: rewrite not applied id={id}: marked unverified (all forwards retype from now), rerunning the selftest now"));
        }
    }

    pub async fn selftest_tick(&mut self, now: u64) {
        // 沒開、沒有 hook、或開發機強制生效（跳過自我測試）：不測
        if !self.cfg.forward_exact || !self.cfg.forward_hook || self.cfg.forward_exact_unverified {
            return;
        }
        let done = self.selftest_slot.lock().unwrap().take();
        if let Some((ver, o)) = done {
            self.selftest_busy = false;
            self.selftest_next_at = now + RETRY_MS;
            let v = ver.unwrap_or_else(|| "?".into());
            match o {
                Outcome::Passed(how) => {
                    if !self.exact_verified {
                        self.log.line(&format!("forward-exact selftest passed claude={v} {how}"));
                    }
                    self.exact_verified = true;
                }
                Outcome::Failed(why) => {
                    self.log.line(&format!("forward-exact selftest FAILED claude={v}: {why}（轉交走舊辦法，一小時後再試）"));
                    self.exact_verified = false;
                }
                Outcome::Unrun(why) => {
                    self.log.line(&format!("forward-exact selftest 未驗 claude={v}: {why}（轉交走舊辦法，一小時後再試）"));
                    self.exact_verified = false;
                }
            }
            return;
        }
        if self.selftest_busy || now < self.selftest_next_at {
            return;
        }
        self.selftest_busy = true;
        let (slot, src, claude, dir) = (self.selftest_slot.clone(), self.selftest_src.clone(), self.cfg.claude_bin.clone(), self.cfg.work_dir.clone());
        tokio::task::spawn_blocking(move || {
            let r = src(&claude, &dir);
            *slot.lock().unwrap() = Some(r);
        });
    }
}

pub(super) fn free_memory() -> Option<u64> {
    #[cfg(term_host)]
    return crate::launch::term::free_memory_bytes();
    #[cfg(not(term_host))]
    None
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn _8607_沒畫面的建置也讀得到空記憶體() {
    assert!(free_memory().is_some());
}
