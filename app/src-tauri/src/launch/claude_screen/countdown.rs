use super::PromptText;
use std::ops::Range;

const MARK: &str = "⚠ ";
const HEAD: &str = "Claude Code will automatically block this request in ";
const TAIL: &str = ", to avoid holding up an unattended session";
const MAX_WRAPPED_ROWS: usize = 6;

fn is_clock(s: &str) -> bool {
    let digits = |d: &str| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit());
    s.split_once(':').is_some_and(|(m, s)| digits(m) && s.len() == 2 && digits(s))
}

fn is_countdown(sentence: &str) -> bool {
    sentence.strip_prefix(MARK).unwrap_or(sentence).strip_prefix(HEAD).and_then(|r| r.strip_suffix(TAIL)).is_some_and(is_clock)
}

fn is_question(line: &str) -> bool {
    let t = line.trim();
    t.starts_with("Do you want to ") && t.ends_with('?')
}

fn countdown_span(lines: &[&str]) -> Option<Range<usize>> {
    let question = lines.iter().rposition(|l| is_question(l))?;
    let end = lines[..question].iter().rposition(|l| !l.trim().is_empty())? + 1;
    let is_sentence = |from: usize| is_countdown(&lines[from..end].iter().map(|l| l.trim()).collect::<Vec<_>>().join(" "));
    (end.saturating_sub(MAX_WRAPPED_ROWS)..end).rev().find(|&from| is_sentence(from)).map(|from| from..end)
}

pub fn without_countdown(text: &str) -> String {
    let mut lines: Vec<&str> = text.split('\n').collect();
    if let Some(span) = countdown_span(&lines) {
        lines.drain(span);
    }
    lines.join("\n")
}

impl PromptText {
    pub fn steady(&self) -> String {
        if self.countdown_allowed {
            without_countdown(&self.text)
        } else {
            self.text.clone()
        }
    }
}
