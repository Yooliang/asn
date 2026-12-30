use super::{frame, BODY_ESCAPE_HEADS, BODY_ESCAPE_PREFIX};
use crate::notice_name::fold_char;
use icu_normalizer::DecomposingNormalizerBorrowed;

const MARKS: [&str; 5] = ["head", "rules", "body", "reply", "ask"];

fn opens(c: char) -> bool {
    "[［【〔⟦〚❲⦗⁅﹝︹︻".contains(c)
}

fn closes(c: char) -> bool {
    "]］】〕⟧〛❳⦘⁆﹞︺︼".contains(c)
}

fn latin(c: char) -> char {
    match c {
        'Α' | 'А' => 'a',
        'Ѕ' => 's',
        'Ν' | 'Ո' => 'n',
        'Η' | 'Н' | 'н' | 'һ' | 'հ' | 'Һ' | 'ʜ' => 'h',
        'Ε' | 'Е' | 'е' | 'ε' | 'ᴇ' => 'e',
        'ԁ' | 'Ԁ' | 'ժ' | 'ᴅ' => 'd',
        'г' | 'ᴦ' | 'ʀ' => 'r',
        'υ' | 'ս' | 'Ս' | 'ᴜ' => 'u',
        'Ι' | 'І' | 'і' | 'Ӏ' | 'ӏ' | 'ı' | 'ʟ' | '|' | '1' => 'l',
        'Β' | 'В' | 'в' | 'β' | 'Ь' | 'ь' | 'ʙ' => 'b',
        'Ο' | 'О' | 'о' | 'ο' | 'օ' | 'Օ' | 'ᴏ' | '0' => 'o',
        'Υ' | 'У' | 'у' | 'Ү' | 'ү' | 'γ' | 'ʏ' => 'y',
        'Κ' | 'К' | 'к' | 'κ' | 'ᴋ' => 'k',
        'Ρ' | 'Р' | 'р' | 'ρ' | 'ᴘ' => 'p',
        _ => fold_char(c.to_lowercase().next().unwrap_or(c)),
    }
}

fn is_mark(key: &str) -> bool {
    key.strip_prefix("asn").is_some_and(|rest| MARKS.iter().any(|m| rest.strip_prefix(m).is_some_and(|tail| *m == "reply" || tail.is_empty() || tail == "end")))
}

fn mark_end(rest: &[(usize, char)]) -> Option<usize> {
    let nfkd = DecomposingNormalizerBorrowed::new_nfkd();
    let mut key = String::new();
    for (at, &(_, c)) in rest.iter().enumerate() {
        if closes(c) {
            return is_mark(&key).then_some(at);
        }
        if opens(c) || c == '\n' {
            return None;
        }
        key.extend(nfkd.normalize_iter(std::iter::once(c)).map(latin).filter(char::is_ascii_lowercase));
    }
    None
}

pub fn without_marks(text: &str) -> String {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at].1;
        match opens(c).then(|| mark_end(&chars[at + 1..])).flatten() {
            Some(len) => {
                out.push('〔');
                out.extend(chars[at + 1..at + 1 + len].iter().map(|(_, c)| c));
                out.push('〕');
                at += len + 2;
            }
            None => {
                out.push(c);
                at += 1;
            }
        }
    }
    out
}

fn looks_like_ours(line: &str) -> bool {
    let line = line.trim_start();
    BODY_ESCAPE_HEADS.iter().any(|h| line.starts_with(h)) || frame::titles().any(|t| line.strip_prefix(t).is_some_and(|rest| rest.starts_with('：')))
}

pub fn escape_body(body: &str) -> String {
    let body = without_marks(body);
    let mut out = String::with_capacity(body.len());
    for line in body.split_inclusive(['\n', '\r']) {
        if looks_like_ours(line) {
            out += BODY_ESCAPE_PREFIX;
        }
        out += line;
    }
    out
}

#[cfg(test)]
#[path = "marks_tests.rs"]
mod tests;
