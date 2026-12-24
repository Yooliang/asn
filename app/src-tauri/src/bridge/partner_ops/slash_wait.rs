use super::*;

const DIALOG_POLLS: u32 = 3;
const MOVED_WAIT_MS: u64 = 3_000;

pub(super) fn dialog_text(cmd: &str, sets_model: bool) -> String {
    if sets_model {
        return "Claude 正在問你要不要切換模型，請到那個視窗回答；按了同意就會換。沒回答之前，他看不到新的訊息。".into();
    }
    format!("{cmd} 在電腦上的視窗打開了一個畫面，內容這裡看不到。請到那個視窗按 Esc 關掉；沒關之前，他看不到新的訊息。")
}

pub(super) fn moved_text(cmd: &str, command: &str) -> String {
    if matches!(command, "clear" | "reset" | "new") {
        return format!("已執行 {cmd}，對話已清空");
    }
    format!("已執行 {cmd}，視窗換到另一段對話了")
}

impl PartnerOps {
    pub(super) fn opened_dialog(&self, pid: u32, started: u64) -> impl FnMut() -> bool + '_ {
        let mut polls = 0;
        move || {
            let open = roster::read_session_wait(&self.dirs.sessions, pid).is_some_and(|w| w.status.as_deref() == Some("waiting") && w.waiting_for.as_deref() == Some("dialog open") && w.since >= started);
            polls = if open { polls + 1 } else { 0 };
            polls >= DIALOG_POLLS
        }
    }

    pub(super) fn moved_on(&self, sid: &str, pid: u32) -> bool {
        switch::wait_until(self.env.os(), MOVED_WAIT_MS, 500, || self.session_rec(pid).is_some_and(|s| s.get("sessionId").and_then(Value::as_str).is_some_and(|now| now != sid)))
    }
}
