//! 喚醒目錄沒有列的離線夥伴（#2706）：開窗前把「這段對話屬於這一位」交給收發橋，橋在每輪認人之前寫進夥伴目錄，
//! 新視窗帶著這段對話出現時就認回同一個代號，夥伴不會分裂成兩位。
//! 遠端操作這一側沒有寫目錄的權杖，只放待寫清單；寫入口是 `PartnerDirectory::inherit`（寫目錄只有收發橋，見唯一出口）。
use super::*;
use crate::bridge::handover_next;
use crate::partner::id::SessionId;

/// 還沒被收發橋取走的登記最多留幾筆（目錄一直讀不成時不會無限長大；超過就丟最舊的）
const INHERIT_MAX: usize = 50;

impl PartnerOps {
    /// 喚醒目錄沒有列的夥伴（代號 `id`）時的守門：這段對話在這台電腦若記在另一位名下（對話對應或別位的列），回要給使用者看的失敗。
    /// 後台名冊與本機各說各的時候，寧可不開、請使用者開新夥伴，也不讓代號對到別人的對話。
    /// `inherit` 是 None（目錄有列的喚醒）不檢查。目錄存檔還沒讀成（暫時讀不到、較新版本寫的、還沒讀）時對話對照是空的，
    /// 「沒記在別位名下」不是真的：不開，回 `addressed::not_ready_reason` 的那一句（會自己好的叫人稍後再試，較新版本寫的叫人先更新；
    /// 沒接目錄當作會自己好）。進來之前 `unlisted_resume` 已經擋過一次，這裡不靠它：這個守門自己的答案要可信
    pub(super) fn refuse_foreign_session(&self, id: &PartnerId, inherit: Option<&SessionId>) -> Option<OpResult> {
        let session = inherit?;
        let Some(directory) = self.directory.lock().unwrap().clone() else {
            self.log.line("resume refused: no partner directory is attached, cannot tell whether the session belongs to another partner");
            return Some(failed(addressed::DIRECTORY_NOT_READY));
        };
        if let Some(why) = addressed::not_ready_reason(directory.disk_state()) {
            self.log.line("resume refused: the partner directory is not loaded yet, cannot tell whether the session belongs to another partner");
            return Some(failed(why));
        }
        let foreign = directory.session_holders(session).iter().any(|holder| holder != id);
        if foreign {
            self.log.line("resume refused: the session is recorded under another partner on this computer");
        }
        foreign.then(|| failed(SESSION_OWNED))
    }

    /// 開窗前登記：這段對話是代號 `id` 那一位
    pub(super) fn note_inherit(&self, session: SessionId, id: &PartnerId) {
        self.put_back_inherit(session, id.clone());
    }

    pub(super) fn note_handover_next(&self, id: &PartnerId, old: &str, new: &SessionId) {
        #[cfg(desktop)]
        if let Err(e) = crate::launch::term::inherit_talk(old, &new.to_string()) {
            self.log.line(&e);
        }
        let Some(dir) = self.env.handover_next_dir() else { return };
        if let Err(e) = handover_next::note(&dir, &self.now_id(id), old, new, self.env.now_ms()) {
            self.log.line(&format!("{} save failed: {e}", handover_next::FILE));
        }
    }

    /// 收發橋接上時（#3070）：上一次程序還沒寫進目錄的登記，從檔案補回待寫清單
    pub(crate) fn replay_handover_next(&self) {
        let Some(dir) = self.env.handover_next_dir() else { return };
        for n in handover_next::load(&dir, self.env.now_ms()) {
            if let (Ok(session), Ok(id)) = (n.new.parse(), n.partner_id.parse()) {
                self.put_back_inherit(session, id);
            }
        }
    }

    pub(crate) fn settle_handover_next(&self, entries: &[crate::bridge::known::KnownEntry]) {
        let Some(dir) = self.env.handover_next_dir() else { return };
        if let Err(e) = handover_next::settle(&dir, entries, |id| self.now_id(id)) {
            self.log.line(&format!("{} save failed: {e}", handover_next::FILE));
        }
    }

    pub(crate) fn take_inherits(&self) -> Vec<(SessionId, PartnerId)> {
        let waiting = std::mem::take(&mut *self.inherits.lock().unwrap_or_else(|e| e.into_inner()));
        waiting.into_iter().map(|(session, id)| (session, self.now_id(&id))).collect()
    }

    pub(super) fn now_id(&self, id: &PartnerId) -> PartnerId {
        self.directory.lock().unwrap().as_ref().map_or_else(|| id.clone(), |d| d.now_id(id))
    }

    pub(crate) fn put_back_inherit(&self, session: SessionId, id: PartnerId) {
        let mut waiting = self.inherits.lock().unwrap_or_else(|e| e.into_inner());
        if waiting.iter().any(|(s, p)| *s == session && *p == id) {
            return;
        }
        waiting.push((session, id));
        if waiting.len() > INHERIT_MAX {
            waiting.remove(0);
        }
    }
}
