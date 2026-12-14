use crate::partner::id::SessionId;
use std::collections::HashSet;
use std::sync::Mutex;

#[derive(Default)]
pub(super) struct ResetSet(Mutex<HashSet<SessionId>>);

impl ResetSet {
    pub(super) fn begin(&self) {
        super::super::resume_name::clear_reset();
    }

    pub(super) fn note(&self, session: &str) {
        if !super::super::resume_name::take_reset() {
            return;
        }
        if let (Ok(sid), Ok(mut set)) = (session.parse::<SessionId>(), self.0.lock()) {
            set.insert(sid);
        }
    }

    pub(super) fn take(&self, session: &str) -> bool {
        let Ok(sid) = session.parse::<SessionId>() else { return false };
        self.0.lock().is_ok_and(|mut set| set.remove(&sid))
    }
}
