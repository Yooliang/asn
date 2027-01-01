use super::*;
use crate::launch::typing::letter::{Landing, Letter};
use crate::launch::typing::ScreenBook;
#[cfg(term_host)]
use crate::launch::typing::letter::type_letter;
#[cfg(any(term_host, test))]
use crate::launch::typing::letter::Seat;

#[cfg(term_host)]
const LOOK_AGAIN: Duration = Duration::from_millis(250);

#[cfg(term_host)]
const NO_TERMINALS: &str = "這裡沒有 ASN 終端";

#[cfg(any(term_host, test))]
impl<R: Runner, F: Fs> TermService<R, F> {
    pub(super) fn letter_seat(&self, partner: &PartnerId, pid: u32) -> Seat<'_> {
        self.partner_screen_checked(partner, Some(pid)).map(|(snap, _)| (self as _, snap.id))
    }
}

#[cfg(term_host)]
pub(crate) fn type_owner_letter(book: &ScreenBook, partner: &PartnerId, pid: u32, letter: &Letter<'_>) -> Landing {
    let terms = global();
    let seat = terms.as_deref().ok_or_else(|| NO_TERMINALS.to_string()).and_then(|t| t.letter_seat(partner, pid));
    type_letter(seat, book, letter, &|| std::thread::sleep(LOOK_AGAIN))
}

#[cfg(not(term_host))]
pub(crate) fn type_owner_letter(_: &ScreenBook, _: &PartnerId, _: u32, _: &Letter<'_>) -> Landing {
    Landing::Elsewhere(String::new())
}
