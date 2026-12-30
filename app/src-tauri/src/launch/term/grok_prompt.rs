use super::prompt::{cap_tail, clean_text, AnswerKey, ScreenPrompt};
use super::{TermOption, PROMPT_TEXT_CHARS};
use crate::text_clip::clip_chars;

pub(in crate::launch) const EDGE: char = '┃';
const PICK_FOOTERS: [&str; 2] = ["Tab:next option", "Tab:next answer"];
pub(in crate::launch) const ASK_HINT: &str = "↑/↓ navigate";
const HINTS: [&str; 2] = ["←/→ widen/narrow scope", ASK_HINT];
const SUGGESTED: &str = "accept suggestion";
const TYPED: &str = "Enter:send";

struct Row {
    key: Option<char>,
    many: bool,
    chosen: bool,
    label: String,
}

fn row(line: &str) -> Option<Row> {
    let line = line.trim_start();
    let (key, rest) = match line.split_once(' ') {
        Some((k, rest)) if k.len() == 1 && k.as_bytes()[0].is_ascii_alphanumeric() => (k.chars().next(), rest),
        _ => (None, line),
    };
    let (many, chosen, label) = [("(○) ", false, false), ("(●) ", false, true), ("[ ] ", true, false), ("[x] ", true, true)].into_iter().find_map(|(mark, many, chosen)| rest.strip_prefix(mark).map(|l| (many, chosen, l)))?;
    Some(Row { key, many, chosen, label: clean_text(label).split("  ").map(str::trim).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("：") })
}

fn panel(text: &str) -> Option<Vec<&str>> {
    let lines: Vec<&str> = text.lines().collect();
    let last = lines.iter().rposition(|l| l.trim_start().starts_with(EDGE))?;
    let below: Vec<&str> = lines[last + 1..].iter().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
    if below.len() != 1 || !PICK_FOOTERS.iter().any(|f| below[0].contains(f)) {
        return None;
    }
    let mut from = last;
    while from > 0 && lines[from - 1].trim_start().starts_with(EDGE) {
        from -= 1;
    }
    Some(lines[from..=last].iter().map(|l| l.trim_start().trim_start_matches(EDGE)).collect())
}

fn numbered(rows: &[Row]) -> impl Iterator<Item = (char, &Row)> {
    rows.iter().filter_map(|r| r.key.filter(char::is_ascii_digit).map(|k| (k, r)))
}

pub(super) fn grok_prompt(text: &str) -> Option<ScreenPrompt> {
    let panel = panel(text)?;
    let first = panel.iter().position(|l| row(l).is_some())?;
    let rows: Vec<Row> = panel.iter().filter_map(|l| row(l)).collect();
    let question = panel[..first].iter().map(|l| clean_text(l.trim_start().trim_start_matches(['›', '│']))).filter(|l| !l.is_empty() && !HINTS.iter().any(|h| l.contains(h))).collect::<Vec<_>>().join("\n");
    if question.is_empty() {
        return None;
    }
    let options: Vec<TermOption> = numbered(&rows).zip(1..).map(|((_, r), n)| TermOption { n, label: r.label.clone() }).collect();
    if options.is_empty() || rows.iter().any(|r| r.many) {
        let shown = panel.iter().map(|l| clean_text(l)).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
        return Some(ScreenPrompt { kind: "unknown_prompt", text: cap_tail(&shown, PROMPT_TEXT_CHARS), options: Vec::new(), cursor: 0 });
    }
    let cursor = numbered(&rows).zip(1..).find(|((_, r), _)| r.chosen).map_or(1, |(_, n)| n);
    Some(ScreenPrompt { kind: "menu", text: clip_chars(&question, PROMPT_TEXT_CHARS), options, cursor })
}

pub(super) fn grok_pick(text: &str, n: u32) -> Option<AnswerKey> {
    let rows: Vec<Row> = panel(text)?.iter().filter_map(|l| row(l)).collect();
    let key = numbered(&rows).nth(n.checked_sub(1)? as usize).map(|(k, _)| k)?;
    Some(AnswerKey::Char(key))
}

pub(in crate::launch) fn only_suggested(text: &str) -> bool {
    text.lines().rev().find(|l| !l.trim().is_empty()).is_some_and(|l| l.contains(SUGGESTED) && !l.contains(TYPED))
}

#[cfg(test)]
#[path = "grok_prompt_tests.rs"]
mod tests;
