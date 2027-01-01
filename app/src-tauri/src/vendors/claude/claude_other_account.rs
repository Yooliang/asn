//! 「This session belongs to another account」的兩層選單（#2725）：自動選繼續、對話裡的選項框（#2439）用。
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

/// 逐字認得的畫面各寫了什麼（#2725 ② 自動選用）。帳號是拿掉空白的字，只在記憶體裡比對兩層一不一致，不外傳、不寫進紀錄
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OtherAccountMenu {
    /// 第一層四個選項；`cursor` 由上到下 0～3
    First { cursor: usize, started: String, current: String },
    /// 第二層「繼續」（帶「之後不再問」那一句）；`cursor` 0＝Continue、1＝Go Back
    Continue { cursor: usize, started: String, current: String },
    /// 第二層「複製」
    Copy,
}

const TRAILING_MAX: usize = 3;

fn footer_of(line: &str) -> Option<&'static str> {
    [FIRST_FOOTER, SECOND_FOOTER].into_iter().find(|f| line.eq_ignore_ascii_case(f))
}

fn bottom(text: &str) -> Option<(&'static str, Vec<&str>)> {
    let mut lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    while lines.last().is_some_and(|l| is_rule(l)) {
        lines.pop();
    }
    let from = lines.len().saturating_sub(TRAILING_MAX + 1);
    let at = (from..lines.len()).rev().find(|&i| footer_of(lines[i]).is_some())?;
    if lines[at + 1..].iter().any(|l| is_rule(l) || l.starts_with(CURSOR) || l.starts_with('>')) {
        return None;
    }
    let footer = footer_of(lines[at])?;
    lines.truncate(at);
    Some((footer, lines))
}

/// 兩層畫面的開頭（框裡一定有的那一句）：給本人看原文時從這裡開始
pub(super) const OTHER_ACCOUNT_HEADS: [&str; 3] = [FIRST_TITLE, CONTINUE_TITLE, COPY_TITLE];

/// 認得的兩層畫面各有哪些選項（由上到下，折行接回一行）與游標在第幾項。帳號照畫面原文，只給本人看
pub(super) fn other_account_choices(text: &str) -> Option<(Vec<String>, usize)> {
    let menu = other_account_menu(text)?;
    let (_, above) = bottom(text)?;
    let rows: Vec<&[&str]> = match menu {
        OtherAccountMenu::First { .. } => {
            let (rest4, ..) = take_option(&above, "Continue, and don't ask again")?;
            let (rest3, ..) = take_option(rest4, "Copy to")?;
            let two = rest3.len().checked_sub(2)?;
            vec![&rest3[two..two + 1], &rest3[two + 1..], &rest4[rest3.len()..], &above[rest4.len()..]]
        }
        OtherAccountMenu::Continue { .. } | OtherAccountMenu::Copy => {
            let two = above.len().checked_sub(2)?;
            vec![&above[two..two + 1], &above[two + 1..]]
        }
    };
    let cursor = rows.iter().position(|r| r.first().is_some_and(|l| row(l).0))?;
    let labels = rows.iter().map(|r| r.iter().map(|l| row(l).1).collect::<Vec<_>>().join(" ")).collect();
    Some((labels, cursor))
}

/// 兩層固定畫面逐字對得上才有值
pub fn other_account_menu(text: &str) -> Option<OtherAccountMenu> {
    let (footer, above) = bottom(text)?;
    match footer {
        FIRST_FOOTER => first_menu(&above),
        SECOND_FOOTER => second_menu(&above),
        _ => None,
    }
}

