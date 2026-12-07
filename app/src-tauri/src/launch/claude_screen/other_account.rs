//! 「This session belongs to another account」的兩層選單（#2725）：給遠端打字守門用，畫面分類（狀態、通知）不受影響。
//! 認得（兩層固定畫面逐字對得上）→ 只交 ↑ ↓ 與單獨按下的 Enter；長得像但有一處對不上 → 只交文字；其他畫面不歸這裡管。
//! 字串取自 Claude Code 2.1.337 的對話框。選項沒有編號、折行和多一個選項長得一樣，所以用畫面上方寫的兩個帳號逐字拼出整項來比。
use super::*;

const FIRST_TITLE: &str = "This session belongs to another account";
const FIRST_TITLE_HEAD: &str = "This session belongs to another";
const FIRST_FOOTER: &str = "Enter to confirm · Esc to exit";
const SECOND_FOOTER: &str = "Enter to confirm · Esc to cancel";
const CONTINUE_TITLE: &str = "Continue this session as";
const COPY_TITLE: &str = "Copy this session to";
const SECOND_BODY: &str = "Continuing this conversation in a new account shares its history, including the files that Claude read, with that account.";
const LOOPS_SENTENCE: &str = "From then on, this conversation's loops and scheduled tasks can run, and remote control, if it's on, can upload the history, even if you type nothing.";
const ADMINS_SENTENCE: &str = "Its organization's admins may be able to read it.";
const REMEMBER_HEAD: &str = "You won't be asked again about sessions started as";
const REMEMBER_MID: &str = "while you're logged in as";
/// 一個選項最多折成幾行（第一行之外）
const MAX_WRAP: usize = 2;
/// 標題往上最多找幾行（含帳號、說明段落與折行）
const TITLE_LOOKBACK: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OtherAccountScreen {
    /// 兩層固定畫面之一
    Exact,
    /// 標題與操作提示像，但有一處對不上
    Lookalike,
}

/// 看畫面最底下。最後一行（略過視窗名那條分隔線）必須是固定的操作提示，所以底下還有輸入框（對話內容引用同樣的字）不算
pub fn other_account_screen(text: &str) -> Option<OtherAccountScreen> {
    let mut lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    while lines.last().is_some_and(|l| is_rule(l)) {
        lines.pop();
    }
    let (footer, above) = lines.split_last()?;
    let near = &above[above.len().saturating_sub(TITLE_LOOKBACK)..];
    let (exact, looks) = match *footer {
        FIRST_FOOTER => (first_menu(above), near.iter().any(|l| l.starts_with(FIRST_TITLE_HEAD))),
        SECOND_FOOTER => (second_menu(above), near.iter().any(|l| l.starts_with(CONTINUE_TITLE) || l.starts_with(COPY_TITLE))),
        _ => return None,
    };
    if exact {
        Some(OtherAccountScreen::Exact)
    } else {
        looks.then_some(OtherAccountScreen::Lookalike)
    }
}

/// 一列拆成（有沒有游標, 文字）
fn row(line: &str) -> (bool, &str) {
    match line.strip_prefix(CURSOR) {
        Some(rest) => (true, rest.trim_start()),
        None => (false, line),
    }
}

/// 拿掉所有空白：折行（含把長字切開）不影響比對
fn squash(s: &str) -> String {
    s.split_whitespace().collect()
}

fn squash_all(lines: &[&str]) -> String {
    lines.iter().flat_map(|l| l.split_whitespace()).collect()
}

/// 由下往上取一個選項：開頭是 `head` 的那一列，加上它下面的折行。回（上面剩下的列, 有沒有游標, 拿掉空白的整項文字）
fn take_option<'a, 'b>(lines: &'a [&'b str], head: &str) -> Option<(&'a [&'b str], bool, String)> {
    for wrapped in 0..=MAX_WRAP {
        let at = lines.len().checked_sub(wrapped + 1)?;
        let (cursor, body) = row(lines[at]);
        if body.starts_with(head) {
            let tail = &lines[at + 1..];
            if tail.iter().any(|l| l.starts_with(CURSOR)) {
                return None;
            }
            return Some((&lines[..at], cursor, squash(body) + &squash_all(tail)));
        }
    }
    None
}

/// 四個選項依序、恰好一個游標；上面是標題、Started as、Logged in as，兩個帳號要和選項裡寫的一字不差
fn first_menu(lines: &[&str]) -> bool {
    let Some((rest, c4, remember)) = take_option(lines, "Continue, and don't ask again") else { return false };
    let Some((rest, c3, copy)) = take_option(rest, "Copy to") else { return false };
    let [head @ .., exit, change] = rest else { return false };
    let ((c1, exit), (c2, change)) = (row(exit), row(change));
    if exit != "Exit Claude Code" || change != "Change login" || [c1, c2, c3, c4].iter().filter(|c| **c).count() != 1 {
        return false;
    }
    let near = &head[head.len().saturating_sub(TITLE_LOOKBACK)..];
    let Some(title) = near.iter().rposition(|l| *l == FIRST_TITLE) else { return false };
    let accounts = squash_all(&near[title + 1..]);
    let Some((started, current)) = accounts.strip_prefix(&squash("Started as")).and_then(|r| r.split_once(&squash("Logged in as"))) else { return false };
    !started.is_empty()
        && !current.is_empty()
        && copy == format!("{}{current}{}", squash("Copy to"), squash("and continue"))
        && remember == format!("{}{started}→{current}", squash("Continue, and don't ask again for"))
}

/// 兩個選項 Continue／Go Back、恰好一個游標；上面是兩種標題之一，說明段落只能是固定的那幾句
fn second_menu(lines: &[&str]) -> bool {
    let [head @ .., go, back] = lines else { return false };
    let ((c1, go), (c2, back)) = (row(go), row(back));
    if go != "Continue" || back != "Go Back" || c1 == c2 {
        return false;
    }
    let near = &head[head.len().saturating_sub(TITLE_LOOKBACK)..];
    let Some(title) = near.iter().rposition(|l| l.starts_with(CONTINUE_TITLE) || l.starts_with(COPY_TITLE)) else { return false };
    let block = squash_all(&near[title..]);
    let Some((heading, rest)) = block.split_once(&format!("?{}", squash(SECOND_BODY))) else { return false };
    let (account, remember) = match (heading.strip_prefix(&squash(CONTINUE_TITLE)), heading.strip_prefix(&squash(COPY_TITLE))) {
        (Some(a), _) => (a, true),
        (_, Some(a)) => (a, false),
        _ => return false,
    };
    // 「複製」那一種可能多一句排程的說明；兩種都可能多一句管理員看得到
    let skip = |s: &str, sentence: &str| s.strip_prefix(&squash(sentence)).map(str::to_string).unwrap_or_else(|| s.to_string());
    let rest = if remember { rest.to_string() } else { skip(rest, LOOPS_SENTENCE) };
    let rest = skip(&rest, ADMINS_SENTENCE);
    if account.is_empty() {
        false
    } else if remember {
        rest.starts_with(&squash(REMEMBER_HEAD)) && rest.ends_with(&format!("{}{account}.", squash(REMEMBER_MID)))
    } else {
        rest.is_empty()
    }
}
