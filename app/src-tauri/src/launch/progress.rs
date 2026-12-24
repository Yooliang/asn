use super::claude_screen::input::{is_spinner_row, SPINNER_GLYPHS};
use super::claude_screen::{strip_unsafe, without_countdown};
use crate::key_tables::{SessionIdTable, TermIdTable};
use std::sync::Mutex;

pub(crate) const MAYBE_STUCK_AFTER_MS: u64 = 10 * 60 * 1000;
const SEEN_WITHIN_MS: u64 = 120_000;

const STEADY_GLYPH: char = SPINNER_GLYPHS[0];
const ELLIPSIS: char = '…';
const API_WAIT: &str = "Waiting for API response";
const RETRY_PARTS: [&str; 3] = ["retrying", "will retry in", "next try in"];
const STEADY_RETRY: &str = "等重新連上";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProgressVia {
    Engine,
    Screen,
    Unknown,
}

impl ProgressVia {
    #[cfg(test)]
    pub(crate) fn contract_via(self) -> Option<&'static str> {
        match self {
            ProgressVia::Engine => Some("engine"),
            ProgressVia::Screen => Some("screen"),
            ProgressVia::Unknown => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Progress {
    pub(crate) last_progress_at: Option<u64>,
    pub(crate) via: ProgressVia,
}

pub(crate) const UNKNOWN_PROGRESS: Progress = Progress { last_progress_at: None, via: ProgressVia::Unknown };

#[derive(Debug, Clone, Copy)]
pub(crate) enum ScreenRead<'a> {
    Unsupported,
    Failed,
    Seen(&'a str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScreenMark {
    hash: String,
    rest: String,
    retrying: bool,
    since: u64,
}

impl ScreenMark {
    fn of(text: &str, now: u64) -> Self {
        ScreenMark {
            hash: crate::term_remote::hash_hex(&steady_screen(text)),
            rest: crate::term_remote::hash_hex(&without_busy_rows(text)),
            retrying: text.lines().any(is_retry_row),
            since: now,
        }
    }

    fn no_progress_since(&self, prev: &ScreenMark) -> bool {
        self.hash == prev.hash || ((self.retrying || prev.retrying) && self.rest == prev.rest)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProgressStep {
    pub(crate) progress: Progress,
    pub(crate) mark: Option<ScreenMark>,
}

fn is_retry_row(line: &str) -> bool {
    let mut chars = line.trim_start().chars();
    let glyph = chars.next().is_some_and(|c| SPINNER_GLYPHS.contains(&c));
    let Some(note) = chars.as_str().strip_prefix(' ').filter(|_| glyph) else { return false };
    note.starts_with(API_WAIT) || note.split(" · ").skip(1).any(|part| RETRY_PARTS.iter().any(|p| part.starts_with(p)))
}

fn is_busy_row(line: &str) -> bool {
    is_spinner_row(line) || is_retry_row(line)
}

fn without_busy_rows(text: &str) -> String {
    steady_screen(&text.lines().filter(|l| !is_busy_row(l)).collect::<Vec<_>>().join("\n"))
}

fn steady_spinner_row(line: &str) -> Option<String> {
    let mut chars = line.trim_start().chars();
    chars.next();
    let rest = chars.as_str();
    let cut = rest.find(ELLIPSIS)? + ELLIPSIS.len_utf8();
    let tail = &rest[cut..];
    let dynamic_tail = tail.is_empty() || (tail.starts_with(" (") && tail.ends_with(')'));
    dynamic_tail.then(|| format!("{STEADY_GLYPH}{}", &rest[..cut]))
}

fn steady_line(line: &str) -> String {
    let clean = strip_unsafe(line);
    let clean = clean.trim_end();
    if is_retry_row(clean) {
        return format!("{STEADY_GLYPH} {STEADY_RETRY}");
    }
    if is_spinner_row(clean) {
        if let Some(steady) = steady_spinner_row(clean) {
            return steady;
        }
    }
    clean.to_string()
}

pub(crate) fn steady_screen(text: &str) -> String {
    let unified = text.replace("\r\n", "\n");
    let mut lines: Vec<String> = without_countdown(&unified).split('\n').map(steady_line).collect();
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    lines.join("\n")
}

pub(crate) fn screen_mark(read: ScreenRead<'_>, prev: Option<&ScreenMark>, now: u64) -> Option<ScreenMark> {
    match read {
        ScreenRead::Unsupported => None,
        ScreenRead::Failed => prev.cloned(),
        ScreenRead::Seen(text) => {
            let seen = ScreenMark::of(text, now);
            let since = prev.filter(|p| seen.no_progress_since(p)).map_or(now, |p| p.since);
            Some(ScreenMark { since, ..seen })
        }
    }
}

pub(crate) fn progress_step(engine_at: Option<u64>, read: ScreenRead<'_>, prev: Option<&ScreenMark>, now: u64) -> ProgressStep {
    let mark = screen_mark(read, prev, now);
    let progress = match (engine_at, read, &mark) {
        (Some(at), _, _) => Progress { last_progress_at: Some(at), via: ProgressVia::Engine },
        (None, ScreenRead::Seen(_), Some(seen)) => Progress { last_progress_at: Some(seen.since), via: ProgressVia::Screen },
        _ => UNKNOWN_PROGRESS,
    };
    ProgressStep { progress, mark }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BusyHint {
    Plugin,
    Spinner,
}

pub(crate) fn busy_hint(mod_state: Option<&str>) -> Option<BusyHint> {
    match mod_state {
        Some("busy") => Some(BusyHint::Plugin),
        None => Some(BusyHint::Spinner),
        _ => None,
    }
}

fn shows_work(hint: BusyHint, text: &str) -> bool {
    hint == BusyHint::Plugin || text.lines().any(is_busy_row)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stall {
    since: u64,
    seen_at: u64,
}

#[derive(Default)]
pub(crate) struct StallWatch {
    marks: TermIdTable<ScreenMark>,
    stalls: TermIdTable<Stall>,
}

impl StallWatch {
    pub(crate) fn sweep(&mut self, hints: &TermIdTable<BusyHint>, now: u64) {
        self.marks.retain(|id, _| hints.contains_key(id));
        self.stalls.retain(|id, s| hints.contains_key(id) && now.saturating_sub(s.seen_at) <= SEEN_WITHIN_MS);
    }

    pub(crate) fn see(&mut self, id: &str, hint: BusyHint, read: ScreenRead<'_>, asking: bool, now: u64) {
        let read = match read {
            ScreenRead::Seen(text) if asking || !shows_work(hint, text) => ScreenRead::Unsupported,
            other => other,
        };
        let step = progress_step(None, read, self.marks.get(id), now);
        match step.mark {
            Some(mark) => self.marks.insert(id.to_string(), mark),
            None => self.marks.remove(id),
        };
        match step.progress.last_progress_at.filter(|since| now.saturating_sub(*since) > MAYBE_STUCK_AFTER_MS) {
            Some(since) => self.stalls.insert(id.to_string(), Stall { since, seen_at: now }),
            None => self.stalls.remove(id),
        };
    }

    pub(crate) fn by_session<'a>(&self, session_of: impl Fn(&str) -> Option<&'a str>) -> SessionIdTable<u64> {
        self.stalls.iter().filter_map(|(id, s)| Some((session_of(id)?.to_string(), s.since))).collect()
    }
}

static STALLED: Mutex<Option<SessionIdTable<u64>>> = Mutex::new(None);

pub(crate) fn publish_stalled(stalled: SessionIdTable<u64>) {
    if let Ok(mut g) = STALLED.lock() {
        *g = Some(stalled);
    }
}

pub(crate) fn stalled_sessions() -> SessionIdTable<u64> {
    STALLED.lock().ok().and_then(|g| g.clone()).unwrap_or_default()
}