pub fn other_account_screen(text: &str) -> Option<OtherAccountScreen> {
    let (footer, above) = bottom(text)?;
    let near = &above[above.len().saturating_sub(TITLE_LOOKBACK)..];
    let looks = match footer {
        FIRST_FOOTER => near.iter().any(|l| l.starts_with(FIRST_TITLE_HEAD)),
        SECOND_FOOTER => near.iter().any(|l| l.starts_with(CONTINUE_TITLE) || l.starts_with(COPY_TITLE)),
        _ => return None,
    };
    if other_account_menu(text).is_some() {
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
fn first_menu(lines: &[&str]) -> Option<OtherAccountMenu> {
    let (rest, c4, remember) = take_option(lines, "Continue, and don't ask again")?;
    let (rest, c3, copy) = take_option(rest, "Copy to")?;
    let [head @ .., exit, change] = rest else { return None };
    let ((c1, exit), (c2, change)) = (row(exit), row(change));
    let cursors = [c1, c2, c3, c4];
    if exit != "Exit Claude Code" || change != "Change login" || cursors.iter().filter(|c| **c).count() != 1 {
        return None;
    }
    let near = &head[head.len().saturating_sub(TITLE_LOOKBACK)..];
    let title = near.iter().rposition(|l| *l == FIRST_TITLE)?;
    let accounts = squash_all(&near[title + 1..]);
    let (started, current) = accounts.strip_prefix(&squash("Started as"))?.split_once(&squash("Logged in as"))?;
    let same = !started.is_empty()
        && !current.is_empty()
        && copy == format!("{}{current}{}", squash("Copy to"), squash("and continue"))
        && remember == format!("{}{started}→{current}", squash("Continue, and don't ask again for"));
    let cursor = cursors.iter().position(|c| *c)?;
    same.then(|| OtherAccountMenu::First { cursor, started: started.to_string(), current: current.to_string() })
}

/// 兩個選項 Continue／Go Back、恰好一個游標；上面是兩種標題之一，說明段落只能是固定的那幾句
fn second_menu(lines: &[&str]) -> Option<OtherAccountMenu> {
    let [head @ .., go, back] = lines else { return None };
    let ((c1, go), (c2, back)) = (row(go), row(back));
    if go != "Continue" || back != "Go Back" || c1 == c2 {
        return None;
    }
    let near = &head[head.len().saturating_sub(TITLE_LOOKBACK)..];
    let title = near.iter().rposition(|l| l.starts_with(CONTINUE_TITLE) || l.starts_with(COPY_TITLE))?;
    let block = squash_all(&near[title..]);
    let (heading, rest) = block.split_once(&format!("?{}", squash(SECOND_BODY)))?;
    let (account, remember) = match (heading.strip_prefix(&squash(CONTINUE_TITLE)), heading.strip_prefix(&squash(COPY_TITLE))) {
        (Some(a), _) => (a, true),
        (_, Some(a)) => (a, false),
        _ => return None,
    };
    // 「複製」那一種可能多一句排程的說明；兩種都可能多一句管理員看得到
    let skip = |s: &str, sentence: &str| s.strip_prefix(&squash(sentence)).map(str::to_string).unwrap_or_else(|| s.to_string());
    let rest = if remember { rest.to_string() } else { skip(rest, LOOPS_SENTENCE) };
    let rest = skip(&rest, ADMINS_SENTENCE);
    if account.is_empty() {
        return None;
    }
    if !remember {
        return rest.is_empty().then_some(OtherAccountMenu::Copy);
    }
    let started = rest.strip_prefix(&squash(REMEMBER_HEAD))?.strip_suffix(&format!("{}{account}.", squash(REMEMBER_MID)))?;
    let cursor = if c1 { 0 } else { 1 };
    (!started.is_empty()).then(|| OtherAccountMenu::Continue { cursor, started: started.to_string(), current: account.to_string() })
}

const UNSEEN_TAIL: usize = 15;
const UNSEEN_MARKS: [&str; 4] = [FIRST_TITLE, "Started as", CONTINUE_TITLE, COPY_TITLE];

fn mask_accounts(lines: &[&str]) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    let mut mask = |word: &str| -> String {
        let core = word.trim_matches(|c: char| !(c.is_alphanumeric() || matches!(c, '@' | '.' | '_' | '-' | '+')));
        let idx = match seen.iter().position(|s| s == core) {
            Some(i) => i,
            None => {
                seen.push(core.to_string());
                seen.len() - 1
            }
        };
        word.replacen(core, &char::from(b'A' + (idx % 26) as u8).to_string(), 1)
    };
    lines
        .iter()
        .map(|l| l.split(' ').map(|w| if w.find('@').is_some_and(|i| i > 0) { mask(w) } else { w.to_string() }).collect::<Vec<_>>().join(" "))
        .collect()
}

pub fn other_account_unseen(text: &str) -> Option<Vec<String>> {
    if other_account_menu(text).is_some() {
        return None;
    }
    let lines: Vec<&str> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    let tail = &lines[lines.len().saturating_sub(UNSEEN_TAIL)..];
    let at = tail.iter().rposition(|l| UNSEEN_MARKS.iter().any(|m| l.trim().starts_with(m)))?;
    if tail[at + 1..].iter().any(|l| is_rule(l)) {
        return None;
    }
    Some(mask_accounts(tail))
}
