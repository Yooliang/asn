//! 夥伴目錄存檔一直讀不成時的提醒（#2479）。
//! 存檔讀成之前名單上的視窗沒有代號，收信與群組訊息都先留著（不退回、不 ack）；讀不成若一直持續，不能無聲無息。
//! - 持續滿 [`STALL_TELL_MS`]：旗標立起來（`Status.partner_directory_fail`，主畫面橫幅依它顯示），並記一行 log；
//!   之後每隔同樣長再記一次。log 只寫原因類別與持續多久，不寫路徑與系統原文。
//! - 讀成了：旗標收掉；講過的話記一行「已恢復」。
//! 版本不認得（Locked）與暫時讀不到（Retry）走同一套。
use super::*;
use crate::partner::store::DiskState;

/// 讀不成持續多久才提醒（毫秒），之後每隔同樣長再記一次 log
const STALL_TELL_MS: u64 = 300_000;

/// 存檔讀不成的累計（只放記憶體）
#[derive(Default)]
pub(super) struct Stall {
    /// 從什麼時候開始一直讀不成
    since: Option<u64>,
    /// 上一次記 log 的時間；`None`＝還沒講過
    told_at: Option<u64>,
}

impl super::Identity {
    pub(in crate::bridge) fn clock_back(&mut self, now: u64) {
        self.stall.since = self.stall.since.map(|t| t.min(now));
        self.stall.told_at = self.stall.told_at.map(|t| t.min(now));
        self.claim.armed.iter_mut().for_each(|(_, at)| *at = (*at).min(now));
    }
}

impl Core {
    pub fn directory_health(&self) -> Arc<crate::bridge::roster_health::DirectoryHealth> {
        self.identity.health.clone()
    }

    /// 每輪讀完存檔後記一筆：讀不成的累計、旗標與 log
    pub(super) fn note_directory_load(&mut self, now: u64) {
        let why = match self.identity.directory.disk_state() {
            DiskState::Retrying => "temporarily unreadable",
            DiskState::Locked => "unknown version",
            DiskState::Ready => return self.note_directory_readable(now),
            // 還沒讀（世代換了或過期）：沒有新消息，不動累計
            DiskState::NotRead => return,
        };
        let stall = &mut self.identity.stall;
        let since = *stall.since.get_or_insert(now);
        let lasted = now.saturating_sub(since);
        if lasted < STALL_TELL_MS {
            return;
        }
        self.identity.health.set_failing(true); // 畫面橫幅：讀不成持續期間一直為真
        if stall.told_at.is_some_and(|at| now.saturating_sub(at) < STALL_TELL_MS) {
            return;
        }
        stall.told_at = Some(now);
        self.log.line(&format!("partner directory still not readable ({why}) for {} min: incoming mail is held (screen banner shown)", lasted / 60_000));
    }

    /// 存檔讀成了：旗標收掉；之前講過的話記一行已恢復
    fn note_directory_readable(&mut self, now: u64) {
        let old = std::mem::take(&mut self.identity.stall);
        self.identity.health.set_failing(false);
        if let (Some(since), Some(_)) = (old.since, old.told_at) {
            self.log.line(&format!("partner directory readable again after {} min", now.saturating_sub(since) / 60_000));
        }
    }
}
