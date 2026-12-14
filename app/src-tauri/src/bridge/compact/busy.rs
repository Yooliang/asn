//! 叫了卻沒動手（那位夥伴正在處理另一個操作，#2990），以及連續遇到忙碌時的退避（#3008）。
//! 第一次忙下一次巡檢就再叫（多半是幾秒的小操作）；之後間隔 1、2、4 分鐘，最多 5 分鐘。手動按「交接」不受影響。
use super::*;

const BUSY_WAIT_FIRST_MS: u64 = 60_000;
const BUSY_WAIT_MAX_MS: u64 = 5 * 60_000;

#[derive(Debug)]
pub(super) struct Deferred {
    /// 第幾個延後的（排序用）
    pub(super) seq: u64,
    /// 連續幾次遇到忙碌
    pub(super) times: u32,
    /// 最後一次是什麼時候叫的（毫秒）
    at: u64,
}

impl Deferred {
    /// 還在等下一次叫的時間。時鐘往回跳時相減會變成很大的數，視為等完了，不會卡住
    pub(super) fn backing_off(&self, now: u64) -> bool {
        let wait = match self.times {
            0 | 1 => 0,
            t => (BUSY_WAIT_FIRST_MS << (t - 2).min(8)).min(BUSY_WAIT_MAX_MS),
        };
        now.wrapping_sub(self.at) < wait
    }
}

impl Tracker {
    /// 叫了卻沒動手：不寄信，自動叫的那次不算叫過這一輪，狀態和 `abandon` 一樣放開
    pub fn postpone(&mut self, sid: &str) {
        let Some(s) = self.sess.get(sid).filter(|s| s.phase == Phase::Handing) else { return };
        if s.auto {
            if let Some(key) = AlertKey::of(None, Some(sid)) {
                self.ledger.unmark_called(&key, s.called_before);
            }
            self.defer_seq += 1;
            let d = Deferred { seq: self.defer_seq, times: s.busy.saturating_add(1), at: s.called_at };
            self.deferred.insert(sid.to_string(), d);
        }
        self.abandon(sid);
    }
}
