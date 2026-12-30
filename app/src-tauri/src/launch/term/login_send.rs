use super::*;
use crate::launch::claude_screen::input::{empty_prompt_under_login, login_released, login_typed};
use crate::launch::claude_screen::{classify, goes_to_phone, goes_to_window_ask, login_code_page, login_needs_command, login_rejected, finishing_login, login_done, ClaudeScreen, ClaudeScreenKind, LoginCodePage, PromptText, LOGIN_COMMAND};
use crate::launch::term_view::ENTER_GAP_MS;

const VERIFY_TRIES: usize = 10;

const LOGIN_CODE_TRIES: usize = 100;

const CLEAR_LINE: &str = "\u{15}";

pub(super) const LOGIN_NOT_TYPED: &str = "輸入框的內容對不上，沒有按 Enter";

pub(super) const LOGIN_UNSURE: &str = "按了 Enter，但看不出有沒有送出";

pub(super) const LOGIN_CHANGED: &str = "畫面變了，沒有送出登入";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Clear {
    Done,
    Gone,
    Stuck,
}

pub(super) const LOGIN_CODE_CHANGED: &str = "畫面變了，沒有送出授權碼";

pub(super) const LOGIN_CODE_BOX_USED: &str = "輸入列裡原本就有字，清不掉，沒有送出授權碼";

pub(super) const LOGIN_CODE_NOT_TYPED: &str = "授權碼沒有打進輸入列，沒有按 Enter";

pub(super) const LOGIN_CODE_NOT_SENT: &str = "授權碼送不進終端，沒有送出";

pub(super) const LOGIN_CODE_WRONG: &str = "授權碼不完整，請整串重貼（中間的 # 也要）";

pub(super) const LOGIN_CODE_REJECTED: &str = "Claude 沒有接受這串授權碼，請再按一次「登入」拿新的";

pub(super) const LOGIN_CODE_UNSURE: &str = "按了 Enter，但看不出有沒有登入成功";

pub(super) const LOGIN_DONE_WAITING: &str = "登入好了，但那台還停在登入成功那一頁，請到它的終端按 Enter";

pub(super) const LOGIN_CODE_LEFT: &str = "輸入列裡可能還留著授權碼，請到終端自己清掉";

#[derive(Clone, Copy)]
pub(super) enum LoginAt<'a> {
    Window(&'a str),
    Partner(&'a PartnerId, Option<u32>),
}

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

    fn login_code_view(&self, at: LoginAt, want: &str) -> Result<(SessionSnap, LoginCodePage), String> {
        let ((snap, text), kinds): (_, fn(&str) -> bool) = match at {
            LoginAt::Window(title) => (self.window_screen_checked(title)?, goes_to_window_ask),
            LoginAt::Partner(partner, session_pid) => (self.partner_screen_checked(partner, session_pid)?, goes_to_phone),
        };
        let page = login_code_page(&text).ok_or(LOGIN_CODE_CHANGED)?;
        let (snap, screen, prompt) = self.phone_view(snap, text, kinds)?;
        if screen.kind != ClaudeScreenKind::LoginCode || phone_offer(&DisplayName::new(""), &screen, prompt, Some(&snap.cwd)).hash != want {
            return Err(LOGIN_CODE_CHANGED.into());
        }
        Ok((snap, page))
    }

    pub(super) fn login_url(&self, at: LoginAt, want: &str) -> Result<String, String> {
        self.login_code_view(at, want).map(|(_, page)| page.url)
    }

    fn login_code_wait(&self, mut seen: impl FnMut() -> bool) -> bool {
        (0..LOGIN_CODE_TRIES).any(|_| {
            self.runner.sleep(Duration::from_millis(ENTER_GAP_MS));
            seen()
        })
    }

    fn login_code_clear(&self, snap: &SessionSnap, at: LoginAt, want: &str) -> Clear {
        match self.login_code_view(at, want) {
            Err(why) if why == LOGIN_CODE_CHANGED => return Clear::Gone,
            Err(_) => return Clear::Stuck,
            Ok(_) => {}
        }
        let Ok(dir) = self.dir() else { return Clear::Stuck };
        let w = self.wez(&dir);
        let cleared = w.send_bytes(&snap.window.sock, snap.pane_id, CLEAR_LINE).is_ok() && self.login_code_wait(|| self.login_code_view(at, want).is_ok_and(|(_, page)| page.input_empty));
        if cleared {
            Clear::Done
        } else {
            Clear::Stuck
        }
    }

    fn login_code_fail(&self, snap: &SessionSnap, at: LoginAt, want: &str, why: &str) -> String {
        match self.login_code_clear(snap, at, want) {
            Clear::Stuck => [why, "；", LOGIN_CODE_LEFT].concat(),
            Clear::Done | Clear::Gone => why.to_string(),
        }
    }

    fn login_done_leave(&self, w: &WezTerm<'_>, snap: &SessionSnap) -> Result<(), String> {
        let on_page = || w.get_text(&snap.window.sock, snap.pane_id, None).ok().map(|text| login_done(&text));
        let first = on_page();
        if first == Some(false) {
            return Ok(());
        }
        let pressed = first == Some(true) && w.send_enter(&snap.window.sock, snap.pane_id).is_ok();
        if pressed && self.login_code_wait(|| on_page() == Some(false)) {
            Ok(())
        } else {
            Err(LOGIN_DONE_WAITING.into())
        }
    }

    pub(super) fn login_code_send(&self, at: LoginAt, want: &str, code: &[u8]) -> Result<(), String> {
        let code = std::str::from_utf8(code).map_err(|_| LOGIN_CODE_NOT_SENT)?;
        let (snap, page) = self.login_code_view(at, want)?;
        if !page.input_empty && self.login_code_clear(&snap, at, want) != Clear::Done {
            return Err(LOGIN_CODE_BOX_USED.into());
        }
        let dir = self.dir().map_err(|_| LOGIN_CODE_NOT_SENT)?;
        let w = self.wez(&dir);
        w.send_input(&snap.window.sock, snap.pane_id, code, true).map_err(|_| LOGIN_CODE_NOT_SENT)?;
        if !self.login_code_wait(|| self.login_code_view(at, want).is_ok_and(|(_, page)| !page.input_empty)) {
            return Err(self.login_code_fail(&snap, at, want, LOGIN_CODE_NOT_TYPED));
        }
        if w.send_enter(&snap.window.sock, snap.pane_id).is_err() {
            return Err(self.login_code_fail(&snap, at, want, LOGIN_CODE_NOT_SENT));
        }
        let mut gone = 0;
        let mut verdict = None;
        self.login_code_wait(|| {
            let Ok(text) = w.get_text(&snap.window.sock, snap.pane_id, None) else { return false };
            let screen = classify(&text);
            if screen.as_ref().is_some_and(login_rejected) {
                verdict = Some(Err(LOGIN_CODE_REJECTED));
            } else if finishing_login(&text) {
                gone = 0;
            } else if screen.is_some_and(|s| s.kind == ClaudeScreenKind::LoginCode) {
                gone = 0;
                verdict = login_code_page(&text).filter(|page| page.wrong).map(|_| Err(LOGIN_CODE_WRONG));
            } else if !text.trim().is_empty() {
                gone += 1;
                verdict = (gone >= 2).then_some(Ok(()));
            }
            verdict.is_some()
        });
        match verdict {
            Some(Ok(())) => self.login_done_leave(&w, &snap),
            Some(Err(why)) => Err(self.login_code_fail(&snap, at, want, why)),
            None => Err(self.login_code_fail(&snap, at, want, LOGIN_CODE_UNSURE)),
        }
    }
}
