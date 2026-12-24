use std::collections::{HashSet, VecDeque};

const KEEP: usize = 256;

#[derive(Default)]
pub(super) struct Tried {
    called: VecDeque<String>,
    seen_by_turn: HashSet<String>,
    denied_in_turn: bool,
}

impl Tried {
    pub(super) fn handed(&mut self, id: &str) {
        self.called.retain(|x| x != id);
        self.seen_by_turn.remove(id);
    }

    pub(super) fn turn_started(&mut self, inflight: impl Iterator<Item = String>) {
        self.seen_by_turn = inflight.collect();
        self.denied_in_turn = false;
    }

    pub(super) fn call(&mut self, id: &str) {
        self.called.retain(|x| x != id);
        if self.called.len() >= KEEP {
            self.called.pop_front();
        }
        self.called.push_back(id.to_string());
    }

    pub(super) fn call_failed(&mut self, id: Option<&str>, denied: bool) {
        if let Some(id) = id {
            self.called.retain(|x| x != id);
        }
        self.denied_in_turn |= denied;
    }

    pub(super) fn has(&self, id: &str) -> bool {
        self.called.iter().any(|x| x == id)
    }

    pub(super) fn turn_ended(&mut self) -> Vec<String> {
        let seen = std::mem::take(&mut self.seen_by_turn);
        if std::mem::take(&mut self.denied_in_turn) {
            return vec![];
        }
        seen.into_iter().filter(|id| !self.has(id)).collect()
    }
}
