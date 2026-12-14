use super::{classify, is_agent_row, is_rule, CURSOR, FOOTER_PREFIXES, STATUS_LINE_MARKS};

const SPINNER_GLYPHS: [char; 11] = ['·', '✢', '✳', '✶', '✻', '✽', '✣', '✤', '✱', '*', '∗'];
const RUNNING_MARKS: [&str; 2] = ["esc to interrupt", "queued messages"];
const RUNNING_LOOKBACK: usize = 12;
const BYPASS_HEAD: &str = "⏵⏵ bypass permissions on";
const MAX_FOOTER_ROWS: usize = 4;
const PASTE_PLACEHOLDER_HEAD: &str = "[Pastedtext#";

struct Cell {
    ch: char,
    dim: bool,
}

struct Frame {
    top: usize,
    bottom: usize,
    running: bool,
    bypass: Option<bool>,
}

fn apply_sgr(params: &str, dim: &mut bool) {
    let mut it = params.split(';');
    while let Some(token) = it.next() {
        if token.contains(':') {
            continue;
        }
        match token.parse::<u32>().unwrap_or(0) {
            0 | 22 => *dim = false,
            2 => *dim = true,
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

fn parse(escaped: &str) -> Vec<Vec<Cell>> {
    let mut rows: Vec<Vec<Cell>> = vec![Vec::new()];
    let mut dim = false;
    let mut chars = escaped.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                Some('[') => {
                    let mut params = String::new();
                    for p in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&p) {
                            if p == 'm' {
                                apply_sgr(&params, &mut dim);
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
                    row.push(Cell { ch, dim });
                }
            }
        }
    }
    rows
}

fn plain(rows: &[Vec<Cell>]) -> Vec<String> {
    rows.iter().map(|r| r.iter().map(|c| c.ch).collect::<String>().trim_end().to_string()).collect()
}

fn is_spinner_row(line: &str) -> bool {
    let mut it = line.trim_start().chars();
    it.next().is_some_and(|c| SPINNER_GLYPHS.contains(&c)) && it.next() == Some(' ') && line.contains('…')
}

fn is_running_row(line: &str) -> bool {
    is_spinner_row(line) || RUNNING_MARKS.iter().any(|m| line.contains(m))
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
    let blocked = footer.len() > MAX_FOOTER_ROWS
        || footer.iter().any(|l| l.starts_with(CURSOR) || l.contains("-- NORMAL") || FOOTER_PREFIXES.iter().any(|p| l.starts_with(p)));
    let marked = footer.iter().any(|l| STATUS_LINE_MARKS.iter().any(|m| l.contains(m)));
    if blocked || (need_status_mark && !marked) {
        return None;
    }
    if classify(&lines.join("\n")).is_some_and(|s| !(under_login && super::login_needs_command(&s))) {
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
    let mut cells = rows[row].iter();
    cells.next().is_some_and(|c| c.ch == CURSOR)
        && cells.next().map_or(true, |c| c.ch.is_whitespace())
        && cells.all(|c| c.dim || c.ch.is_whitespace())
}

fn squash(text: &str) -> String {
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

fn is_own(boxed: &str, text: &str) -> bool {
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
