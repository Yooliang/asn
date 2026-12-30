use super::{AUTH_LATE_HEAD, AWAIT_LATE_HEAD, QUOTA_LATE_HEAD};
use crate::bridge::{core::short_fwd::SHORT_LINE, rooms};
use crate::notice_name::fold_char;
use icu_normalizer::DecomposingNormalizerBorrowed;

pub const BODY_ESCAPE_PREFIX: &str = "（內文）";

const BODY_ESCAPE_HEADS: [&str; 33] = [
    "[ASN 提示", "[RELAY 來信]", "[RELAY 寄信]", "[RELAY 回信]", "寄件人：", "【要回信】", "你與收發室的往來記錄在：", "（語音通話：", "你是 ASN 的聊天對象：", "[群組 ", "順位：",
    rooms::CARD_HINT_HEAD, rooms::FROM_NOTE_HEAD, QUOTA_LATE_HEAD, AUTH_LATE_HEAD, AWAIT_LATE_HEAD,
    "[ASN 轉交未帶入內文]", "（收發室提醒）", "（收發室更正）", "（收發室）", SHORT_LINE,
    "群組：", "信任等級：", "關係：", "序號：", "回信位址：", "收件人：", "寄出時間：", "信件編號：", "要回信：", "你的額度：", "對方額度：", "收發室說明：",
];

const MARKS: [&str; 4] = ["head", "rules", "body", "reply"];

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
        'Ρ' | 'Р' | 'р' | 'ρ' | 'ᴘ' => 'p',
        _ => fold_char(c.to_lowercase().next().unwrap_or(c)),
    }
}

fn is_mark(key: &str) -> bool {
    key.strip_prefix("asn").is_some_and(|rest| MARKS.iter().any(|m| rest.strip_prefix(m).is_some_and(|tail| *m == "reply" || tail.is_empty() || tail == "end")))
}

fn may_grow(key: &str) -> bool {
    MARKS.iter().any(|m| {
        let whole = format!("asn{m}end");
        whole.starts_with(key) || (*m == "reply" && key.starts_with("asnreply"))
    })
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
        if !may_grow(&key) {
            return None;
        }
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

pub fn escape_body(body: &str) -> String {
    let body = without_marks(body);
    let mut out = String::with_capacity(body.len());
    for line in body.split_inclusive(['\n', '\r']) {
        if BODY_ESCAPE_HEADS.iter().any(|h| line.trim_start().starts_with(h)) {
            out += BODY_ESCAPE_PREFIX;
        }
        out += line;
    }
    out
}

#[cfg(test)]
#[path = "marks_tests.rs"]
mod tests;
