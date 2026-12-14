use super::super::claude_screen::PromptText;
use super::notices::PhoneOffer;
use std::collections::hash_map::RandomState;
use std::collections::VecDeque;
use std::hash::BuildHasher;
use std::sync::{Mutex, OnceLock};

const KEEP: usize = 600;
const LISTED: usize = 5;
const COUNTDOWN_WORDS: &str = "Claude Code will automatically block";

#[derive(Clone, PartialEq, Eq)]
struct Shape {
    countdown: &'static str,
    lines: Vec<(u64, usize)>,
    options: u64,
    complete: bool,
    risk: u64,
}

static SEEN: Mutex<VecDeque<(String, Shape)>> = Mutex::new(VecDeque::new());
static WHY: Mutex<VecDeque<(String, String)>> = Mutex::new(VecDeque::new());

fn mark(s: &str) -> u64 {
    static KEYS: OnceLock<RandomState> = OnceLock::new();
    KEYS.get_or_init(RandomState::new).hash_one(s)
}

fn shape(p: &PromptText, options: &str, complete: bool, risk: &str) -> Shape {
    let steady = p.steady();
    let joined = p.text.split('\n').map(str::trim).collect::<Vec<_>>().join(" ");
    let countdown = match (joined.contains(COUNTDOWN_WORDS), steady != p.text) {
        (false, _) => "沒有",
        (true, true) => "有、已排除",
        (true, false) => "有、沒排除",
    };
    let lines = steady.split('\n').map(|l| (mark(l), l.chars().count())).collect();
    Shape { countdown, lines, options: mark(options), complete, risk: mark(risk) }
}

fn keep(hash: &str, s: Shape) {
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    seen.retain(|(h, _)| h != hash);
    seen.push_back((hash.to_string(), s));
    while seen.len() > KEEP {
        seen.pop_front();
    }
}

fn explain(hash: &str, now: &Shape) -> String {
    let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let Some((_, then)) = seen.iter().find(|(h, _)| h == hash) else {
        return format!("沒有出框當時的紀錄；現在倒數句={}，行數={}", now.countdown, now.lines.len());
    };
    let differ: Vec<String> = (0..then.lines.len().max(now.lines.len()))
        .filter(|&i| then.lines.get(i).map(|l| l.0) != now.lines.get(i).map(|l| l.0))
        .map(|i| {
            let len = |s: &Shape| s.lines.get(i).map_or_else(|| "無".to_string(), |l| l.1.to_string());
            format!("第{}行 {}→{}字", i + 1, len(then), len(now))
        })
        .collect();
    format!(
        "倒數句 當時={}、現在={}；行數 {}→{}；不同 {} 行 [{}]；選項{}、完整{}、危險判斷{}",
        then.countdown,
        now.countdown,
        then.lines.len(),
        now.lines.len(),
        differ.len(),
        differ.iter().take(LISTED).cloned().collect::<Vec<_>>().join("，"),
        if then.options == now.options { "同" } else { "不同" },
        if then.complete == now.complete { "同" } else { "不同" },
        if then.risk == now.risk { "同" } else { "不同" },
    )
}

fn of_offer(p: &PromptText, offer: &PhoneOffer) -> Shape {
    let options = format!("{:?}{:?}", offer.options, offer.options_full);
    shape(p, &options, offer.complete, &format!("{:?}", offer.risk))
}

pub(super) fn note(p: &PromptText, offer: &PhoneOffer) {
    keep(&offer.hash, of_offer(p, offer));
}

pub(super) fn report(asked: &str, p: &PromptText, offer: &PhoneOffer) {
    let why = explain(asked, &of_offer(p, offer));
    let mut held = WHY.lock().unwrap_or_else(|e| e.into_inner());
    held.push_back((asked.to_string(), why));
    while held.len() > KEEP {
        held.pop_front();
    }
}

pub(crate) fn logged_detail(hash: &str, detail: &str) -> String {
    let mut held = WHY.lock().unwrap_or_else(|e| e.into_inner());
    match held.iter().position(|(h, _)| h == hash).and_then(|i| held.remove(i)) {
        Some((_, why)) => format!("{detail}；{why}"),
        None => detail.to_string(),
    }
}

#[cfg(test)]
#[path = "mismatch_tests.rs"]
mod tests;
