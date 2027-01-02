use super::{classify, is_agent_row, is_footer_line, CURSOR, STATUS_LINE_MARKS};
use crate::launch::screen_rule::is_rule;

pub(crate) const SPINNER_GLYPHS: [char; 11] = ['·', '✢', '✳', '✶', '✻', '✽', '✣', '✤', '✱', '*', '∗'];
const RUNNING_MARKS: [&str; 2] = ["esc to interrupt", "queued messages"];
const RUNNING_LOOKBACK: usize = 12;
const BYPASS_HEAD: &str = "⏵⏵ bypass permissions on";
const MAX_FOOTER_ROWS: usize = 4;
const SUGGESTION_WRAP_INDENT: usize = 20;
const PASTE_PLACEHOLDER_HEAD: &str = "[Pastedtext#";

const DIM: usize = 2;
const REVERSED: usize = 7;

#[derive(Clone, Copy, Default)]
pub(crate) struct Style([bool; 8]);

impl Style {
    pub(crate) fn has(self, code: usize) -> bool {
        self.0[code]
    }
}

pub(crate) struct Cell {
    pub(crate) ch: char,
    pub(crate) style: Style,
}

struct Frame {
    top: usize,
    bottom: usize,
    running: bool,
    bypass: Option<bool>,
}

fn apply_sgr(params: &str, style: &mut Style) {
    let mut it = params.split(';');
    while let Some(token) = it.next() {
        if token.contains(':') {
            continue;
        }
        match token.parse::<usize>().unwrap_or(0) {
            0 => *style = Style::default(),
            on @ 1..=7 => style.0[on] = true,
            22 => style.0[DIM] = false,
            off @ 23..=27 => style.0[off - 20] = false,
            38 | 48 | 58 => {
                let skip = match it.next() {
                    Some("5") => 1,
                    Some("2") => 3,
                    _ => 0,
                };
                for _ in 0..skip {
                    it.next();
                }
            }
            _ => {}
        }
    }
}

pub(crate) fn parse(escaped: &str) -> Vec<Vec<Cell>> {
    let mut rows: Vec<Vec<Cell>> = vec![Vec::new()];
    let mut style = Style::default();
    let mut chars = escaped.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                Some('[') => {
                    let mut params = String::new();
                    for p in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&p) {
                            if p == 'm' {
                                apply_sgr(&params, &mut style);
                            }
                            break;
                        }
                        params.push(p);
                    }
                }
                Some(']') => {
                    while let Some(p) = chars.next() {
                        if p == '\u{7}' || (p == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                Some('(' | ')') => {
                    chars.next();
                }
                _ => {}
            },
            '\n' => rows.push(Vec::new()),
            '\r' => {}
            ch => {
                if let Some(row) = rows.last_mut() {
                    row.push(Cell { ch, style });
                }
            }
        }
    }
    rows
}

fn plain(rows: &[Vec<Cell>]) -> Vec<String> {
    rows.iter().map(|r| r.iter().map(|c| c.ch).collect::<String>().trim_end().to_string()).collect()
}

pub(crate) fn is_spinner_row(line: &str) -> bool {
    let mut it = line.trim_start().chars();
    it.next().is_some_and(|c| SPINNER_GLYPHS.contains(&c)) && it.next() == Some(' ') && line.contains('…')
}

fn is_running_row(line: &str) -> bool {
    is_spinner_row(line) || RUNNING_MARKS.iter().any(|m| line.contains(m))
}

fn is_login_suggestions(below: &[String]) -> bool {
    let Some((first, rest)) = below.split_first() else { return false };
    let picked = first.trim_start().strip_prefix(CURSOR).is_some_and(|l| l.split_whitespace().next() == Some(super::LOGIN_COMMAND));
    picked && rest.iter().all(|l| l.trim_start().starts_with('/') || super::indent_of(l) >= SUGGESTION_WRAP_INDENT)
}

fn input_frame(lines: &[String], need_status_mark: bool, under_login: bool) -> Option<Frame> {
    let mut end = lines.len();
    while end > 0 && (lines[end - 1].is_empty() || is_agent_row(&lines[end - 1])) {
        end -= 1;
    }
    let bottom = (0..end).rev().find(|&i| is_rule(&lines[i]))?;
    let top = (0..bottom).rev().find(|&i| is_rule(&lines[i]))?;
    if bottom < top + 2 || !lines[top + 1].starts_with(CURSOR) {
        return None;
    }
    let footer: Vec<&str> = lines[bottom + 1..end].iter().map(|l| l.trim()).filter(|l| !l.is_empty() && !is_agent_row(l)).collect();
    let suggested = under_login && is_login_suggestions(&lines[bottom + 1..end]);
    let (footer, shown) = if suggested { (Vec::new(), &lines[..=bottom]) } else { (footer, lines) };
    let blocked = footer.len() > MAX_FOOTER_ROWS
        || footer.iter().any(|l| l.starts_with(CURSOR) || l.contains("-- NORMAL") || is_footer_line(l));
    let marked = footer.iter().any(|l| STATUS_LINE_MARKS.iter().any(|m| l.contains(m)));
    if blocked || (need_status_mark && !marked) {
        return None;
    }
    if classify(&shown.join("\n")).is_some_and(|s| !(under_login && super::login_needs_command(&s))) {
        return None;
    }
    let running = footer.iter().any(|l| is_running_row(l)) || lines[top.saturating_sub(RUNNING_LOOKBACK)..top].iter().any(|l| is_running_row(l));
    let bypass = if footer.iter().any(|l| l.starts_with(BYPASS_HEAD)) { Some(true) } else { marked.then_some(false) };
    Some(Frame { top, bottom, running, bypass })
}

