use super::PromptText;

const HEAD: &str = "Claude Code will automatically block this request in ";
const TAIL: &str = ", to avoid holding up an unattended session";
const MAX_WRAPPED_ROWS: usize = 6;

fn is_clock(s: &str) -> bool {
    let digits = |d: &str| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit());
    s.split_once(':').is_some_and(|(m, s)| digits(m) && s.len() == 2 && digits(s))
}

fn is_countdown(sentence: &str) -> bool {
    sentence.strip_prefix(HEAD).and_then(|r| r.strip_suffix(TAIL)).is_some_and(is_clock)
}

fn countdown_rows(lines: &[&str]) -> Option<usize> {
    let mut joined = String::new();
    for (i, line) in lines.iter().take(MAX_WRAPPED_ROWS).enumerate() {
        if i > 0 {
            joined.push(' ');
        }
        joined.push_str(line.trim());
        if is_countdown(&joined) {
            return Some(i + 1);
        }
    }
    None
}

pub fn without_countdown(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut kept = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        match countdown_rows(&lines[i..]) {
            Some(rows) => i += rows,
            None => {
                kept.push(lines[i]);
                i += 1;
            }
        }
    }
    kept.join("\n")
}

impl PromptText {
    pub fn steady(&self) -> String {
        without_countdown(&self.text)
    }
}
