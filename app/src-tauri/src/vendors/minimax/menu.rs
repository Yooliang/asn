use crate::text_clip::clean_text;
use crate::vendor_adapter::{Menu, ENTER, SHOWN_CHARS};

const BELOW_PANEL: usize = 1;
const WAY_OUT: &str = "Esc ";
const APPROVE: &str = "↑/↓ choose · Enter confirm";
const ASK_ONE: &str = "select · Enter send";
const CONFIRM_DENY: &str = "Enter deny";
const ALLOW: &str = "Allow";
const ALLOW_FOR_GOOD: &str = "Always allow";
const DENY: &str = "Deny";
const OWN_WORDS: &str = "Other…";
const SCOPE: &str = "Always ";
const MORE: &str = "Ctrl+E";
const ALL_OPEN: &str = "Ctrl+E collapse";
const SCROLLS: &str = "PgUp";

struct Row {
    key: char,
    chosen: bool,
    label: String,
}

struct Panel<'a> {
    body: Vec<&'a str>,
    hint: String,
    whole: bool,
}

fn inside(line: &str) -> Option<&str> {
    line.strip_prefix('│')?.strip_suffix('│')
}

fn panel(text: &str) -> Option<Panel<'_>> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let end = lines.iter().rposition(|l| l.starts_with('╰'))?;
    if lines.len() - end - 1 > BELOW_PANEL {
        return None;
    }
    let top = lines[..end].iter().rposition(|l| l.starts_with('╭'))?;
    let cut = top + lines[top..end].iter().rposition(|l| l.starts_with('├'))?;
    let hint = lines[cut + 1..end].iter().filter_map(|l| inside(l)).map(str::trim).collect::<Vec<_>>().join(" ");
    let drawn = &lines[top + 1..cut];
    let body: Vec<&str> = drawn.iter().filter_map(|l| inside(l)).collect();
    let whole = body.len() == drawn.len();
    hint.contains(WAY_OUT).then_some(Panel { body, hint, whole })
}

fn blank(line: &&str) -> bool {
    line.trim().is_empty()
}

fn row(line: &str) -> Option<Row> {
    let line = line.trim_start();
    let (key, rest) = line.trim_start_matches('›').trim_start().split_once(' ')?;
    let key = key.parse::<char>().ok().filter(char::is_ascii_digit)?;
    Some(Row { key, chosen: line.starts_with('›'), label: rest.trim().to_string() })
}

fn rows(body: &[&str]) -> Option<(usize, Vec<Row>)> {
    let start = body.iter().rposition(blank)? + 1;
    let rows: Vec<Row> = body[start..].iter().map(|l| row(l)).collect::<Option<_>>()?;
    let in_order = rows.iter().zip('1'..).all(|(r, n)| r.key == n);
    (in_order && rows.iter().filter(|r| r.chosen).count() == 1).then_some((start, rows))
}

fn above_scope<'a, 'b>(body: &'b [&'a str]) -> &'b [&'a str] {
    match body.iter().rposition(blank) {
        Some(i) if body.get(i + 1).is_some_and(|l| l.trim_start().starts_with(SCOPE)) => &body[..i],
        _ => body,
    }
}

fn shown(body: &[&str]) -> String {
    body.iter().map(|l| clean_text(l)).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

fn two_parts(label: &str) -> String {
    label.split("  ").map(str::trim).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("：")
}

fn offer(text: String, rows: Vec<Row>, label: fn(&str) -> String) -> Option<Menu> {
    let cursor = rows.iter().zip(1..).find(|(r, _)| r.chosen).map_or(1, |(_, n)| n);
    Some(Menu { text, options: rows.iter().map(|r| (r.key, clean_text(&label(&r.label)))).collect(), cursor })
}

fn approval(panel: &Panel) -> Option<Menu> {
    let body = above_scope(&panel.body);
    let (start, mut rows) = rows(body)?;
    if !rows.first()?.label.starts_with(ALLOW) || !rows.last()?.label.starts_with(DENY) {
        return None;
    }
    let text = shown(&body[..start]);
    let folded = body.iter().any(|l| l.contains(MORE) && !l.contains(ALL_OPEN)) || panel.hint.contains(SCROLLS) || text.chars().count() > SHOWN_CHARS;
    rows.retain(|r| !r.label.starts_with(ALLOW_FOR_GOOD) && !(folded && r.label.starts_with(ALLOW)));
    let text = if folded { crate::i18n::text("zh-Hant", "launch.term_not_all_shown", &[]) + "\n" + &text } else { text };
    offer(text, rows, two_parts)
}

fn question(panel: &Panel) -> Option<Menu> {
    let (start, mut rows) = rows(&panel.body)?;
    rows.pop_if(|r| r.label == OWN_WORDS);
    offer(shown(&panel.body[..start]), rows, str::to_string)
}

pub fn read(text: &str) -> Option<Menu> {
    let panel = panel(text)?;
    let read = match panel.hint.as_str() {
        _ if !panel.whole => None,
        h if h.contains(CONFIRM_DENY) => Some(Menu { text: shown(&panel.body), options: vec![(ENTER, DENY.into())], cursor: 1 }),
        h if h.contains(APPROVE) => approval(&panel),
        h if h.contains(ASK_ONE) => question(&panel),
        _ => None,
    };
    read.or_else(|| Some(Menu { text: shown(&panel.body), options: vec![], cursor: 0 }))
}
