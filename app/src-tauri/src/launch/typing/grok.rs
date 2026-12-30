use super::super::claude_screen::input::{is_own, squash};
use super::{fits_one_paste, AgentScreen, Screen};
use crate::agent_setup::proc::strip_ansi;
use crate::launch::claude_screen::is_rule;
use crate::launch::term::grok_prompt::only_suggested;

const PROMPT: char = '❯';
const PANEL: char = '┃';
const ANSWER_FOOTER: &str = "Tab:next answer";
const TRUST: &str = "Do you trust the contents of this directory?";
const RUNNING: [&str; 2] = ["[stop]", "Queued ·"];
const CANCEL: &str = "Ctrl+c:cancel";
const RUNNING_LOOKBACK: usize = 4;
const FOLDS_FROM_LINES: usize = 4;
const SHOWN_CHARS: usize = 200;

pub(crate) struct Grok;

impl AgentScreen for Grok {
    fn read(&self, screen: &str) -> Screen {
        let plain = strip_ansi(screen);
        let lines: Vec<&str> = plain.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        input_box(&lines).unwrap_or_else(|| overlay(&lines))
    }

    fn types_while_busy(&self) -> bool {
        false
    }

    fn pastes(&self, body: &str) -> bool {
        let seen_whole = body.split('\n').count() >= FOLDS_FROM_LINES || body.chars().count() <= SHOWN_CHARS;
        let picks_file = body.split_whitespace().last().is_some_and(|word| word.starts_with('@'));
        fits_one_paste(body) && seen_whole && !picks_file
    }

    fn holds(&self, boxed: &str, line: &str) -> bool {
        let count = line.split('\n').count();
        is_own(&squash(boxed), line) || (count >= FOLDS_FROM_LINES && boxed == format!("[Pasted: {count} lines]"))
    }
}

fn input_box(lines: &[&str]) -> Option<Screen> {
    let bottom = lines.iter().rposition(|l| l.starts_with('╰'))?;
    let top = lines[..bottom].iter().rposition(|l| l.starts_with('╭'))?;
    let below = &lines[bottom + 1..];
    if below.len() > 1 {
        return None;
    }
    let inner: Vec<&str> = lines[top + 1..bottom].iter().map(|l| l.strip_prefix('│')?.strip_suffix('│').map(str::trim)).collect::<Option<_>>()?;
    let (first, rest) = inner.split_first()?;
    let first = first.strip_prefix(PROMPT)?.trim();
    if top > 0 && is_rule(lines[top - 1]) {
        return Some(Screen::Menu);
    }
    let footer = below.first().copied().unwrap_or("");
    let busy = footer.contains(CANCEL) || lines[top.saturating_sub(RUNNING_LOOKBACK)..top].iter().any(|l| RUNNING.iter().any(|m| l.contains(m)));
    let text = std::iter::once(first).chain(rest.iter().copied()).collect::<Vec<_>>().join("\n").trim().to_string();
    let empty = text.is_empty() || only_suggested(footer);
    Some(match (empty, busy) {
        (false, _) => Screen::Filled { busy, text },
        (true, true) => Screen::Busy,
        (true, false) => Screen::Ready,
    })
}

fn overlay(lines: &[&str]) -> Screen {
    let Some((last, above)) = lines.split_last() else { return Screen::Unknown };
    if above.last().is_some_and(|l| l.starts_with(PANEL)) {
        return if last.contains(ANSWER_FOOTER) { Screen::Menu } else { Screen::Permission };
    }
    if lines.contains(&TRUST) {
        return Screen::Menu;
    }
    Screen::Unknown
}
