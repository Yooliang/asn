use super::claude_screen::input::{is_spinner_row, SPINNER_GLYPHS};
use super::claude_screen::{strip_unsafe, without_countdown};

const STEADY_GLYPH: char = SPINNER_GLYPHS[0];
const ELLIPSIS: char = '…';

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProgressVia {
    Engine,
    Screen,
    Unknown,
}

impl ProgressVia {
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
    since: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProgressStep {
    pub(crate) progress: Progress,
    pub(crate) mark: Option<ScreenMark>,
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
            let hash = crate::term_remote::hash_hex(&steady_screen(text));
            match prev {
                Some(mark) if mark.hash == hash => Some(mark.clone()),
                _ => Some(ScreenMark { hash, since: now }),
            }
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
