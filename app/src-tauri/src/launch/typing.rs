use super::claude_screen::input::{is_own, squash};
use super::mark_book::{Mark, MarkBook, Stage, Typed};
use super::term_port::TermPort;
use super::term_view::{sanitize_paste, trim_paste_tail};
use crate::i18n::fixed;
#[cfg(test)]
use crate::partner::id::PartnerId;
use serde_json::{json, Value};
use std::path::Path;

#[cfg(test)]
#[path = "../vendors/gemini/agy_typing.rs"]
pub(crate) mod agy;
#[cfg(test)]
#[path = "../vendors/gemini/agy_typing_tests.rs"]
mod agy_tests;
#[path = "../vendors/claude/claude_typing.rs"]
pub(crate) mod claude;
#[cfg(test)]
#[path = "../vendors/claude/claude_typing_tests.rs"]
mod claude_tests;
#[cfg(test)]
#[path = "../vendors/grok/grok_typing.rs"]
pub(crate) mod grok;
pub(crate) mod letter;
#[cfg(test)]
mod letter_tests;
#[cfg(test)]
#[path = "../vendors/grok/grok_typing_tests.rs"]
mod grok_tests;
#[cfg(test)]
pub(crate) mod samples;
#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) const QUEUE_BOOK: &str = "typed-screen-mails.json";
const MAX_LINES: usize = 20;
const MAX_CHARS: usize = 1500;
const TRIES: usize = 10;

fn earlier() -> String {
    fixed("zh-Hant", "typing.earlier").into()
}

fn not_confirmed() -> String {
    fixed("zh-Hant", "typing.not_confirmed").into()
}

#[cfg(test)]
pub(crate) struct AgentTerm {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) cwd: String,
    pub(crate) partner_id: Option<PartnerId>,
    pub(crate) started_ms: Option<u64>,
}

#[cfg(test)]
pub(crate) trait AgentTerms: TermPort {
    fn agent_terms(&self, profile: &str) -> Vec<AgentTerm>;
    fn agent_pids(&self, profile: &str) -> Vec<(String, u32)>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Screen {
    Ready,
    Busy,
    Guarded,
    Filled { busy: bool, text: String },
    Permission,
    Menu,
    Unknown,
}

impl Screen {
    fn blocker(&self) -> String {
        let why = match self {
            Screen::Ready => fixed("zh-Hant", "typing.empty"),
            Screen::Busy => fixed("zh-Hant", "typing.busy"),
            Screen::Guarded => fixed("zh-Hant", "typing.guarded"),
            Screen::Filled { .. } => fixed("zh-Hant", "typing.filled"),
            Screen::Permission => fixed("zh-Hant", "typing.permission"),
            Screen::Menu => fixed("zh-Hant", "typing.menu"),
            Screen::Unknown => fixed("zh-Hant", "typing.unknown"),
        };
        why.into()
    }
}

pub(crate) trait AgentScreen {
    fn read(&self, screen: &str) -> Screen;
    fn types_while_busy(&self) -> bool;

    fn overlay_keeps_box(&self) -> bool {
        false
    }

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
    held: bool,
}

impl Mark for ScreenMark {
    fn to_json(&self) -> Value {
        json!({ "state": self.stage.tag(), "at": self.at, "held": self.held })
    }

    fn from_json(_id: &str, v: &Value) -> Option<ScreenMark> {
        Some(ScreenMark { stage: Stage::from_tag(v.get("state")?.as_str()?)?, at: v.get("at")?.as_u64()?, held: v["held"] == true })
    }

    fn at(&self) -> u64 {
        self.at
    }
}

pub(crate) type ScreenBook = MarkBook<ScreenMark>;

pub(crate) fn open_book(work_dir: &Path, file: &'static str, now: u64) -> ScreenBook {
    MarkBook::load(work_dir, file, now)
}

fn settled(book: &ScreenBook, mail_id: &str) -> Option<Typed> {
    let old = book.get(mail_id).filter(|old| !old.held)?;
    Some(match old.stage {
        Stage::Sent | Stage::Told => Typed::Sent,
        Stage::Typing | Stage::Unsure => Typed::Unsure(earlier()),
    })
}

fn cleaned(text: &str) -> String {
    let clean = sanitize_paste(&text.replace("\r\n", "\n").replace('\r', "\n"));
    trim_paste_tail(&clean).to_string()
}

pub(crate) struct Typist<'a> {
    pub(crate) port: &'a dyn TermPort,
    pub(crate) agent: &'a dyn AgentScreen,
    pub(crate) book: &'a ScreenBook,
    pub(crate) long_dir: &'a Path,
    pub(crate) pause: &'a dyn Fn(),
    pub(crate) now: u64,
}

enum Step {
    Paste(String),
    Enter,
}

