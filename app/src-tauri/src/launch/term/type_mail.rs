use super::*;
use crate::launch::claude_screen::input::{empty_prompt, ready_to_enter, released, shows_bypass};
use crate::launch::switch::Os;
use crate::launch::term_view::{sanitize_paste, trim_paste_tail, ENTER_GAP_MS, INPUT_CHUNK_BYTES};

const VERIFY_TRIES: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Typed {
    Skipped(String),
    Sent,
    Unsure(String),
}

fn typed_text(text: &str) -> Option<String> {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned = sanitize_paste(&unified);
    let trimmed = trim_paste_tail(&cleaned);
    (!trimmed.trim().is_empty() && trimmed.len() <= INPUT_CHUNK_BYTES).then(|| trimmed.to_string())
}

impl<R: Runner, F: Fs> TermService<R, F> {
    #[cfg_attr(not(term_host), allow(dead_code))]
    pub(crate) fn type_owner_mail(&self, os: &dyn Os, partner: &PartnerId, session_pid: u32, text: &str, mark: &dyn Fn() -> Result<(), String>) -> Typed {
        let Some(text) = typed_text(text) else { return Typed::Skipped("這封信超過一次貼上的上限，或清理後沒有字".into()) };
        let snap = match self.typing_target(os, partner, session_pid) {
            Ok(s) => s,
            Err(e) => return Typed::Skipped(e),
        };
        if let Err(e) = self.require_empty_prompt(&snap) {
            return Typed::Skipped(e);
        }
        if let Err(e) = mark() {
            return Typed::Skipped(format!("記不下「已嘗試打字」：{e}"));
        }
        let bypass = match self.require_empty_prompt(&snap) {
            Ok(bypass) => bypass,
            Err(e) => return Typed::Skipped(e),
        };
        match self.paste_and_enter(&snap, &text, bypass) {
            Ok(()) => Typed::Sent,
            Err(e) => Typed::Unsure(e),
        }
    }

    fn typing_target(&self, os: &dyn Os, partner: &PartnerId, session_pid: u32) -> Result<SessionSnap, String> {
        let (snap, _) = self.partner_screen_checked(partner, Some(session_pid))?;
        if self.term_of_process(os, session_pid).and_then(|t| self.row_of_term(&t)).as_deref() != Some(snap.id.as_str()) {
            return Err("確認不了這扇窗格裡就是這個 Claude".into());
        }
        if snap.adopted.is_some() || !snap.send_granted {
            return Err("這扇視窗沒有可以代送文字的授權".into());
        }
        Ok(snap)
    }

    fn require_empty_prompt(&self, snap: &SessionSnap) -> Result<bool, String> {
        let (screen, x, y) = self.prompt_screen(snap)?;
        if empty_prompt(&screen, x, y) {
            Ok(shows_bypass(&screen))
        } else {
            Err("輸入框不是空的、畫面認不出來，或忙碌中而且不是略過權限的視窗".into())
        }
    }

    pub(super) fn screen_text(&self, snap: &SessionSnap) -> Result<String, String> {
        let dir = self.dir()?;
        self.wez(&dir).get_text_escapes(&snap.window.sock, snap.pane_id)
    }

    pub(super) fn prompt_screen(&self, snap: &SessionSnap) -> Result<(String, i64, i64), String> {
        let screen = self.screen_text(snap)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let panes = w.list(&snap.window.sock)?;
        let p = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or("這個窗格已經不在了")?;
        Ok((screen, p.cursor_x, p.cursor_y))
    }

    fn paste_and_enter(&self, snap: &SessionSnap, text: &str, bypass: bool) -> Result<(), String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        w.send_input(&snap.window.sock, snap.pane_id, text, true)?;
        let shown = (0..VERIFY_TRIES).any(|_| {
            self.runner.sleep(Duration::from_millis(ENTER_GAP_MS));
            self.screen_text(snap).is_ok_and(|screen| ready_to_enter(&screen, text, bypass))
        });
        if !shown {
            return Err("貼上後輸入框的內容對不上，沒有按 Enter".into());
        }
        w.send_enter(&snap.window.sock, snap.pane_id)?;
        let left = (0..VERIFY_TRIES).any(|_| {
            self.runner.sleep(Duration::from_millis(ENTER_GAP_MS));
            self.screen_text(snap).is_ok_and(|screen| released(&screen, text))
        });
        if !left {
            return Err("按了 Enter，但看不出有沒有送出".into());
        }
        Ok(())
    }
}
