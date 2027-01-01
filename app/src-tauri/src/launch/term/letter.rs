use super::*;
use crate::launch::typing::letter::{type_letter, Landing, Letter};
use crate::launch::typing::ScreenBook;
#[cfg(any(term_host, test))]
use crate::launch::typing::letter::Seat;

#[cfg(term_host)]
const LOOK_AGAIN: Duration = Duration::from_millis(250);

#[cfg(any(term_host, test))]
impl<R: Runner, F: Fs> TermService<R, F> {
    pub(super) fn letter_seat(&self, partner: &PartnerId, pid: u32) -> Seat<'_> {
        self.partner_screen_checked(partner, Some(pid)).map(|(snap, _)| (self as _, snap.id))
    }
}

#[cfg(term_host)]
pub(crate) fn type_owner_letter(book: &ScreenBook, partner: &PartnerId, pid: u32, letter: &Letter<'_>) -> Landing {
    let terms = global();
    let seat = terms.as_deref().ok_or_else(|| crate::i18n::fixed("zh-Hant", "typing.no_terminal").into()).and_then(|t| t.letter_seat(partner, pid));
    type_letter(seat, book, letter, &|| std::thread::sleep(LOOK_AGAIN))
}

#[cfg(not(term_host))]
pub(crate) fn type_owner_letter(book: &ScreenBook, _: &PartnerId, _: u32, letter: &Letter<'_>) -> Landing {
    type_letter(Err(crate::i18n::fixed("zh-Hant", "typing.no_terminal").into()), book, letter, &|| {})
}
