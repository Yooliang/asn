use super::claude_screen::{strip_unsafe, OptionKind};

const CURSOR: char = '›';
const LABEL_AT: usize = 5;
const NEEDS_TEXT: &str = "No, and tell Codex what to do differently";
const ONLY_ONCE: [&str; 2] = ["Yes, proceed", "Yes, just this once"];
const BLOCK_HOST: &str = "No, and block this host in the future";
const QUESTIONS: [&str; 5] = [
    "Would you like to run the following",
    "Would you like to make the following edits",
    "Would you like to grant these permissions",
    "Would you like to send input to",
    "Do you want to approve network access to",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodexOption {
    pub n: u32,
    pub label: String,
    pub kind: OptionKind,
    pub needs_text: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodexApproval {
    pub question: String,
    pub text: String,
    pub complete: bool,
    pub options: Vec<CodexOption>,
    pub cursor: u32,
}

struct Row<'a> {
    n: u32,
    label: &'a str,
    chosen: bool,
}

fn row(line: &str) -> Option<Row<'_>> {
    let (rest, chosen) = match line.strip_prefix(CURSOR) {
        Some(rest) => (rest.strip_prefix(' ')?, true),
        None => (line.strip_prefix("  ")?, false),
    };
    let (digits, label) = rest.split_once(". ")?;
    let [digit @ b'1'..=b'9'] = digits.as_bytes() else { return None };
    (!label.trim().is_empty()).then(|| Row { n: u32::from(digit - b'0'), label: label.trim(), chosen })
}

fn is_wrapped(line: &str) -> bool {
    !line.trim().is_empty() && line.chars().take_while(|c| *c == ' ').count() == LABEL_AT
}

fn joined(lines: &[&str]) -> String {
    lines.iter().map(|l| l.trim()).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ")
}

fn is_footer(text: &str) -> bool {
    let Some((_, after)) = text.strip_prefix("Press ").and_then(|t| t.split_once(" to confirm or ")) else { return false };
    after.strip_suffix(" to cancel").or_else(|| after.strip_suffix(" to open thread").and_then(|t| t.split_once(" to cancel or ")).map(|(key, _)| key)).is_some_and(|key| !key.contains(' '))
}

fn kind_of(label: &str) -> OptionKind {
    let said = label.strip_suffix(')').and_then(|l| l.rsplit_once(" (")).map_or(label, |(said, _)| said);
    if ONLY_ONCE.contains(&said) {
        OptionKind::AllowOnce
    } else if said.starts_with("Yes, ") {
        OptionKind::AllowAlways
    } else if said.starts_with("No, ") && said != BLOCK_HOST {
        OptionKind::Deny
    } else {
        OptionKind::Other
    }
}

fn is_cut_mark(line: &str) -> bool {
    line.trim().strip_prefix("[… ").and_then(|l| l.split_once(" lines]")).is_some_and(|(n, _)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn approval(text: &str) -> Option<CodexApproval> {
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let last = lines.iter().rposition(|l| row(l).is_some())?;
    let mut tail = last + 1;
    while lines.get(tail).is_some_and(|l| is_wrapped(l)) {
        tail += 1;
    }
    if !is_footer(&joined(&lines[tail..])) {
        return None;
    }
    let mut options: Vec<CodexOption> = Vec::new();
    let mut cursors: Vec<u32> = Vec::new();
    let mut end = tail;
    let mut top = tail;
    while top > 0 {
        let at = top - 1;
        let Some(r) = row(lines[at]) else {
            if !is_wrapped(lines[at]) {
                break;
            }
            top = at;
            continue;
        };
        let label = [&[r.label], &lines[at + 1..end]].concat();
        let label = joined(&label);
        cursors.extend(r.chosen.then_some(r.n));
        options.insert(0, CodexOption { n: r.n, kind: kind_of(&label), needs_text: label.starts_with(NEEDS_TEXT), label });
        (top, end) = (at, at);
        if r.n == 1 {
            break;
        }
    }
    let numbered = options.len() >= 2 && options.iter().zip(1..).all(|(o, n)| o.n == n);
    let answers = options.first().is_some_and(|o| o.label.starts_with("Yes, ")) && options.last().is_some_and(|o| o.label.starts_with("No, "));
    let [cursor] = cursors[..] else { return None };
    if !numbered || !answers {
        return None;
    }
    let asked = lines[..top].iter().rposition(|l| l.strip_prefix("  ").is_some_and(|l| QUESTIONS.iter().any(|q| l.starts_with(q))))?;
    let block = lines[asked..top].iter().position(|l| l.trim().is_empty()).map_or(top, |n| asked + n);
    let shown = &lines[asked..tail];
    let text = shown.iter().map(|l| strip_unsafe(&l.replacen(CURSOR, " ", usize::from(row(l).is_some())))).collect::<Vec<_>>().join("\n");
    let complete = !shown.iter().any(|l| is_cut_mark(l));
    Some(CodexApproval { question: joined(&lines[asked..block]), text, complete, options, cursor })
}

#[cfg(test)]
#[path = "codex_screen_tests.rs"]
mod tests;
