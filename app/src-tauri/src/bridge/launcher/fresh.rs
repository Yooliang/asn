//! 手機開新夥伴、後台預留了編號（#2903）：取件指令裡帶 `partner_id`，而且開的是 Claude 視窗時，
//! 開窗之前先產一段全新的對話編號、交給收發橋登記「這段對話是預留的那個編號」（和換班開新對話同一套，`PartnerOps::note_launch_inherit`），
//! 再把 `--session-id <對話編號>` 放進命令列。新視窗一出現就帶著這段對話被認回預留的編號，不走待編號、不向後台要號。
//! 沒帶 `partner_id`（舊後台、非 Claude 引擎）、格式不對、沒接上登記入口：完全維持原來的做法（用名字開窗、事後認人）。
use super::*;
use crate::partner::id::{PartnerId, SessionId};

/// 開窗前登記「對話 → 預留編號」的入口（正式環境接 `PartnerOps::note_launch_inherit`）
pub type InheritHook = Arc<dyn Fn(SessionId, PartnerId) + Send + Sync>;

/// 指令裡的預留編號；沒帶、不是字串、格式不對一律當沒有
pub(super) fn reserved_id(l: &Value) -> Option<PartnerId> {
    l.get("partner_id").and_then(Value::as_str).and_then(|s| s.parse::<PartnerId>().ok())
}

impl Launcher {
    /// 接上開窗前登記的入口（只有橋接上夥伴遠端操作時才有）
    pub fn set_inherit(&self, hook: InheritHook) {
        *self.inherit.lock().unwrap_or_else(|e| e.into_inner()) = Some(hook);
    }

    /// 這筆指令要不要預指定對話編號：要就產編號並**立刻登記**（呼叫端在登記之後才開窗），回要放進命令列的對話編號
    pub(super) fn plan_fresh_session(&self, l: &Value, claude_window: bool) -> Option<String> {
        if !claude_window {
            return None;
        }
        let hook = self.inherit.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
        let id = reserved_id(l)?;
        let sid = crate::rand_id::uuid_v4();
        hook(sid.parse::<SessionId>().ok()?, id);
        Some(sid)
    }

    pub(super) fn inherit_again(&self, l: &Value, session: &str) {
        let hook = self.inherit.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let (Some(hook), Some(id), Ok(sid)) = (hook, reserved_id(l), session.parse::<SessionId>()) {
            hook(sid, id);
        }
    }
}
