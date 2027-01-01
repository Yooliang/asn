use super::{AgentScreen, Screen};
use crate::agent_setup::proc::strip_ansi;
use crate::launch::claude_screen::is_rule;

const PROMPT: char = '>';
const IDLE_FOOTER: &str = "? for shortcuts";
const BUSY_FOOTERS: [&str; 2] = ["esc to cancel", "Press up to edit queued messages"];
const NEEDS_YOU: &str = "needs you";
const PERMISSION_HEAD: &str = "Requesting permission for:";
const MENU_HINT: &str = "↑/↓";
const SPINNER_LOOKBACK: usize = 4;

pub(crate) struct Agy;

impl AgentScreen for Agy {
    fn read(&self, screen: &str) -> Screen {
        let plain = strip_ansi(screen);
        let lines: Vec<&str> = plain.lines().map(str::trim_end).filter(|l| !l.is_empty()).collect();
        input_box(&lines).unwrap_or_else(|| overlay(&lines))
    }

    fn types_while_busy(&self) -> bool {
        false
    }
}

fn input_box(lines: &[&str]) -> Option<Screen> {
    let bottom = lines.iter().rposition(|l| is_rule(l))?;
    let top = lines[..bottom].iter().rposition(|l| is_rule(l))?;
    let below = &lines[bottom + 1..];
    if below.len() > 1 {
        return None;
    }
    let (first, rest) = lines[top + 1..bottom].split_first()?;
    let first = first.strip_prefix(PROMPT)?;
    let text = std::iter::once(first).chain(rest.iter().copied()).collect::<Vec<_>>().join("\n").trim().to_string();
    let footer = below.first().map_or("", |l| l.trim_start());
    if footer.contains(NEEDS_YOU) {
        return Some(Screen::Permission);
    }
    let busy = BUSY_FOOTERS.iter().any(|m| footer.starts_with(m)) || lines[top.saturating_sub(SPINNER_LOOKBACK)..top].iter().any(|l| is_spinner(l));
    Some(match (text.is_empty(), busy) {
        (false, _) => Screen::Filled { busy, text },
        (true, true) => Screen::Busy,
        (true, false) if footer.starts_with(IDLE_FOOTER) => Screen::Ready,
        (true, false) => Screen::Unknown,
    })
}

fn is_spinner(line: &str) -> bool {
    line.chars().next().is_some_and(|c| ('\u{2800}'..='\u{28ff}').contains(&c))
}

fn overlay(lines: &[&str]) -> Screen {
    let starts = |head: &str| lines.iter().any(|l| l.trim_start().starts_with(head));
    if starts(PERMISSION_HEAD) || lines.last().is_some_and(|l| l.contains(NEEDS_YOU)) {
        Screen::Permission
    } else if starts(MENU_HINT) {
        Screen::Menu
    } else {
        Screen::Unknown
    }
}
