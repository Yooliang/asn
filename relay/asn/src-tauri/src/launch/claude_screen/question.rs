//! Claude 的問答框（多選一的提問畫面）：列、框與自由輸入列的判斷。
use super::*;

/// 選項框（AskUserQuestion）。樣本見 #853（Claude Code 2.1.318）。由下往上：頁尾、`N. Chat about this`、
/// 分隔線、選項、問題、標題列、分隔線。條件全符合才算，對不上就回 None，交給一般的判斷（不給按鈕）。
///
/// **單選和多選只差 `[ ]`：** 多選按數字只是切換勾選，不會送出，所以只有確定是單選才給按鈕。
pub(super) struct QuestionBox {
    pub(super) screen: ClaudeScreen,
    pub(super) top: usize,
    pub(super) bottom: usize,
}

/// 選項列：`❯ 1. 文字` 或兩格縮排的 `  2. 文字`。說明行縮排更深，內文裡的 `1. x` 沒有縮排，都不算。回（編號, 文字, 有游標）
pub(super) fn question_row(line: &str) -> Option<(u32, &str, bool)> {
    let (rest, cursor) = match line.strip_prefix(CURSOR) {
        Some(r) => (r.strip_prefix(' ')?, true),
        None => (line.strip_prefix("  ")?, false),
    };
    let (n, label) = rest.split_once(". ")?;
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((n.parse().ok()?, label.trim(), cursor))
}

/// 選項框裡的自由輸入那一行（單選「N. Type something.」、多選「N. [ ] Type something」）
pub(super) fn is_free_input_row(line: &str) -> bool {
    question_row(line).is_some_and(|(_, label, _)| label.ends_with(QUESTION_TYPE) || label.ends_with(QUESTION_TYPE_DOT))
}

pub(super) fn question_box(lines: &[&str]) -> Option<QuestionBox> {
    // 夥伴視窗有名字時，Claude 會在最底下再畫一條嵌著名字的分隔線（「─── 名字 ─」）：先略過，頁尾才是倒數那一行
    let mut n = lines.len();
    while n > 0 && (lines[n - 1].trim().is_empty() || is_rule(lines[n - 1])) {
        n -= 1;
    }
    let lines = &lines[..n];
    let footer = lines.last()?.trim();
    if !footer.starts_with(QUESTION_FOOTER) || !footer.contains("Esc to cancel") {
        return None;
    }
    let mut i = lines.len() - 1;
    while i > 0 && (i == lines.len() - 1 || lines[i].trim().is_empty()) {
        i -= 1;
    }
    let (chat_n, chat, chat_cursor) = question_row(lines[i])?;
    if chat != QUESTION_CHAT || i == 0 || !is_rule(lines[i - 1]) {
        return None;
    }
    let bottom = i - 1;
    let top = lines[..bottom].iter().rposition(|l| is_rule(l))?;
    let body = &lines[top + 1..bottom];
    let tab_at = body.iter().position(|l| !l.trim().is_empty())?;
    let tab = body[tab_at].trim();
    if !tab.starts_with(['☐', '☒', '←']) {
        return None;
    }
    let mut rows: Vec<(u32, &str, bool)> = Vec::new();
    let mut question: Vec<&str> = Vec::new();
    for line in &body[tab_at + 1..] {
        if let Some(r) = question_row(line) {
            rows.push(r);
        } else if rows.is_empty() {
            if !line.trim().is_empty() {
                question.push(line.trim());
            }
        } else if !line.trim().is_empty() && !line.starts_with("   ") {
            return None; // 選項之間冒出認不得的東西
        }
    }
    let consecutive = rows.iter().enumerate().all(|(i, r)| r.0 == i as u32 + 1);
    let cursors = rows.iter().filter(|r| r.2).count();
    let (last_n, last_label, last_cursor) = *rows.last()?;
    if rows.len() < 2 || !consecutive || cursors + usize::from(chat_cursor) != 1 || chat_n != last_n + 1 {
        return None;
    }
    if !last_label.ends_with(QUESTION_TYPE) && !last_label.ends_with(QUESTION_TYPE_DOT) {
        return None;
    }
    let checkbox = rows.iter().any(|r| r.1.starts_with('['));
    let single = !checkbox
        && last_label == QUESTION_TYPE_DOT
        && !tab.contains("Submit")
        && !tab.starts_with('←')
        && footer.contains("↑/↓ to navigate")
        && !footer.contains("ctrl+g")
        && !last_cursor
        && !chat_cursor
        && last_n <= 9;
    let options: Vec<ClaudeOption> = rows[..rows.len() - 1].iter().map(|r| ClaudeOption { n: r.0, label: r.1.to_string() }).collect();
    let cursor = rows.iter().position(|r| r.2).unwrap_or(0);
    let kind = if single { ClaudeScreenKind::Question } else { ClaudeScreenKind::QuestionView };
    Some(QuestionBox { screen: screen(kind, &question.join(" "), options, cursor, None, None), top, bottom })
}
