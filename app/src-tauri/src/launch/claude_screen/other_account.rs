//! 「This session belongs to another account」的兩層選單（#2725）：只回「是不是」，給遠端打字守門放行。
//! 畫面分類（狀態、通知）不受影響。每一個條件都對得上才算；認不準就回 false，守門照舊只交文字。
//! 選項沒有編號、折行和多一個選項長得一樣，所以還要核對固定形狀：帳號是最後一個詞，後面多出任何字就不認。
use super::*;

const FIRST_TITLE: &str = "This session belongs to another account";
const FIRST_FOOTER: &str = "Enter to confirm · Esc to exit";
const SECOND_TITLE_HEAD: &str = "Continue this session as";
const SECOND_BODY: &str = "Continuing this conversation in a new account";
const SECOND_FOOTER: &str = "Enter to confirm · Esc to cancel";
/// 一個選項最多折成幾行（第一行之外）
const MAX_WRAP: usize = 2;
/// 標題到第一個選項之間最多幾行（含帳號那兩行、第二層的說明段落與折行）
const TITLE_LOOKBACK_FIRST: usize = 8;
const TITLE_LOOKBACK_SECOND: usize = 14;

/// 畫面最底下是不是這兩層選單之一。最後一個非空行必須是固定的操作提示，所以底下還有輸入框（對話內容引用同樣的字）不會算
pub fn is_other_account_menu(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    match lines.split_last() {
        Some((&FIRST_FOOTER, above)) => first_menu(above),
        Some((&SECOND_FOOTER, above)) => second_menu(above),
        _ => false,
    }
}

/// 一列拆成（有沒有游標, 文字）
fn row(line: &str) -> (bool, &str) {
    match line.strip_prefix(CURSOR) {
        Some(rest) => (true, rest.trim_start()),
        None => (false, line),
    }
}

/// 幾列併成一行、空白收成一個（接回折行）
fn flat(lines: &[&str]) -> String {
    lines.iter().flat_map(|l| l.split_whitespace()).collect::<Vec<_>>().join(" ")
}

/// `marker` 之後只剩一個詞（帳號）：後面多出任何字（多一個選項）就不是
fn one_word_after(text: &str, marker: &str) -> bool {
    text.rsplit_once(marker).is_some_and(|(_, tail)| !tail.trim().is_empty() && !tail.trim().contains(' '))
}

/// 由下往上取一個選項：開頭是 `head` 的那一列，加上它下面的折行。回（上面剩下的列, 有沒有游標, 接回折行的整項文字）
fn take_option<'a, 'b>(lines: &'a [&'b str], head: &str) -> Option<(&'a [&'b str], bool, String)> {
    for wrapped in 0..=MAX_WRAP {
        let at = lines.len().checked_sub(wrapped + 1)?;
        let (cursor, body) = row(lines[at]);
        if body.starts_with(head) {
            let tail = &lines[at + 1..];
            if tail.iter().any(|l| l.starts_with(CURSOR)) {
                return None;
            }
            let mut whole = vec![body];
            whole.extend_from_slice(tail);
            return Some((&lines[..at], cursor, flat(&whole)));
        }
    }
    None
}

/// 四個選項依序、恰好一個游標；上面是標題、Started as、Logged in as
fn first_menu(lines: &[&str]) -> bool {
    let Some((rest, c4, keep)) = take_option(lines, "Continue, and don't ask again") else { return false };
    let Some((rest, c3, copy)) = take_option(rest, "Copy to") else { return false };
    let [head @ .., exit, change] = rest else { return false };
    let ((c1, exit), (c2, change)) = (row(exit), row(change));
    if exit != "Exit Claude Code" || change != "Change login" || !copy.ends_with(" and continue") || !one_word_after(&keep, " → ") {
        return false;
    }
    if [c1, c2, c3, c4].iter().filter(|c| **c).count() != 1 {
        return false;
    }
    let near = &head[head.len().saturating_sub(TITLE_LOOKBACK_FIRST)..];
    let Some(title) = near.iter().rposition(|l| *l == FIRST_TITLE) else { return false };
    let accounts = flat(&near[title + 1..]);
    accounts.starts_with("Started as ") && one_word_after(&accounts, "Logged in as ")
}

/// 兩個選項 Continue／Go Back、恰好一個游標；上面是標題與說明段落
fn second_menu(lines: &[&str]) -> bool {
    let [head @ .., go, back] = lines else { return false };
    let ((c1, go), (c2, back)) = (row(go), row(back));
    if go != "Continue" || back != "Go Back" || c1 == c2 {
        return false;
    }
    let near = &head[head.len().saturating_sub(TITLE_LOOKBACK_SECOND)..];
    let Some(title) = near.iter().rposition(|l| l.starts_with(SECOND_TITLE_HEAD)) else { return false };
    let block = flat(&near[title..]);
    block.contains(SECOND_BODY) && one_word_after(&block, "logged in as ")
}

#[cfg(test)]
#[path = "other_account_tests.rs"]
mod tests;
