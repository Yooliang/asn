use super::typed_mail::Stage;
use super::*;
use crate::key_tables::MailIdTable;
use crate::launch::typing::letter::{Landing, Letter, LETTER_BOOK};
use crate::launch::typing::{open_book, ScreenBook};

const LEFT_MAX_MS: u64 = 30 * 60_000;
const LEFT_RETRY_MS: u64 = 10_000;
const CLOCKS_APART_MS: u64 = 60_000;

pub(in crate::bridge) type OwnerTyper = Arc<dyn Fn(&ScreenBook, &PartnerId, u32, &Letter<'_>) -> Landing + Send + Sync>;

struct Left {
    to: PartnerId,
    text: String,
    since: u64,
}

pub(in crate::bridge) struct Terminal {
    typer: OwnerTyper,
    book: Arc<ScreenBook>,
    left: MailIdTable<Left>,
    lost_at: Option<u64>,
}

impl Terminal {
    pub(super) fn load(work_dir: &std::path::Path, now: u64) -> Terminal {
        let book = open_book(work_dir, LETTER_BOOK, now);
        let lost_at = book.unreadable().map(|_| now);
        Terminal { typer: Arc::new(crate::launch::term::type_owner_letter), book: Arc::new(book), left: Default::default(), lost_at }
    }

    pub(super) fn clock_back(&mut self, now: u64) {
        for left in self.left.values_mut() {
            left.since = left.since.min(now);
        }
    }

    pub(super) fn unreadable(&self) -> Option<&str> {
        self.book.unreadable()
    }

    pub(super) fn record_lost(&self) -> bool {
        self.lost_at.is_some()
    }

    fn maybe_typed(&self, m: &Mail) -> bool {
        self.lost_at.is_some_and(|at| m.sent_ms.is_none_or(|sent| sent <= at + CLOCKS_APART_MS))
    }

    pub(super) fn begun(&self, id: &str) -> bool {
        self.book.get(id).is_some()
    }

    fn one_ahead(&self, id: &str, to: &PartnerId, now: u64) -> bool {
        self.left.iter().any(|(other, l)| other.as_str() != id && l.to == *to && now.saturating_sub(l.since) < LEFT_MAX_MS)
    }
}

impl Core {
    fn answers_from_terminal(&self, to: &PartnerId) -> bool {
        self.window(Some(to)).is_some_and(|w| w.session_id.is_some()) && self.window_has_plugin(Some(to)) && self.reads_frame(Some(to))
    }

    pub(super) async fn owner_mail_into_terminal(&mut self, m: &Mail, to: &PartnerId, text: &str) -> Landing {
        let begun = self.terminal.begun(&m.id);
        if !begun {
            if self.terminal.maybe_typed(m) && !self.sent_by_worker(&m.id) {
                return Landing::Unsure(crate::i18n::text("zh-Hant", "typing.record_unreadable", &[("why", self.terminal.unreadable().unwrap_or_default())]));
            }
            if !self.cfg.type_owner_mail || self.sent_by_worker(&m.id) || !self.answers_from_terminal(to) {
                return Landing::Elsewhere(String::new());
            }
            if self.terminal.one_ahead(&m.id, to, self.now) {
                self.retry_at.get_or_insert(self.now + LEFT_RETRY_MS);
                return Landing::Left(crate::i18n::fixed("zh-Hant", "typing.one_ahead").into());
            }
        }
        let (pid, sid) = self.window(Some(to)).map_or((0, None), |w| (w.pid, w.session_id.clone()));
        let before = sid.and_then(|sid| self.turn_before(m, to, &sid));
        let text = self.terminal.left.get(&m.id).map_or_else(|| text.to_string(), |l| l.text.clone());
        let (typer, book, partner, id, said, now) = (self.terminal.typer.clone(), self.terminal.book.clone(), to.clone(), m.id.to_string(), text.clone(), self.now);
        let landing = match tokio::task::spawn_blocking(move || typer(&book, &partner, pid, &Letter { id: &id, text: &said, now })).await {
            Ok(landing) => landing,
            Err(e) if self.terminal.begun(&m.id) => Landing::Unsure(e.to_string()),
            Err(e) => Landing::Elsewhere(e.to_string()),
        };
        let landing = match landing {
            Landing::Left(why) => self.letter_left(&m.id, to, text, why),
            other => {
                self.terminal.left.remove(&m.id);
                other
            }
        };
        if landing == Landing::Sent {
            self.record_typed(&m.id, Stage::Sent);
            if self.follow_turn(&m.id, before) {
                self.turn_landed(&m.id).await;
            }
        }
        landing
    }

    fn letter_left(&mut self, id: &str, to: &PartnerId, text: String, why: String) -> Landing {
        let now = self.now;
        let since = self.terminal.left.entry(id.into()).or_insert(Left { to: to.clone(), text, since: now }).since;
        if now.saturating_sub(since) >= LEFT_MAX_MS {
            self.terminal.left.remove(id);
            return Landing::Unsure(why);
        }
        self.retry_at.get_or_insert(now + LEFT_RETRY_MS);
        Landing::Left(why)
    }

    pub(super) fn type_again(&mut self, id: &str) {
        self.terminal.left.remove(id);
        if let Err(e) = self.terminal.book.forget(id) {
            self.log.line(&format!("id={id} cannot clear its terminal typing mark: {e}"));
        }
    }

    #[cfg(test)]
    pub(in crate::bridge) fn set_owner_typer(&mut self, f: OwnerTyper) {
        self.terminal.typer = f;
        self.cfg.type_owner_mail = true;
    }
}