pub fn empty_prompt(escaped: &str, cursor_x: i64, cursor_y: i64) -> bool {
    empty_prompt_in(escaped, cursor_x, cursor_y, false)
}

pub fn empty_prompt_under_login(escaped: &str, cursor_x: i64, cursor_y: i64) -> bool {
    empty_prompt_in(escaped, cursor_x, cursor_y, true)
}

fn empty_prompt_in(escaped: &str, cursor_x: i64, cursor_y: i64, under_login: bool) -> bool {
    let rows = parse(escaped);
    let lines = plain(&rows);
    let Some(frame) = input_frame(&lines, true, under_login) else { return false };
    let row = frame.top + 1;
    if (frame.running && frame.bypass != Some(true)) || frame.bottom != row + 1 || cursor_x != 2 || usize::try_from(cursor_y) != Ok(row) {
        return false;
    }
    nothing_typed(&rows[row])
}

fn nothing_typed(row: &[Cell]) -> bool {
    let mut cells = row.iter();
    let marked = cells.next().is_some_and(|c| c.ch == CURSOR) && cells.next().map_or(true, |c| c.ch.is_whitespace());
    let words: Vec<Style> = cells.filter(|c| !c.ch.is_whitespace()).map(|c| c.style).collect();
    let hint = match words.split_first() {
        Some((first, rest)) if first.has(REVERSED) && !rest.is_empty() => rest,
        _ => &words[..],
    };
    marked && hint.iter().all(|s| s.has(DIM))
}

pub(crate) struct PromptBox {
    pub(crate) text: String,
    pub(crate) running: bool,
    pub(crate) bypass: Option<bool>,
}

pub(crate) fn prompt_box(escaped: &str) -> Option<PromptBox> {
    let rows = parse(escaped);
    let lines = plain(&rows);
    let Frame { top, bottom, running, bypass } = input_frame(&lines, false, false)?;
    let hint_only = nothing_typed(&rows[top + 1]) && rows[top + 2..bottom].iter().flatten().all(|c| c.ch.is_whitespace() || c.style.has(DIM));
    let inside = lines[top + 1..bottom].join("\n");
    let text = if hint_only { String::new() } else { inside.strip_prefix(CURSOR).unwrap_or(&inside).trim().to_string() };
    Some(PromptBox { text, running, bypass })
}

pub(crate) fn squash(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

fn is_paste_placeholder(boxed: &str, newlines: usize) -> bool {
    let Some(rest) = boxed.strip_prefix(PASTE_PLACEHOLDER_HEAD) else { return false };
    let after_number = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    if after_number.len() == rest.len() {
        return false;
    }
    if newlines == 0 {
        return after_number == "]";
    }
    after_number == format!("+{newlines}lines]") || (newlines == 1 && after_number == "+1line]")
}

fn boxed_frame(escaped: &str, under_login: bool) -> Option<(Frame, String)> {
    let rows = parse(escaped);
    let lines = plain(&rows);
    let frame = input_frame(&lines, false, under_login)?;
    let mut boxed = String::new();
    for (i, line) in lines[frame.top + 1..frame.bottom].iter().enumerate() {
        let body = if i == 0 { line.strip_prefix(CURSOR).unwrap_or(line) } else { line };
        boxed.push_str(&squash(body));
    }
    Some((frame, boxed))
}

pub(crate) fn is_own(boxed: &str, text: &str) -> bool {
    !boxed.is_empty() && (boxed == squash(text) || is_paste_placeholder(boxed, text.matches('\n').count()))
}

pub fn holds_only(escaped: &str, text: &str) -> bool {
    boxed_frame(escaped, false).is_some_and(|(_, b)| is_own(&b, text))
}

pub fn released(escaped: &str, text: &str) -> bool {
    boxed_frame(escaped, false).is_some_and(|(_, b)| !is_own(&b, text))
}

pub fn shows_bypass(escaped: &str) -> bool {
    boxed_frame(escaped, false).is_some_and(|(f, _)| f.bypass == Some(true))
}

pub fn ready_to_enter(escaped: &str, text: &str, bypass_before: bool) -> bool {
    holds_only(escaped, text) && boxed_frame(escaped, false).is_some_and(|(f, _)| !f.running || f.bypass.unwrap_or(bypass_before))
}

pub fn login_typed(escaped: &str) -> bool {
    boxed_frame(escaped, true).is_some_and(|(f, b)| !f.running && is_own(&b, super::LOGIN_COMMAND))
}

pub fn login_released(escaped: &str) -> bool {
    boxed_frame(escaped, true).is_some_and(|(_, b)| !is_own(&b, super::LOGIN_COMMAND))
}
