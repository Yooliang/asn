use super::{AgentScreen, Screen};
use crate::agent_setup::proc::strip_ansi;
use crate::launch::claude_screen::input::prompt_box;
use crate::launch::claude_screen::{classify, ClaudeScreenKind};

const FOLDS_FROM_LINES: usize = 4;
const FOLDS_OVER_CHARS: usize = 800;
const SHOWN_CHARS: usize = 100;
const MAX_CHARS: usize = 10_000;

pub(crate) struct Claude;

impl AgentScreen for Claude {
    fn read(&self, screen: &str) -> Screen {
        let Some(seen) = prompt_box(screen) else { return overlay(screen) };
        match (seen.text.is_empty(), seen.running, seen.bypass) {
            (false, busy, _) => Screen::Filled { busy, text: seen.text },
            (true, true, Some(true)) => Screen::Busy,
            (true, true, _) => Screen::Guarded,
            (true, false, Some(_)) => Screen::Ready,
            (true, false, None) => Screen::Unknown,
        }
    }

    fn types_while_busy(&self) -> bool {
        true
    }

    fn overlay_keeps_box(&self) -> bool {
        true
    }

    fn pastes_directly(&self, body: &str) -> bool {
        let chars = body.chars().count();
        let folds = body.split('\n').count() >= FOLDS_FROM_LINES || chars > FOLDS_OVER_CHARS;
        let shown_and_sent = chars <= SHOWN_CHARS && !body.ends_with('\\');
        chars <= MAX_CHARS && (folds || shown_and_sent) && !body.trim_start().starts_with(['/', '!'])
    }
}

fn overlay(screen: &str) -> Screen {
    match classify(&strip_ansi(screen)) {
        Some(s) if matches!(s.kind, ClaudeScreenKind::Permission | ClaudeScreenKind::HeldMessage) => Screen::Permission,
        Some(s) if !s.options.is_empty() => Screen::Menu,
        _ => Screen::Unknown,
    }
}