impl Typist<'_> {
    pub(crate) fn type_mail(&self, term: &str, mail_id: &str, text: &str) -> Typed {
        if let Some(done) = settled(self.book, mail_id) {
            return done;
        }
        let held = self.book.get(mail_id).is_some();
        match self.prepare(term, mail_id, text, held) {
            Ok(Step::Enter) => {}
            Ok(Step::Paste(line)) => {
                if let Err((why, left)) = self.paste_and_confirm(term, &line) {
                    self.after_refusal(mail_id, left);
                    return Typed::Skipped(why);
                }
            }
            Err(outcome) => return outcome,
        }
        let outcome = match self.port.send(term, "\r", false) {
            Ok(()) => self.confirm_sent(term),
            Err(why) => Typed::Unsure(why),
        };
        self.record(mail_id, if outcome == Typed::Sent { Stage::Sent } else { Stage::Unsure });
        outcome
    }

    fn prepare(&self, term: &str, mail_id: &str, text: &str, held: bool) -> Result<Step, Typed> {
        if let Some(why) = self.book.unreadable() {
            return Err(Typed::Skipped(crate::i18n::text("zh-Hant", "typing.record_unreadable", &[("why", why)])));
        }
        let seen = self.screen(term).map_err(Typed::Skipped)?;
        if held && matches!(seen, Screen::Ready | Screen::Busy | Screen::Guarded) {
            self.record(mail_id, Stage::Unsure);
            return Err(Typed::Unsure(fixed("zh-Hant", "typing.gone").into()));
        }
        if let Screen::Filled { busy, text: boxed } = &seen {
            if !*busy || self.agent.types_while_busy() {
                let line = self.line_for(mail_id, text).map_err(Typed::Skipped)?;
                if squash(boxed) == squash(&line) || (held && self.agent.box_holds(boxed, &line)) {
                    self.mark(mail_id, Stage::Typing, false).map_err(Typed::Skipped)?;
                    return Ok(Step::Enter);
                }
            }
        }
        let typable = seen == Screen::Ready || (seen == Screen::Busy && self.agent.types_while_busy());
        if !typable {
            return Err(Typed::Skipped(seen.blocker()));
        }
        let line = self.line_for(mail_id, text).map_err(Typed::Skipped)?;
        self.mark(mail_id, Stage::Typing, false).map_err(Typed::Skipped)?;
        Ok(Step::Paste(line))
    }

    fn after_refusal(&self, mail_id: &str, left: bool) {
        let kept = if left { self.mark(mail_id, Stage::Typing, true) } else { self.book.forget(mail_id) };
        if let Err(e) = kept {
            elog!("[typing] id={mail_id} cannot update typed mark left={left}: {e}");
        }
    }

    fn record(&self, mail_id: &str, stage: Stage) {
        if let Err(e) = self.mark(mail_id, stage, false) {
            elog!("[typing] id={mail_id} cannot record typed state {}: {e}", stage.tag());
        }
    }

    fn mark(&self, mail_id: &str, stage: Stage, held: bool) -> Result<(), String> {
        self.book.put(mail_id, |_| ScreenMark { stage, at: self.now, held })
    }

    fn line_for(&self, mail_id: &str, text: &str) -> Result<String, String> {
        let clean = cleaned(text);
        let body = clean.as_str();
        if body.trim().is_empty() {
            return Err(fixed("zh-Hant", "typing.nothing").to_string());
        }
        if self.agent.pastes_directly(body) {
            return Ok(body.to_string());
        }
        let name: String = mail_id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
        let path = self.long_dir.join(format!("{name}.txt"));
        crate::settings::atomic::write(&path, body.as_bytes(), crate::settings::atomic::SECRET_SETTINGS).map_err(|e| crate::i18n::text("zh-Hant", "typing.save_failed", &[("why", &e.to_string())]))?;
        Ok(crate::i18n::text("zh-Hant", "typing.read_file", &[("path", &path.display().to_string())]))
    }

    fn screen(&self, term: &str) -> Result<Screen, String> {
        self.port.text(term).map(|text| self.agent.read(&text))
    }

    fn paste_and_confirm(&self, term: &str, line: &str) -> Result<(), (String, bool)> {
        self.port.send(term, line, true).map_err(|why| (why, false))?;
        let (mut filled, mut empty) = (false, false);
        for _ in 0..TRIES {
            (self.pause)();
            match self.screen(term).map_err(|why| (why, true))? {
                Screen::Filled { busy, text } if self.agent.box_holds(&text, line) && (!busy || self.agent.types_while_busy()) => return Ok(()),
                seen @ (Screen::Permission | Screen::Menu) => return Err((seen.blocker(), filled || self.agent.overlay_keeps_box())),
                Screen::Filled { .. } => filled = true,
                seen => empty = seen == Screen::Ready,
            }
        }
        Err((not_confirmed(), filled || !empty))
    }

    fn confirm_sent(&self, term: &str) -> Typed {
        let mut why = fixed("zh-Hant", "typing.unseen").to_string();
        for _ in 0..TRIES {
            (self.pause)();
            match self.screen(term) {
                Ok(Screen::Ready | Screen::Busy | Screen::Guarded) => return Typed::Sent,
                Ok(seen @ (Screen::Permission | Screen::Menu)) => return Typed::Unsure(seen.blocker()),
                Ok(Screen::Filled { .. } | Screen::Unknown) => {}
                Err(e) => why = e,
            }
        }
        Typed::Unsure(why)
    }
}
