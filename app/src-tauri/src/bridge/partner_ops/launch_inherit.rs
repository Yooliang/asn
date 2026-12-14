//! 手機開新夥伴、後台已預留編號（#2903）：遠端開窗在開視窗之前，把「這段新對話是預留的那個編號」交給收發橋（沿用換班的 `note_inherit`），
//! 新視窗帶著這段對話出現時，認人第 1 步就認回預留的編號，不會當成新夥伴發暫時號、向後台另要一個。
//! 另外記下這段對話「還在等視窗出現」：視窗出現的頭一輪可能只認得到程序或終端、對話編號晚一輪才讀得到，
//! 這段空檔收發橋不替沒有對話編號的新視窗向後台要號（見 `bridge/core/identity/hold.rs`）。
use super::*;
use crate::partner::id::SessionId;

/// 還在等視窗出現的登記最多留幾筆（開窗一直失敗時不會無限長大；超過就丟最舊的）
const ARMED_MAX: usize = 20;

impl PartnerOps {
    /// 開窗前登記：這段新對話是預留的編號 `id`；同一筆也記進「等視窗出現」。順序：一定要在開視窗之前呼叫
    pub(crate) fn note_launch_inherit(&self, session: SessionId, id: &PartnerId) {
        {
            let mut armed = self.launch_armed.lock().unwrap_or_else(|e| e.into_inner());
            armed.push(session.clone());
            if armed.len() > ARMED_MAX {
                armed.remove(0);
            }
        }
        self.note_inherit(session, id);
    }

    /// 收發橋每輪取走新登記的「等視窗出現」
    pub(crate) fn session_paired(&self, session: &str) -> bool {
        let Some(directory) = self.directory.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return true };
        let Ok(sid) = session.parse::<SessionId>() else { return true };
        directory.list().iter().any(|p| p.session.as_ref() == Some(&sid) && p.presence != crate::partner::record::Presence::AwaitingConfirm)
    }

    pub(crate) fn take_launch_armed(&self) -> Vec<SessionId> {
        std::mem::take(&mut *self.launch_armed.lock().unwrap_or_else(|e| e.into_inner()))
    }
}
