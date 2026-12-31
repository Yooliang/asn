use super::{safe_to_paste, AgentScreen, Screen};
use crate::agent_setup::proc::strip_ansi;
use crate::launch::claude_screen::input::parse;
use crate::launch::claude_screen::is_rule;
use crate::launch::term::grok_prompt::{ASK_HINT, EDGE};
use crate::launch::term::GROK_TRUST_MARK;
use crate::vendor_grok::screen::{only_suggested, BUSY_CANCEL, BUSY_STOP};

const PROMPT: char = '❯';
const SIDE: char = '│';
const SGR_ITALIC: usize = 3;
const BUSY_FOOTERS: [&str; 3] = [BUSY_CANCEL, "Enter:queue", "Enter:send now"];
const KNOWN_FOOTERS: [&str; 3] = [":shortcuts", "Shift+Tab:mode", "Grok Build"];
const RUNNING_LOOKBACK: usize = 4;
const TRUST_TAIL: usize = 6;
const FOLDS_FROM_LINES: usize = 4;
const SHOWN_CHARS: usize = 100;

pub(crate) struct Grok;

impl AgentScreen for Grok {
    fn read(&self, screen: &str) -> Screen {
        let plain = strip_ansi(screen);
        let lines: Vec<&str> = plain.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if lines.iter().rev().take(TRUST_TAIL + 1).any(|l| l.starts_with(GROK_TRUST_MARK)) {
            return Screen::Menu;
        }
        input_box(&lines, is_suggested(screen)).unwrap_or_else(|| overlay(&lines))
    }

    fn types_while_busy(&self) -> bool {
        false
    }

    fn pastes_directly(&self, body: &str) -> bool {
        let can_confirm = self.folded(body).is_some() || body.chars().count() <= SHOWN_CHARS;
        let opens_list = body.split_whitespace().last().is_some_and(|word| word.starts_with(['@', '/']));
        safe_to_paste(body) && can_confirm && !opens_list
    }

    fn folded(&self, pasted: &str) -> Option<String> {
        let lines = pasted.split('\n').count();
        (lines >= FOLDS_FROM_LINES).then(|| format!("[Pasted: {lines} lines]"))
    }
}

fn is_suggested(escaped: &str) -> bool {
    let rows = parse(escaped);
    let Some((row, at)) = rows.iter().rev().find_map(|row| row.iter().position(|c| c.ch == PROMPT).map(|at| (row, at))) else { return false };
    let mut words = row[at + 1..].iter().filter(|c| !c.ch.is_whitespace() && c.ch != SIDE).peekable();
    words.peek().is_some() && words.all(|c| c.style.has(SGR_ITALIC))
}

fn input_box(lines: &[&str], suggested: bool) -> Option<Screen> {
    let bottom = lines.iter().rposition(|l| l.starts_with('╰'))?;
    let top = lines[..bottom].iter().rposition(|l| l.starts_with('╭'))?;
    let below = &lines[bottom + 1..];
    if below.len() > 1 {
        return None;
    }
    let inner: Vec<&str> = lines[top + 1..bottom].iter().map(|l| l.strip_prefix(SIDE)?.strip_suffix(SIDE).map(str::trim)).collect::<Option<_>>()?;
    let (first, rest) = inner.split_first()?;
    let first = first.strip_prefix(PROMPT)?.trim();
    if top > 0 && is_rule(lines[top - 1]) {
        return Some(Screen::Menu);
    }
    let footer = below.first().copied().unwrap_or("");
    let shows = |marks: &[&str]| marks.iter().any(|m| footer.contains(m));
    let busy = shows(&BUSY_FOOTERS) || lines[top.saturating_sub(RUNNING_LOOKBACK)..top].iter().any(|l| l.ends_with(BUSY_STOP));
    let text = std::iter::once(first).chain(rest.iter().copied()).collect::<Vec<_>>().join("\n").trim().to_string();
    let empty = text.is_empty() || suggested || only_suggested(footer);
    Some(match (empty, busy) {
        (false, _) => Screen::Filled { busy, text },
        (true, true) => Screen::Busy,
        (true, false) if shows(&KNOWN_FOOTERS) => Screen::Ready,
        (true, false) => Screen::Unknown,
    })
}

fn overlay(lines: &[&str]) -> Screen {
    let Some((_, above)) = lines.split_last() else { return Screen::Unknown };
    if !above.last().is_some_and(|l| l.starts_with(EDGE)) {
        return Screen::Unknown;
    }
    let asks = above.iter().rev().take_while(|l| l.starts_with(EDGE)).any(|l| l.contains(ASK_HINT));
    if asks { Screen::Menu } else { Screen::Permission }
}
