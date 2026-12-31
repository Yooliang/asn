use std::collections::VecDeque;

mod ask;
mod claude;
mod mask;
mod reply;
#[cfg(test)]
mod tests;

pub use self::claude::read_with_claude;

pub const HOUR_MS: u64 = 3_600_000;
pub const MAX_PER_HOUR: usize = 30;
const KEEP: usize = 32;

#[derive(Clone, Debug, PartialEq)]
pub struct Screen {
    pub hash: String,
    pub text: String,
    pub options: Vec<(u32, String)>,
    pub lang: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub plain: String,
    pub options: Vec<(u32, String)>,
}

#[derive(Clone, Debug, PartialEq)]
enum State {
    Asking,
    Ready(Reading),
    Failed,
}

#[derive(Default)]
pub struct Readings {
    seen: VecDeque<((String, String), State)>,
    asked_at: VecDeque<u64>,
}

impl Readings {
    pub const fn new() -> Self {
        Readings { seen: VecDeque::new(), asked_at: VecDeque::new() }
    }

    fn state(&self, screen: &Screen) -> Option<&State> {
        self.seen.iter().find(|((hash, lang), _)| *hash == screen.hash && *lang == screen.lang).map(|(_, s)| s)
    }

    pub fn ready(&self, screen: &Screen) -> Option<Reading> {
        match self.state(screen) {
            Some(State::Ready(r)) => Some(r.clone()),
            _ => None,
        }
    }

    pub fn reserve(&mut self, screen: &Screen, now: u64) -> bool {
        self.asked_at.retain(|at| now.saturating_sub(*at) < HOUR_MS);
        let busy = self.seen.iter().any(|(_, s)| *s == State::Asking);
        if busy || self.state(screen).is_some() || self.asked_at.len() >= MAX_PER_HOUR {
            return false;
        }
        self.asked_at.push_back(now);
        if self.seen.len() >= KEEP {
            self.seen.pop_front();
        }
        self.seen.push_back(((screen.hash.clone(), screen.lang.clone()), State::Asking));
        true
    }

    pub fn finish(&mut self, screen: &Screen, reading: Option<Reading>) {
        if let Some((_, s)) = self.seen.iter_mut().find(|((hash, lang), _)| *hash == screen.hash && *lang == screen.lang) {
            *s = reading.map_or(State::Failed, State::Ready);
        }
    }
}
