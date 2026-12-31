use super::known::collides;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::PartnerId;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

#[derive(Default)]
pub struct RosterHealth {
    failing: AtomicBool,
    seats: Mutex<Option<Vec<(PartnerId, Option<String>)>>>,
    retrying: AtomicBool,
    retry_req: AtomicBool,
}

/// 系統告警代寄的狀態（#2440）：同一種機制（失敗旗標、畫面按「重試」、橋端取走要求），不另寫第二份
pub type SysAlertHealth = RosterHealth;

/// 夥伴資料同步連續失敗的狀態（#2559）：同一種機制，不另寫第二份
pub type PartnerSyncHealth = RosterHealth;

/// 夥伴目錄存檔一直讀不成、收信暫停的狀態（#2479）：同一種機制，只用 `failing`（沒有「重試」，橋每輪自己重讀）
pub type DirectoryHealth = RosterHealth;

impl RosterHealth {
    pub fn failing(&self) -> bool {
        self.failing.load(Ordering::SeqCst)
    }

    pub(crate) fn set_seats(&self, seats: Vec<(PartnerId, Option<String>)>) {
        *self.seats.lock().unwrap() = Some(seats);
    }

    pub fn nobody_at(&self, directory: &PartnerDirectory, address: &str) -> bool {
        let seats = self.seats.lock().unwrap();
        let Some(seats) = seats.as_ref().filter(|_| !address.trim().is_empty()) else { return false };
        let by_alias = |a: &str| seats.iter().filter(|(_, alias)| alias.as_deref().is_some_and(|x| collides(x, a))).map(|(id, _)| id.clone()).collect();
        let hits = super::core::ids_at(directory, None, address, by_alias);
        !seats.iter().any(|(id, _)| hits.contains(id))
    }

    pub fn retrying(&self) -> bool {
        self.retrying.load(Ordering::SeqCst)
    }

    pub(crate) fn set_failing(&self, on: bool) {
        self.failing.store(on, Ordering::SeqCst);
    }

    /// 畫面按「重試」：目前沒有重傳在進行才收下（回 true）；已經在重傳就回 false、不多觸發
    pub fn request_retry(&self) -> bool {
        if self.retrying.swap(true, Ordering::SeqCst) {
            return false;
        }
        self.retry_req.store(true, Ordering::SeqCst);
        true
    }

    /// 橋端：有沒有待處理的重試要求（取走就清掉）
    pub(crate) fn take_retry(&self) -> bool {
        self.retry_req.swap(false, Ordering::SeqCst)
    }

    /// 橋端：這一次重傳做完（成功或失敗都要呼叫），按鈕才會恢復可按
    pub(crate) fn finish_retry(&self) {
        self.retrying.store(false, Ordering::SeqCst);
    }
}
