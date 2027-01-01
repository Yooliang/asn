use super::claude_screen::{strip_unsafe, OptionKind};

const CURSORS: [char; 6] = ['›', '❯', '>', '→', '▶', '▸'];
const SIDES: [char; 3] = ['│', '┃', '║'];
const RULES: [char; 4] = ['─', '━', '═', '╌'];
const CORNERS: [char; 4] = ['╭', '╰', '┌', '└'];
const MIN_RULE: usize = 10;
const MAX_TAIL: usize = 4;
const MAX_LINES: usize = 40;
const MAX_ROWS: usize = 9;
const MAX_SPAN: usize = 4;
const BOTTOM: usize = 24;
const KEY_HINTS: [&str; 5] = ["enter", "select", "confirm", "cancel", "navigate"];
const INPUT_HINTS: [&str; 5] = ["shortcuts", "interrupt", "newline", "to send", ":send"];
const NO_WORDS: [&str; 8] = ["no", "reject", "deny", "never", "cancel", "decline", "don't", "do"];
const YES_WORDS: [&str; 7] = ["yes", "allow", "approve", "accept", "trust", "proceed", "continue"];
const LASTING: [&str; 7] = ["again", "always", "session", "anything", "remember", "every", "trust"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MenuRow {
    pub n: u32,
    pub label: String,
    pub kind: OptionKind,
    pub typed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Menu {
    pub text: String,
    pub complete: bool,
    pub rows: Vec<MenuRow>,
    pub cursor: Option<usize>,
    pub numbered: bool,
    pub own_words: Option<String>,
}

impl Menu {
    pub(crate) fn asks_leave(&self) -> bool {
        self.rows.iter().any(|r| matches!(r.kind, OptionKind::AllowOnce | OptionKind::AllowAlways))
    }

    pub(crate) fn typed_rows(&self) -> Vec<(u32, String)> {
        if self.rows.iter().all(|r| r.typed) {
            return Vec::new();
        }
        let next = self.rows.iter().map(|r| r.n).max().unwrap_or(0) + 1;
        let listed = self.rows.iter().filter(|r| r.typed).map(|r| (r.n, r.label.clone()));
        listed.chain(self.own_words.iter().map(|label| (next, label.clone()))).collect()
    }

    pub(crate) fn tells_after(&self) -> Vec<u32> {
        self.rows.iter().filter(|r| r.kind == OptionKind::Deny && r.label.to_lowercase().contains(" tell ")).map(|r| r.n).collect()
    }
}

struct Line {
    body: String,
    boxed: bool,
}

struct Row {
    n: Option<u32>,
    chosen: bool,
    marked: bool,
    ticks: bool,
    label_at: usize,
    label: String,
}

struct Block {
    top: usize,
    end: usize,
    rows: Vec<Row>,
}

fn line_of(raw: &str) -> Line {
    let raw = raw.trim_end();
    match raw.trim_start().strip_prefix(SIDES) {
        Some(rest) => Line { body: rest.trim_end().trim_end_matches(SIDES).trim_end().to_string(), boxed: true },
        None => Line { body: raw.to_string(), boxed: false },
    }
}

fn indent(body: &str) -> usize {
    body.chars().take_while(|c| *c == ' ').count()
}

fn blank(body: &str) -> bool {
    body.trim().is_empty()
}

fn is_rule(body: &str) -> bool {
    let t = body.trim();
    t.starts_with(CORNERS) || t.starts_with(RULES) && t.chars().filter(|c| RULES.contains(c)).count() >= MIN_RULE
}

fn cursor_of(body: &str) -> Option<&str> {
    let rest = body.trim_start().strip_prefix(CURSORS)?;
    (rest.is_empty() || rest.starts_with(' ')).then_some(rest)
}

fn mark_of(text: &str) -> Option<(bool, bool, &str)> {
    let t = text.trim_start();
    [("(●)", true, false), ("(•)", true, false), ("(*)", true, false), ("(○)", false, false), ("( )", false, false), ("[ ]", false, true), ("[x]", true, true), ("[✓]", true, true), ("[✔]", true, true)]
        .into_iter()
        .find_map(|(mark, on, ticks)| Some((on, ticks, t.strip_prefix(mark)?)))
}

fn numbered(body: &str) -> Option<Row> {
    let (rest, chosen) = cursor_of(body).map_or((body, false), |rest| (rest, true));
    let rest = rest.trim_start();
    let n = rest.chars().next()?.to_digit(10).filter(|n| *n > 0)?;
    let after = &rest[1..];
    let mark = match after.strip_prefix(['.', ')']) {
        Some(label) => mark_of(label).ok_or(label),
        None => Ok(after.strip_prefix(' ').and_then(mark_of)?),
    };
    let marked = mark.is_ok();
    let (on, ticks, label) = mark.unwrap_or_else(|label| (false, false, label));
    if !label.starts_with(' ') || blank(label) {
        return None;
    }
    let label_at = body.chars().count() - label.trim_start().chars().count();
    Some(Row { n: Some(n), chosen: chosen || on, marked, ticks, label_at, label: label.trim().to_string() })
}

fn plain(body: &str, label_at: usize) -> Option<Row> {
    let row = |chosen, label: &str| Row { n: None, chosen, marked: false, ticks: false, label_at, label: label.trim().to_string() };
    match cursor_of(body) {
        Some(rest) if !blank(rest) => Some(row(true, rest)),
        Some(_) => None,
        None => (indent(body) == label_at && !blank(body)).then(|| row(false, body)),
    }
}

fn wrapped_into(rows: &mut [Row], body: &str) {
    if let Some(last) = rows.last_mut() {
        last.label = format!("{} {}", last.label, body.trim());
    }
}

fn numbered_block(lines: &[Line]) -> Option<Block> {
    let last = lines.iter().rposition(|l| numbered(&l.body).is_some())?;
    let label_at = numbered(&lines[last].body)?.label_at;
    let part = |l: &Line| l.boxed == lines[last].boxed && (numbered(&l.body).is_some_and(|r| r.label_at == label_at) || !blank(&l.body) && indent(&l.body) >= label_at && cursor_of(&l.body).is_none());
    let end = last + 1 + lines[last + 1..].iter().take_while(|l| part(l)).count();
    let mut top = last;
    while top > 0 && part(&lines[top - 1]) {
        top -= 1;
    }
    let first = (top..=last).rev().filter_map(|at| Some((at, numbered(&lines[at].body)?))).scan(None, |next: &mut Option<u32>, (at, row)| {
        let follows = next.is_none_or(|n| row.n == Some(n - 1));
        *next = row.n;
        follows.then_some(at)
    });
    let top = first.last()?;
    let mut rows: Vec<Row> = Vec::new();
    for l in &lines[top..end] {
        match numbered(&l.body) {
            Some(row) => rows.push(row),
            None => wrapped_into(&mut rows, &l.body),
        }
    }
    let opens = rows.first()?.n == Some(1) || lines[..top].last().is_some_and(|l| blank(&l.body));
    (top > 0 && opens).then_some(Block { top, end, rows })
}

fn plain_block(lines: &[Line]) -> Option<Block> {
    let at = lines.iter().rposition(|l| cursor_of(&l.body).is_some_and(|rest| !blank(rest))).filter(|at| numbered(&lines[*at].body).is_none())?;
    let label_at = lines[at].body.chars().count() - cursor_of(&lines[at].body)?.trim_start().chars().count();
    let same = |l: &&Line| l.boxed == lines[at].boxed && !blank(&l.body) && !is_rule(&l.body);
    let end = at + lines[at..].iter().take_while(same).count();
    let start = at - lines[..at].iter().rev().take_while(same).count();
    let top = start + lines[start..end].iter().position(|l| plain(&l.body, label_at).is_some())?;
    let mut rows: Vec<Row> = Vec::new();
    for l in &lines[top..end] {
        match plain(&l.body, label_at) {
            Some(row) => rows.push(row),
            None => wrapped_into(&mut rows, &l.body),
        }
    }
    (top > 0).then_some(Block { top, end, rows })
}

fn waits_for_a_key(lines: &[Line], block: &Block) -> bool {
    let rest = &lines[block.end..];
    if rest.iter().find(|l| !blank(&l.body)).is_none_or(|l| is_rule(&l.body) && !l.boxed) || rest.iter().any(|l| cursor_of(&l.body).is_some()) {
        return false;
    }
    let tail: Vec<String> = rest.iter().filter(|l| !blank(&l.body) && !is_rule(&l.body)).map(|l| l.body.to_lowercase()).filter(|l| !["(○)", "(●)", "[ ]"].iter().any(|m| l.contains(m))).collect();
    let says = |words: &[&str]| tail.iter().any(|l| words.iter().any(|w| l.contains(w)));
    tail.len() <= MAX_TAIL && says(&KEY_HINTS) && !says(&INPUT_HINTS)
}

fn top_of(lines: &[Line], first: usize) -> usize {
    let boxed = lines[first].boxed;
    let mut top = first;
    while top > 0 && first - top < MAX_LINES {
        let above = &lines[top - 1];
        let asked = lines[top..first].iter().any(|l| !blank(&l.body));
        let gap = !boxed && asked && blank(&above.body) && top >= 2 && blank(&lines[top - 2].body);
        if above.boxed != boxed || is_rule(&above.body) || gap || !boxed && cursor_of(&above.body).is_some() {
            break;
        }
        top -= 1;
    }
    top
}

fn asks_typing(label: &str) -> bool {
    label.to_lowercase().starts_with("type ")
}

fn lettered(line: &Line) -> Option<String> {
    let rest = line.body.trim_start();
    let rest = cursor_of(rest).unwrap_or(rest).trim_start();
    let (_, _, label) = mark_of(rest.strip_prefix(|c: char| c.is_ascii_lowercase())?.strip_prefix(' ')?)?;
    asks_typing(label.trim()).then(|| label.trim().to_string())
}

fn steady(body: &str) -> String {
    let line = match cursor_of(body) {
        Some(rest) => format!("{}  {}", " ".repeat(indent(body)), rest.trim_start()),
        None => body.to_string(),
    };
    strip_unsafe(&line.replace("(●)", "(○)").replace("(•)", "( )"))
}

fn kind_of(label: &str) -> OptionKind {
    let low = label.to_lowercase();
    let first = low.split(|c: char| !c.is_alphanumeric() && c != '\'').next().unwrap_or("");
    if NO_WORDS.contains(&first) && (first != "do" || low.starts_with("do not")) {
        OptionKind::Deny
    } else if !YES_WORDS.contains(&first) {
        OptionKind::Other
    } else if LASTING.iter().any(|w| low.contains(w)) {
        OptionKind::AllowAlways
    } else {
        OptionKind::AllowOnce
    }
}

pub(crate) fn steady_text(screen: &str) -> String {
    let lines: Vec<String> = screen.trim_end().lines().map(|l| steady(&line_of(l).body)).collect();
    lines.join("\n")
}

fn says_type_here(lines: &[Line]) -> bool {
    lines.iter().any(|l| INPUT_HINTS.iter().any(|w| l.body.to_lowercase().contains(w)))
}

pub(crate) fn maybe_asking(screen: &str) -> bool {
    let lines: Vec<Line> = screen.trim_end().lines().map(line_of).collect();
    let bottom = lines.len().saturating_sub(BOTTOM);
    let Some(at) = lines.iter().rposition(|l| cursor_of(&l.body).is_some_and(|rest| !blank(rest))).filter(|at| *at >= bottom) else { return false };
    if lines[at + 1..].iter().any(|l| cursor_of(&l.body).is_some()) {
        return false;
    }
    let label_at = lines[at].body.chars().count() - cursor_of(&lines[at].body).unwrap_or("").trim_start().chars().count();
    let beside = |i: usize| lines.get(i).is_some_and(|l| !blank(&l.body) && !is_rule(&l.body) && indent(&l.body) > 0 && indent(&l.body) <= label_at);
    (beside(at + 1) || at > 0 && beside(at - 1)) && !says_type_here(&lines[at..])
}

pub(crate) fn pointed(screen: &str, spans: &[(usize, usize)]) -> Option<Menu> {
    let lines: Vec<Line> = screen.trim_end().lines().map(line_of).collect();
    let (first, last) = (spans.first()?.0, spans.last()?.1);
    let sound = |(from, to): &(usize, usize)| *from >= 2 && from <= to && to - from < MAX_SPAN && *to <= lines.len() && lines[from - 1..*to].iter().all(|l| !blank(&l.body) && !is_rule(&l.body) && l.boxed == lines[first - 1].boxed);
    let follows = |w: &[(usize, usize)]| w[1].0 > w[0].1 && lines[w[0].1..w[1].0 - 1].iter().all(|l| blank(&l.body));
    if !(2..=MAX_ROWS).contains(&spans.len()) || last + BOTTOM < lines.len() || !spans.iter().all(sound) || !spans.windows(2).all(follows) {
        return None;
    }
    let cursors: Vec<usize> = (first - 1..lines.len()).filter(|i| cursor_of(&lines[*i].body).is_some()).collect();
    if cursors.len() != 1 || !spans.iter().any(|(from, _)| from - 1 == cursors[0]) || says_type_here(&lines[last..]) {
        return None;
    }
    let rows = spans.iter().map(|(from, to)| {
        let head = &lines[from - 1].body;
        let label = cursor_of(head).unwrap_or(head).trim();
        let mark = mark_of(numbered(head).map_or(label, |r| if r.marked { "( )" } else { label }));
        let rest = lines[*from..*to].iter().map(|l| l.body.trim());
        Row { n: None, chosen: from - 1 == cursors[0], marked: false, ticks: mark.is_some(), label_at: 0, label: std::iter::once(label).chain(rest).collect::<Vec<_>>().join(" ") }
    });
    let rows: Vec<Row> = rows.collect();
    if rows.iter().any(|r| r.ticks || r.label.is_empty()) {
        return None;
    }
    whole_menu(&lines, Block { top: first - 1, end: last, rows })
}

pub(crate) fn menu(screen: &str) -> Option<Menu> {
    let lines: Vec<Line> = screen.lines().map(line_of).collect();
    let block = [numbered_block(&lines), plain_block(&lines)].into_iter().flatten().filter(|b| (2..=MAX_ROWS).contains(&b.rows.len())).find(|b| waits_for_a_key(&lines, b))?;
    whole_menu(&lines, block)
}

fn whole_menu(lines: &[Line], block: Block) -> Option<Menu> {
    let marked = block.rows.iter().any(|r| r.marked);
    let chosen: Vec<usize> = block.rows.iter().enumerate().filter(|(_, r)| r.chosen).map(|(i, _)| i).collect();
    let ticks = block.rows.iter().any(|r| r.ticks);
    if !ticks && (chosen.len() > 1 || chosen.is_empty() && !marked) {
        return None;
    }
    let top = top_of(lines, block.top);
    let whole = top > 0 && lines[top..block.top].iter().any(|l| !blank(&l.body));
    let end = block.end + lines[block.end..].iter().take_while(|l| mark_of(&l.body).is_some()).count();
    let shown: Vec<String> = lines[top..end].iter().map(|l| steady(&l.body)).skip_while(|l| blank(l)).collect();
    let complete = whole && shown.len() <= MAX_LINES && !shown.iter().any(|l| l.trim_end().ends_with('…') || l.contains("[… "));
    let numbered = block.rows.iter().all(|r| r.n.is_some());
    let row = |(at, r): (usize, &Row)| MenuRow { n: r.n.unwrap_or(at as u32 + 1), label: r.label.clone(), kind: kind_of(&r.label), typed: ticks || asks_typing(&r.label) };
    let rows = block.rows.iter().enumerate().map(row).collect();
    let own_words = lines.get(block.end).filter(|l| l.boxed == lines[block.top].boxed).and_then(lettered);
    Some(Menu { text: shown.join("\n"), complete, rows, cursor: chosen.first().copied().filter(|_| !ticks), numbered, own_words })
}

#[cfg(test)]
#[path = "menu_screen_tests.rs"]
mod tests;
