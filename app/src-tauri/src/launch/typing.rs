use super::claude_screen::input::{is_own, squash};
use super::mark_book::{Mark, MarkBook, Stage, Typed};
use super::term_port::TermPort;
use super::term_view::{sanitize_paste, trim_paste_tail};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) mod agy;
#[cfg(test)]
mod agy_tests;
pub(crate) mod grok;
#[cfg(test)]
mod grok_tests;
#[cfg(test)]
mod samples;
#[cfg(test)]
mod tests;

const BOOK_FILE: &str = "typed-screen-mails.json";
const MAX_LINES: usize = 20;
const MAX_CHARS: usize = 1500;
const TRIES: usize = 10;

const EARLIER: &str = "上一次打到一半，看不出有沒有送出，不重打";
const NOT_CONFIRMED: &str = "貼上後在輸入框裡看不到完整內容，沒有按 Enter";
const UNSEEN: &str = "按了 Enter，但看不出有沒有送出";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Screen {
    Ready,
    Busy,
    Filled { busy: bool, text: String },
    Permission,
    Menu,
    Unknown,
}

impl Screen {
    fn blocker(&self) -> &'static str {
        match self {
            Screen::Ready => "輸入框是空的",
            Screen::Busy => "它正在忙",
            Screen::Filled { .. } => "輸入框裡已經有字",
            Screen::Permission => "畫面上有權限框",
            Screen::Menu => "畫面上有選單",
            Screen::Unknown => "認不出畫面",
        }
    }
}

pub(crate) trait AgentScreen {
    fn read(&self, screen: &str) -> Screen;
    fn types_while_busy(&self) -> bool;

    fn pastes_directly(&self, body: &str) -> bool {
        safe_to_paste(body)
    }

    fn folded(&self, _pasted: &str) -> Option<String> {
        None
    }

    fn box_holds(&self, boxed: &str, pasted: &str) -> bool {
        is_own(&squash(boxed), pasted) || self.folded(pasted).is_some_and(|f| f == boxed)
    }
}

fn safe_to_paste(body: &str) -> bool {
    body.split('\n').count() <= MAX_LINES && body.chars().count() <= MAX_CHARS && !body.trim_start().starts_with(['/', '!'])
}

#[derive(Clone)]
pub(crate) struct ScreenMark {
    stage: Stage,
    at: u64,
}

impl Mark for ScreenMark {
    fn to_json(&self) -> Value {
        json!({ "state": self.stage.tag(), "at": self.at })
    }

    fn from_json(_id: &str, v: &Value) -> Option<ScreenMark> {
        Some(ScreenMark { stage: Stage::from_tag(v.get("state")?.as_str()?)?, at: v.get("at")?.as_u64()? })
    }

    fn at(&self) -> u64 {
        self.at
    }
}

pub(crate) type ScreenBook = MarkBook<ScreenMark>;

pub(crate) fn open_book(work_dir: &Path, now: u64) -> ScreenBook {
    MarkBook::load(work_dir, BOOK_FILE, now)
}

pub(crate) struct Typist<'a> {
    pub(crate) port: &'a dyn TermPort,
    pub(crate) agent: &'a dyn AgentScreen,
    pub(crate) book: &'a ScreenBook,
    pub(crate) long_dir: &'a Path,
    pub(crate) pause: &'a dyn Fn(),
    pub(crate) now: u64,
}

impl Typist<'_> {
    pub(crate) fn type_mail(&self, term: &str, mail_id: &str, text: &str) -> Typed {
        if let Some(old) = self.book.get(mail_id) {
            return match old.stage {
                Stage::Sent | Stage::Told => Typed::Sent,
                Stage::Typing | Stage::Unsure => Typed::Unsure(EARLIER.into()),
            };
        }
        let line = match self.prepare(term, mail_id, text) {
            Ok(line) => line,
            Err(why) => return Typed::Skipped(why),
        };
        if let Err(why) = self.paste_and_confirm(term, &line) {
            if let Err(e) = self.book.forget(mail_id) {
                elog!("[typing] id={mail_id} cannot clear typed mark: {e}");
            }
            return Typed::Skipped(why);
        }
        let outcome = match self.port.send(term, "\r", false) {
            Ok(()) => self.confirm_sent(term),
            Err(why) => Typed::Unsure(why),
        };
        let stage = if outcome == Typed::Sent { Stage::Sent } else { Stage::Unsure };
        if let Err(e) = self.mark(mail_id, stage) {
            elog!("[typing] id={mail_id} cannot record typed state {}: {e}", stage.tag());
        }
        outcome
    }

    fn prepare(&self, term: &str, mail_id: &str, text: &str) -> Result<String, String> {
        if let Some(why) = self.book.unreadable() {
            return Err(format!("{BOOK_FILE} 讀不了：{why}"));
        }
        let seen = self.screen(term)?;
        let typable = seen == Screen::Ready || (seen == Screen::Busy && self.agent.types_while_busy());
        if !typable {
            return Err(seen.blocker().into());
        }
        let line = self.line_for(mail_id, text)?;
        self.mark(mail_id, Stage::Typing)?;
        Ok(line)
    }

    fn mark(&self, mail_id: &str, stage: Stage) -> Result<(), String> {
        self.book.put(mail_id, |_| ScreenMark { stage, at: self.now })
    }

    fn line_for(&self, mail_id: &str, text: &str) -> Result<String, String> {
        let clean = sanitize_paste(&text.replace("\r\n", "\n").replace('\r', "\n"));
        let body = trim_paste_tail(&clean);
        if body.trim().is_empty() {
            return Err("沒有可以送的字".into());
        }
        if self.agent.pastes_directly(body) {
            return Ok(body.to_string());
        }
        let name: String = mail_id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
        let path = self.long_dir.join(format!("{name}.txt"));
        crate::settings::atomic::write(&path, body.as_bytes(), crate::settings::atomic::SECRET_SETTINGS).map_err(|e| format!("長信存不成檔案：{e}"))?;
        Ok(format!("請讀這個檔案，照裡面的內容處理：{}", path.display()))
    }

    fn screen(&self, term: &str) -> Result<Screen, String> {
        self.port.text(term).map(|text| self.agent.read(&text))
    }

    fn paste_and_confirm(&self, term: &str, line: &str) -> Result<(), String> {
        self.port.send(term, line, true)?;
        for _ in 0..TRIES {
            (self.pause)();
            match self.screen(term)? {
                Screen::Filled { busy, text } if self.agent.box_holds(&text, line) && (!busy || self.agent.types_while_busy()) => return Ok(()),
                seen @ (Screen::Permission | Screen::Menu) => return Err(seen.blocker().into()),
                _ => {}
            }
        }
        Err(NOT_CONFIRMED.into())
    }

    fn confirm_sent(&self, term: &str) -> Typed {
        let mut why = UNSEEN.to_string();
        for _ in 0..TRIES {
            (self.pause)();
            match self.screen(term) {
                Ok(Screen::Ready | Screen::Busy) => return Typed::Sent,
                Ok(seen @ (Screen::Permission | Screen::Menu)) => return Typed::Unsure(seen.blocker().into()),
                Ok(Screen::Filled { .. } | Screen::Unknown) => {}
                Err(e) => why = e,
            }
        }
        Typed::Unsure(why)
    }
}
