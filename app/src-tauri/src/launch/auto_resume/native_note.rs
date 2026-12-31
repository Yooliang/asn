use crate::partner::id::SessionId;
use std::collections::HashSet;
use std::sync::Mutex;

pub(super) fn note(session: &str, native: &Mutex<HashSet<SessionId>>) {
    if super::super::win_term::take_native_why().is_none() {
        return;
    }
    if let (Ok(sid), Ok(mut n)) = (session.parse::<SessionId>(), native.lock()) {
        n.insert(sid);
    }
}
