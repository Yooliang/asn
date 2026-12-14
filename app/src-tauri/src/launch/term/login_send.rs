use super::*;
use crate::launch::claude_screen::input::{empty_prompt_under_login, login_released, login_typed};
use crate::launch::claude_screen::{classify, login_needs_command, ClaudeScreen, PromptText, LOGIN_COMMAND};
use crate::launch::term_view::ENTER_GAP_MS;

const VERIFY_TRIES: usize = 10;

pub(super) const LOGIN_NOT_TYPED: &str = "輸入框的內容對不上，沒有按 Enter";

pub(super) const LOGIN_UNSURE: &str = "按了 Enter，但看不出有沒有送出";

pub(super) const LOGIN_CHANGED: &str = "畫面變了，沒有送出登入";

impl<R: Runner, F: Fs> TermService<R, F> {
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

    pub(super) fn login_prompt_empty(&self, snap: &SessionSnap) -> bool {
        self.prompt_screen(snap).is_ok_and(|(screen, x, y)| empty_prompt_under_login(&screen, x, y))
    }

    pub(super) fn login_command_send(
        &self,
        snap: &SessionSnap,
        want: &str,
        check: &dyn Fn() -> Result<(SessionSnap, ClaudeScreen, PromptText), String>,
    ) -> Result<(), String> {
        let (now_snap, screen, prompt) = check()?;
        if !login_needs_command(&screen) || phone_offer(&DisplayName::new(""), &screen, prompt, Some(&now_snap.cwd)).hash != want {
            return Err(LOGIN_CHANGED.into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        w.send_input(&snap.window.sock, snap.pane_id, LOGIN_COMMAND, true)?;
        let typed = (0..VERIFY_TRIES).any(|_| {
            self.runner.sleep(Duration::from_millis(ENTER_GAP_MS));
            self.screen_text(snap).is_ok_and(|s| login_typed(&s))
        });
        if !typed {
            return Err(LOGIN_NOT_TYPED.into());
        }
        w.send_enter(&snap.window.sock, snap.pane_id)?;
        let sent = (0..VERIFY_TRIES).any(|_| {
            self.runner.sleep(Duration::from_millis(ENTER_GAP_MS));
            let menu = w.get_text(&snap.window.sock, snap.pane_id, None).ok().and_then(|t| classify(&t)).is_some_and(|s| s.kind == crate::launch::claude_screen::ClaudeScreenKind::Login && !s.options.is_empty());
            menu || self.screen_text(snap).is_ok_and(|s| login_released(&s))
        });
        if sent {
            Ok(())
        } else {
            Err(LOGIN_UNSURE.into())
        }
    }
}
