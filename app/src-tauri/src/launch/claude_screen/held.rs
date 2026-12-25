//! 「訊息被扣住」那一類畫面：標題判斷、可選的處置、整理成給手機看的內容。
use super::*;

pub const HELD_TITLE: &str = "Held message from another session";

const HELD_HINT_LAST: &str = "esc to cancel";

const HELD_HINT_ALWAYS: &str = " to always deliver";

fn is_held_hint(line: &str) -> bool {
    let t = line.trim();
    if t.starts_with(CURSOR) {
        return false;
    }
    let parts: Vec<&str> = t.split('·').map(str::trim).collect();
    parts.len() >= 2
        && parts.last().is_some_and(|p| p.eq_ignore_ascii_case(HELD_HINT_LAST))
        && parts.iter().any(|p| contains_ci(p, HELD_HINT_ALWAYS))
        && parts.iter().all(|p| p.contains(" to "))
}

fn held_lines(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    if lines.last().is_some_and(|l| is_held_hint(l)) {
        lines.pop();
    }
    lines
}

pub fn is_held_message(text: &str) -> bool {
    let lines = held_lines(text);
    let n = lines.len();
    if n < 3 {
        return false;
    }
    let opt = |l: &str| {
        let t = l.trim();
        match t.strip_prefix(CURSOR) {
            Some(r) => (true, r.trim_start().to_string()),
            None => (false, t.to_string()),
        }
    };
    let ((c1, a), (c2, b)) = (opt(lines[n - 2]), opt(lines[n - 1]));
    if !(a.starts_with("Deny") && b.starts_with("Deliver")) || c1 == c2 {
        return false;
    }
    lines[n.saturating_sub(40)..n - 2].iter().any(|l| l.trim() == HELD_TITLE)
}

pub(super) fn held_options(text: &str) -> (Vec<ClaudeOption>, usize) {
    let lines = held_lines(text);
    let n = lines.len();
    let label = |l: &str| {
        let t = l.trim();
        t.strip_prefix(CURSOR).map_or(t, str::trim_start).to_string()
    };
    let cursor = usize::from(!lines[n - 2].trim_start().starts_with(CURSOR));
    (vec![ClaudeOption { n: 1, label: label(lines[n - 2]) }, ClaudeOption { n: 2, label: label(lines[n - 1]) }], cursor)
}

/// 外來訊息確認框裡要給本人看的部分。框裡的字是外來內容：只拿來顯示，不能決定任何動作
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HeldView {
    /// 對方自稱的名字（不一定是真的）
    pub sender: Option<String>,
    /// 訊息前幾行
    pub body: Vec<String>,
    /// 框裡寫的總行數（比顯示的多時，代表還有沒列出來的）
    pub more_lines: Option<u32>,
}

pub(super) const HELD_CLAIMS: &str = "(peer claims name: ";

pub(super) const HELD_BODY_HEAD: &str = "Message body (this is what will be delivered):";

pub(super) const HELD_SENDER_MAX: usize = crate::names::PARTNER_NAME_MAX;

pub(super) const HELD_BODY_LINE_MAX: usize = 100;

pub(super) const HELD_BODY_MAX_LINES: usize = 6;

pub(super) fn cap_chars(s: &str, max: usize) -> String {
    if s.chars().count() > max {
        let mut out: String = s.chars().take(max).collect();
        out.push('…');
        out
    } else {
        s.to_string()
    }
}

/// Claude 自己寫在框裡最後一行的總行數標記：整行剛好是「│ …[N lines, M chars total — full body will be delivered on approve]」。
/// 只認這個固定格式：訊息本文自己寫的「[1 lines] …」之類不算，照樣留在摘要裡
pub(super) const HELD_TOTAL_TAIL: &str = " chars total — full body will be delivered on approve]";

pub(super) fn held_total_lines(line: &str) -> Option<u32> {
    let rest = line.trim_start().strip_prefix('│')?.trim().strip_prefix("…[")?;
    let lines: String = rest.chars().take_while(char::is_ascii_digit).collect();
    let after = rest[lines.len()..].strip_prefix(" lines, ")?;
    let chars: String = after.chars().take_while(char::is_ascii_digit).collect();
    if lines.is_empty() || chars.is_empty() || &after[chars.len()..] != HELD_TOTAL_TAIL {
        return None;
    }
    lines.parse().ok()
}

/// 只從畫面最底下的框（最後一個標題列起）取出寄件名與訊息前幾行
pub fn held_view(text: &str) -> HeldView {
    let lines: Vec<&str> = text.lines().collect();
    let Some(title) = lines.iter().rposition(|l| l.trim() == HELD_TITLE) else { return HeldView::default() };
    let region = &lines[title + 1..];
    let head_at = region.iter().position(|l| l.contains(HELD_BODY_HEAD));
    let (desc, after) = match head_at {
        Some(i) => (&region[..i], &region[i + 1..]),
        None => (region, &region[region.len()..]),
    };
    // 說明那段會被終端機折行，名字可能被折到下一行：先併成一行再找
    let joined = desc.iter().flat_map(|l| l.split_whitespace()).collect::<Vec<_>>().join(" ");
    let sender = joined.split_once(HELD_CLAIMS).and_then(|(_, rest)| rest.split_once(')')).and_then(|(name, _)| {
        let clean = strip_unsafe(name);
        let shown = cap_chars(clean.trim(), HELD_SENDER_MAX);
        (!shown.is_empty()).then_some(shown)
    });
    let bars: Vec<&str> = after.iter().map(|l| l.trim_start()).filter(|l| l.starts_with('│')).collect();
    let more_lines = bars.last().and_then(|l| held_total_lines(l));
    let content = if more_lines.is_some() { &bars[..bars.len() - 1] } else { &bars[..] };
    let body = content
        .iter()
        .take(HELD_BODY_MAX_LINES)
        .map(|l: &&str| {
            let l: &str = l;
            let t = l.strip_prefix('│').unwrap_or(l);
            let t = t.strip_prefix(' ').unwrap_or(t);
            cap_chars(strip_unsafe(t).trim_end(), HELD_BODY_LINE_MAX)
        })
        .collect();
    HeldView { sender, body, more_lines }
}

/// 雜湊用：最底下那個框從標題到底的整段內文，每行空白正規化、游標拿掉、空行略過（游標位置另外檢查）
pub fn held_bind(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let Some(title) = lines.iter().rposition(|l| l.trim() == HELD_TITLE) else { return String::new() };
    lines[title..]
        .iter()
        .map(|l| strip_unsafe(&l.replace(CURSOR, " ")).split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) const HELD_RULE: &str = "────────────────────";

/// 傳給本人看的外來訊息摘要（不含對方的連線位址）
pub(super) fn held_phone_text(v: &HeldView) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push(match &v.sender {
        Some(s) => format!("對方自稱：{s}"),
        None => "寄件視窗沒有寫名字".to_string(),
    });
    lines.push(HELD_RULE.to_string());
    // 本文每行前面加「│ 」：本文自己寫的分隔線、「對方自稱：」之類不會被當成框的結構
    lines.extend(v.body.iter().map(|l| format!("│ {l}")));
    lines.push(HELD_RULE.to_string());
    if let Some(n) = v.more_lines {
        lines.push(format!("還有 {n} 行，放行後會整封送進去"));
    }
    lines.join("\n")
}
