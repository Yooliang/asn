use crate::bridge::mail_id::MailId;
use std::collections::{HashSet, VecDeque};

const KEEP: usize = 256;

#[derive(Default)]
pub(super) struct Tried {
    called: VecDeque<MailId>,
    seen_by_turn: HashSet<MailId>,
    denied_in_turn: bool,
}

impl Tried {
    pub(super) fn handed(&mut self, id: &str) {
        self.called.retain(|x| x.as_str() != id);
        self.seen_by_turn.remove(id);
    }

    pub(super) fn turn_started(&mut self, inflight: impl Iterator<Item = String>) {
        self.seen_by_turn = inflight.map(MailId::from).collect();
        self.denied_in_turn = false;
    }

    pub(super) fn call(&mut self, id: &str) {
        self.called.retain(|x| x.as_str() != id);
        if self.called.len() >= KEEP {
            self.called.pop_front();
        }
        self.called.push_back(id.into());
    }

    pub(super) fn call_failed(&mut self, id: Option<&str>, denied: bool) {
        if let Some(id) = id {
            self.called.retain(|x| x.as_str() != id);
        }
        self.denied_in_turn |= denied;
    }

    pub(super) fn has(&self, id: &str) -> bool {
        self.called.iter().any(|x| x.as_str() == id)
    }

    pub(super) fn turn_ended(&mut self) -> Vec<String> {
        let seen = std::mem::take(&mut self.seen_by_turn);
        if std::mem::take(&mut self.denied_in_turn) {
            return vec![];
        }
        seen.into_iter().filter(|id| !self.has(id.as_str())).map(|id| id.as_str().to_string()).collect()
    }
}
