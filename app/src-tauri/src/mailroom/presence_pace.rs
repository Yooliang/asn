use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

pub(crate) type States = BTreeMap<String, &'static str>;

pub(crate) const SETTLE: Duration = Duration::from_secs(2);
pub(crate) const MAX_HOLD: Duration = Duration::from_secs(10);
pub(crate) const WINDOW: Duration = Duration::from_secs(30);
pub(crate) const MAX_SENDS: usize = 6;
pub(crate) const FORMAT_VERSION: u32 = 1;

pub(crate) fn track_payload(states: &States) -> Value {
    json!({"v": FORMAT_VERSION, "p": states})
}

#[derive(Debug, PartialEq)]
pub(crate) enum Poll {
    Idle,
    Wait(Duration),
    Send(States),
}

#[derive(Clone, Copy)]
pub(crate) struct Pacing {
    pub(crate) settle: Duration,
    pub(crate) max_hold: Duration,
    pub(crate) window: Duration,
    pub(crate) max_sends: usize,
}

impl Default for Pacing {
    fn default() -> Self {
        Pacing { settle: SETTLE, max_hold: MAX_HOLD, window: WINDOW, max_sends: MAX_SENDS }
    }
}

struct Pending {
    states: States,
    since: Instant,
    due: Instant,
}

pub(crate) struct Pacer {
    pacing: Pacing,
    sent: VecDeque<Instant>,
    last: Option<States>,
    pending: Option<Pending>,
}

impl Pacer {
    pub(crate) fn new(pacing: Pacing) -> Pacer {
        Pacer { pacing, sent: VecDeque::new(), last: None, pending: None }
    }

    pub(crate) fn offer(&mut self, states: States, now: Instant) {
        if self.last.as_ref() == Some(&states) {
            self.pending = None;
            return;
        }
        match &mut self.pending {
            Some(p) if p.states == states => {}
            Some(p) => {
                p.due = (now + self.pacing.settle).min(p.since + self.pacing.max_hold);
                p.states = states;
            }
            None => self.pending = Some(Pending { states, since: now, due: now + self.pacing.settle }),
        }
    }

    pub(crate) fn resend(&mut self, now: Instant) {
        if let Some(last) = self.last.take() {
            if self.pending.is_none() {
                self.pending = Some(Pending { states: last, since: now, due: now });
            }
        }
    }

    pub(crate) fn poll(&mut self, now: Instant) -> Poll {
        let Some(p) = &self.pending else { return Poll::Idle };
        if p.due > now {
            return Poll::Wait(p.due - now);
        }
        while self.sent.front().is_some_and(|t| now.duration_since(*t) >= self.pacing.window) {
            self.sent.pop_front();
        }
        if self.sent.len() >= self.pacing.max_sends {
            let free_at = self.sent[0] + self.pacing.window;
            return Poll::Wait(free_at.saturating_duration_since(now).max(Duration::from_millis(1)));
        }
        self.sent.push_back(now);
        let states = self.pending.take().map(|p| p.states).unwrap_or_default();
        self.last = Some(states.clone());
        Poll::Send(states)
    }
}
