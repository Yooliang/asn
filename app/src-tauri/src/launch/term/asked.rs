use super::*;

pub trait Question {
    fn kind(&self) -> &str;
    fn is_on(&self, text: &str, options: &[TermOption]) -> bool;
}

pub struct Asked<'a> {
    kind: &'a str,
    text: &'a str,
    options: &'a [TermOption],
}

const SHOWN_LABEL_UNITS: usize = 120;

fn shown_as(given: &str, seen: &str, max: usize) -> bool {
    let (given, seen) = (given.trim(), seen.trim());
    given == seen || (given.encode_utf16().count() > max / 2 && seen.encode_utf16().count() > max && seen.starts_with(given))
}

impl<'a> Asked<'a> {
    pub fn shown(kind: &'a str, text: &'a str, options: &'a [TermOption]) -> Self {
        Asked { kind, text, options }
    }
}

impl Question for Asked<'_> {
    fn kind(&self) -> &str {
        self.kind
    }

    fn is_on(&self, text: &str, options: &[TermOption]) -> bool {
        let live: Vec<&TermOption> = options.iter().filter(|o| !o.label.trim().is_empty()).collect();
        shown_as(self.text, text, PROMPT_TEXT_CHARS)
            && self.options.len() == live.len()
            && self.options.iter().zip(live).all(|(a, b)| a.n == b.n && shown_as(&a.label, &b.label, SHOWN_LABEL_UNITS))
    }
}

#[cfg(test)]
impl Question for &str {
    fn kind(&self) -> &str {
        self
    }

    fn is_on(&self, _: &str, _: &[TermOption]) -> bool {
        true
    }
}

impl TermStatus {
    pub fn prompt_gone(&self) -> bool {
        self.prompt.is_none() && (self.cursor_x.is_some() || self.reason == PI_STATE_ELSEWHERE)
    }
}
