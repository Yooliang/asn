use super::claude::Claude;
use super::{cleaned, settled, AgentScreen, ScreenBook, Typed, Typist};
use crate::launch::term_port::TermPort;
use std::path::Path;

pub(crate) const LETTER_BOOK: &str = "typed-letters.json";

pub(crate) struct Letter<'a> {
    pub(crate) id: &'a str,
    pub(crate) text: &'a str,
    pub(crate) now: u64,
}

pub(crate) type Seat<'a> = Result<(&'a dyn TermPort, String), String>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Landing {
    Elsewhere(String),
    Left(String),
    Sent,
    Unsure(String),
}

impl From<Typed> for Landing {
    fn from(typed: Typed) -> Landing {
        match typed {
            Typed::Sent => Landing::Sent,
            Typed::Unsure(why) => Landing::Unsure(why),
            Typed::Skipped(why) => Landing::Elsewhere(why),
        }
    }
}

pub(crate) fn type_letter(seat: Seat<'_>, book: &ScreenBook, letter: &Letter<'_>, pause: &dyn Fn()) -> Landing {
    if let Some(done) = settled(book, letter.id) {
        return done.into();
    }
    if !Claude.pastes_directly(&cleaned(letter.text)) {
        return Landing::Elsewhere(crate::i18n::fixed("zh-Hant", "typing.too_long").into());
    }
    let typed = match seat {
        Ok((port, term)) => Typist { port, agent: &Claude, book, long_dir: Path::new(""), pause, now: letter.now }.type_mail(&term, letter.id, letter.text),
        Err(why) => Typed::Skipped(why),
    };
    match typed {
        Typed::Skipped(why) if book.get(letter.id).is_some() => Landing::Left(why),
        other => other.into(),
    }
}
