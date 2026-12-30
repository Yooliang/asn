//! #3065：重開時開窗格逾時、而且確認新視窗沒開成，用同一份啟動計畫再開一次（只一次；迴圈在 basic_ops 的 `reopen`）。
//! 任一項確認不了就照舊回「未確認」：寧可不重開，也不讓同一段對話開出兩扇。
use super::*;

/// 兩次都確認沒開成時回的話。「新視窗兩次開啟失敗」是畫面認出「再按一次也沒用」的那幾個字
/// （app/ui/lib/partner/partner-ops.mjs 的 NOT_OPENED_TWICE_HEAD，有測試對照），改字要兩邊一起改
pub(super) const NOT_OPENED_TWICE: &str = "舊視窗已關閉，新視窗兩次開啟失敗。按「喚醒」可接回原本的對話";

/// 舊視窗已經關了、新視窗沒開起來的失敗：結果帶 `old_closed`，自動交接據此改寄「沒確認到新視窗」那一封
/// （沒有舊視窗可叫，不能寄「之後用量再快滿時再叫它交接一次」）
pub(super) fn failed_after_close(detail: impl Into<String>) -> OpResult {
    let mut r = failed(detail);
    r.result = Some(json!({ "old_closed": true }));
    r
}

/// 這個結果是不是 `failed_after_close` 回的
pub(super) fn left_without_window(r: &OpResult) -> bool {
    r.status == "failed" && r.result.as_ref().is_some_and(|v| v["old_closed"] == true)
}

impl PartnerOps {
    /// 開窗回「暫時接不回」又一直沒看到新視窗時問：`conversation`（新視窗命令列帶的對話編號）那一扇確定沒開成嗎？
    /// 三項都成立才算：終端對照表沒有這段對話的列、沒有活著的視窗在用它、`t` 原本那段對話也沒有別的視窗開著
    pub(super) fn surely_not_opened(&self, t: &switch::Target, conversation: &str) -> bool {
        // 先問便宜的那一項：列還在就不用掃程序表
        if !self.env.parked_spawn_dropped(conversation) || !crate::claude_dirs::complete(&self.dirs.sessions) {
            return false;
        }
        let os = self.env.os();
        crate::launch::live_process::session_holders(os, &os.processes(), &console::read_every_session(&self.dirs.sessions), conversation, None).is_empty() && self.still_open_note(t).is_none()
    }
}
