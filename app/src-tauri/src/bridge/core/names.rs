//! 名字相關的接線：每輪讀本機視窗清單、寫給 asn-cli 的名字對照檔，以及測試用的名單輔助。
//!
//! 夥伴的現名與顯示名都記在夥伴目錄裡（`directory.wire_name(id)`、`directory.display_of(id)`），查它要拿代號；
//! 這裡不再有「名字 → 現名／顯示名」的換算表。
use super::*;
use crate::bridge::name_files;

impl Core {
    /// 這一輪的本機視窗清單（不排除任何視窗，見 `roster::read_local_all`）。監看與名單回報每一輪各只呼叫一次，
    /// 兩次讀檔之間的改名或寫到一半的檔不會讓兩邊對不起來。`mark_elevated` 為假就不查系統管理員標記
    pub(super) fn read_local_round(&self, mark_elevated: bool, now: u64) -> Option<Vec<Window>> {
        let (alive, is_claude) = (self.alive.clone(), self.claude_check.clone());
        roster::read_local_all(&self.cfg.sessions_dir, &self.cfg.status_dir, |p, _| alive(p) && is_claude(p), &|p| mark_elevated && (self.elevated_check)(p), now)
    }

    /// 把這一輪「顯示名和現名不同」的視窗寫成給視窗裡 asn-cli 讀的對照檔（唯一的寫入口在 `name_files::sync`）。
    /// 名單與目錄記的是同一個名字時沒有東西要寫，殘檔會被清掉。寫失敗只記 log（同一個原因記一次），不影響送達
    pub(super) fn write_name_files(&mut self) {
        let created = self.created.clone();
        let bridge = name_files::Bridge::this_process(&*created);
        let entries = name_files::entries_for(&self.roster, &self.directory_handle(), bridge, &*created);
        match name_files::sync(&self.cfg.work_dir, &entries) {
            Ok(()) => self.name_files_err = None,
            Err(e) => {
                if self.name_files_err.as_deref() != Some(e.as_str()) {
                    self.log.line(&format!("name files not written (windows keep using their own names): {e}"));
                }
                self.name_files_err = Some(e);
            }
        }
    }

    /// 群組成員（後台存的 `節點~名字`）要交給哪個視窗：取出成員字串裡的視窗名，再套引擎別名（Aegis 成員代號等）。
    /// 沒有對應視窗的成員（節點本身的成員）回空字串。只用在「找視窗」；對後台讀訊息的 `as_agent` 仍用成員字串裡原本的名字（後台認的是它）
    pub(super) fn member_target(&self, id: &str, member: &str) -> String {
        let window = rooms::member_window(member);
        if window.is_empty() {
            return window;
        }
        self.canonical_target(id, &window)
    }

    /// 測試用：橋用來算「某個程序的啟動時間」的那個函式（正式值是 `heartbeat::process_started_ms`）
    #[cfg(test)]
    pub fn test_created_ms(&self, pid: u32) -> Option<u64> {
        (self.created)(pid)
    }

    /// 測試用：橋寫對照檔時帶的「自己」的程序編號與啟動時間
    #[cfg(test)]
    pub fn test_bridge_stamp(&self) -> name_files::Bridge {
        name_files::Bridge::this_process(&*self.created)
    }
}
