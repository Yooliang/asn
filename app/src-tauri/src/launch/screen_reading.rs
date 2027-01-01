use super::term::PhoneOffer;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::future::Future;
use std::path::Path;
use std::sync::Mutex;

mod ask;
mod claude;
mod mask;
pub mod others;
mod reply;
pub mod unknown;
#[cfg(test)]
mod others_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod unknown_tests;

use self::claude::read_with_claude;

pub const HOUR_MS: u64 = 3_600_000;
pub const MAX_PER_HOUR: usize = 30;
const KEEP: usize = 32;
const LOST_MS: u64 = 120_000;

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
        let waiting = self.asked_at.back().is_some_and(|at| now.saturating_sub(*at) < LOST_MS);
        let busy = waiting && self.seen.iter().any(|(_, s)| *s == State::Asking);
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

pub(crate) static READINGS: Mutex<Readings> = Mutex::new(Readings::new());

fn screen_of(offer: &PhoneOffer, lang: &str) -> Option<Screen> {
    if offer.is_login() || offer.is_login_code() {
        return None;
    }
    let full: Vec<(u32, String)> = offer.options_full.iter().map(|o| (o.n, o.label.clone())).collect();
    let options = if full.is_empty() { offer.options.iter().map(|o| (o.n, o.label.clone())).collect() } else { full };
    Some(Screen { hash: offer.hash.clone(), text: offer.text.clone(), options, lang: lang.to_string() })
}

fn shown(r: &Reading) -> Value {
    let options: Vec<Value> = r.options.iter().map(|(n, plain)| json!({ "n": n, "plain": plain })).collect();
    json!({ "plain": r.plain, "options": options })
}

fn look(all: &Mutex<Readings>, on: bool, offer: &PhoneOffer, lang: Option<&str>, now: u64, body: &mut Value) -> Option<Screen> {
    let screen = screen_of(offer, lang?).filter(|_| on)?;
    let mut all = all.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = all.ready(&screen) {
        body["reading"] = shown(&r);
        return None;
    }
    all.reserve(&screen, now).then_some(screen)
}

pub fn add_to(data_dir: &Path, offer: &PhoneOffer, lang: Option<&str>, body: &mut Value) {
    let on = crate::settings::account_security::screen_reading(data_dir);
    let Some(screen) = look(&READINGS, on, offer, lang, crate::auth::now_ms(), body) else { return };
    let dir = data_dir.to_path_buf();
    crate::rt::spawn(async move {
        let got = match others::ask_other_devices(&screen).await {
            Some(reading) => Some(reading),
            None => read_here(&dir, screen.clone()).await,
        };
        READINGS.lock().unwrap_or_else(|e| e.into_inner()).finish(&screen, got);
    });
}

async fn read_here(data_dir: &Path, screen: Screen) -> Option<Reading> {
    read_with_claude(data_dir, &screen).await.inspect_err(|why| elog!("[ASN] screen reading failed: {why}")).ok()
}

async fn read_for_other<R: Future<Output = Option<Reading>>>(readings: &Mutex<Readings>, screen: Screen, read: impl Fn(Screen) -> R) -> Option<Reading> {
    let all = || readings.lock().unwrap_or_else(|e| e.into_inner());
    if !all().reserve(&screen, crate::auth::now_ms()) {
        return None;
    }
    let got = read(screen.clone()).await;
    all().finish(&screen, got.clone());
    got
}

pub fn reading_of(data_dir: &Path, offer: &PhoneOffer, lang: &str) -> Option<Value> {
    let mut body = json!({});
    add_to(data_dir, offer, Some(lang), &mut body);
    body.get_mut("reading").map(Value::take)
}
