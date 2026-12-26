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

pub(super) fn is_free_input_row(line: &str) -> bool {
    question_row(line).is_some_and(|(_, label, _)| is_free_input_label(label))
}

fn is_free_input_label(label: &str) -> bool {
    let label = label.strip_suffix('.').unwrap_or(label);
    label.ends_with(QUESTION_TYPE) || label.ends_with(QUESTION_TYPE_ELSE)
}

pub(super) fn question_box(lines: &[&str]) -> Option<QuestionBox> {
    // 夥伴視窗有名字時，Claude 會在最底下再畫一條嵌著名字的分隔線（「─── 名字 ─」）：先略過，頁尾才是倒數那一行
    let mut n = lines.len();
    while n > 0 && (lines[n - 1].trim().is_empty() || is_rule(lines[n - 1])) {
        n -= 1;
    }
    let lines = &lines[..n];
    let footer = lines.last()?.trim();
    if !starts_with_ci(footer, QUESTION_FOOTER) || !contains_ci(footer, "Esc to cancel") {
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
    if !is_free_input_label(last_label) {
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

pub(super) struct MultiQuestion {
    pub(super) screen: ClaudeScreen,
    pub(super) top: usize,
    pub(super) bottom: usize,
    pub(super) free: usize,
    pub(super) free_end: usize,
}

const MULTI_SUBMITS: [&str; 2] = ["Submit", "Next"];

const ASK_HEADERS: [&str; 2] = ["Ask · ", "Ask  "];

fn question_lines(lines: &[&str], end: usize) -> Option<(usize, usize, bool)> {
    let text = |k: usize| !lines[k].trim().is_empty() && !is_rule(lines[k]);
    let last = (0..end).rev().find(|&k| text(k))?;
    let header = (0..last).rev().take_while(|&k| !is_rule(lines[k])).find(|&k| ASK_HEADERS.iter().any(|h| lines[k].trim_start().starts_with(h)));
    let first = header.and_then(|h| (h + 1..=last).find(|&k| text(k))).unwrap_or(last);
    Some((first, last, header.is_some()))
}

pub(super) fn without_bar(line: &str) -> &str {
    line.trim_start().strip_prefix('│').map_or(line, |rest| rest.strip_prefix(' ').unwrap_or(rest))
}

const FOOTER_KEYS: [&str; 8] = [
    "↑/↓ to navigate",
    "←/→ to switch",
    "space to toggle",
    "enter to confirm",
    "enter to select",
    "enter to submit",
    "ctrl+g to edit in",
    "esc to cancel",
];

fn multi_footer(text: &str) -> bool {
    let parts: Vec<&str> = text.split('·').map(str::trim).collect();
    parts.len() >= 2 && parts.last() == Some(&"esc to cancel") && parts.iter().all(|p| FOOTER_KEYS.iter().any(|k| p.starts_with(k)))
}

fn multi_footer_at(lines: &[&str]) -> Option<usize> {
    let last = lines.len().checked_sub(1)?;
    if multi_footer(lines[last]) {
        return Some(last);
    }
    let above = last.checked_sub(1)?;
    multi_footer(&format!("{} {}", lines[above].trim(), lines[last].trim())).then_some(above)
}

pub(super) fn multi_question(lines: &[&str]) -> Option<MultiQuestion> {
    let mut n = lines.len();
    while n > 0 && (lines[n - 1].trim().is_empty() || is_rule(lines[n - 1])) {
        n -= 1;
    }
    let lines = &lines[..n];
    let footer_at = multi_footer_at(lines)?;
    let last = lines[..footer_at].iter().rposition(|l| !l.trim().is_empty())?;
    let tail = lines[last].trim_start();
    let word = tail.strip_prefix(CURSOR).unwrap_or(tail).trim();
    let has_submit = MULTI_SUBMITS.contains(&word);
    let submit_cursor = has_submit && tail.starts_with(CURSOR);
    let submit_at = if has_submit { last } else { last + 1 };
    let num_col = |l: &str| {
        let t = l.trim_start();
        let t = t.strip_prefix(CURSOR).map_or(t, str::trim_start);
        l.chars().count() - t.chars().count()
    };
    let mut rows: Vec<(u32, String, bool)> = Vec::new();
    let mut i = submit_at;
    let mut free_col = None;
    let mut free_at = 0;
    let mut wrapped: Vec<&str> = Vec::new();
    let mut pending: Vec<&str> = Vec::new();
    while i > 0 {
        let line = lines[i - 1];
        if line.trim().is_empty() {
            return None;
        }
        let body = line.trim_start();
        let on_cursor = body.starts_with(CURSOR);
        if let Some((n, label)) = numbered(body.strip_prefix(CURSOR).map_or(body, str::trim_start)) {
            let col = *free_col.get_or_insert_with(|| num_col(line));
            if num_col(line) != col {
                return None;
            }
            if rows.is_empty() {
                free_at = i - 1;
                if wrapped.iter().any(|l| l.len() - l.trim_start().len() <= col) {
                    return None;
                }
            }
            let mut label = label.to_string();
            for d in pending.drain(..).rev() {
                label.push(' ');
                label.push_str(d);
            }
            rows.push((n, label, on_cursor));
            i -= 1;
            continue;
        }
        let Some(col) = free_col else {
            wrapped.push(line);
            i -= 1;
            continue;
        };
        if line.len() - line.trim_start().len() > col {
            if rows.is_empty() {
                return None;
            }
            pending.push(line.trim());
            i -= 1;
            continue;
        }
        break;
    }
    if !pending.is_empty() {
        return None;
    }
    rows.reverse();
    let question_at = i;
    let consecutive = rows.iter().enumerate().all(|(k, r)| r.0 == k as u32 + 1);
    let cursors = rows.iter().filter(|r| r.2).count() + usize::from(submit_cursor);
    let (free_n, free_label, on_free) = rows.last()?.clone();
    if rows.len() < 3 || !consecutive || cursors != 1 || free_n > 8 {
        return None;
    }
    let (q_at, q_last, asked) = question_lines(lines, question_at)?;
    let typed = !wrapped.is_empty() || !is_free_input_label(&free_label);
    if typed && !asked {
        return None;
    }
    let boxes = &rows[..rows.len() - 1];
    let checked = |r: &(u32, String, bool)| r.1.starts_with("[ ]") || r.1.starts_with("[✔]") || r.1.starts_with("[x]") || r.1.starts_with("[X]");
    if boxes.iter().all(checked) != has_submit || (!has_submit && boxes.iter().any(|r| r.1.starts_with('['))) {
        return None;
    }
    let question = lines[q_at..=q_last].iter().map(|l| without_bar(l).trim()).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
    if !has_submit {
        let kind = if typed && on_free { ClaudeScreenKind::QuestionView } else { ClaudeScreenKind::Question };
        let options: Vec<ClaudeOption> = boxes.iter().map(|r| ClaudeOption { n: r.0, label: r.1.clone() }).collect();
        let cursor = rows.iter().position(|r| r.2)?;
        let screen = screen(kind, &question, options, cursor, None, None);
        return Some(MultiQuestion { screen, top: q_at, bottom: submit_at - 1, free: free_at, free_end: submit_at });
    }
    let submit_n = free_n + 1;
    if typed {
        let options: Vec<ClaudeOption> = boxes.iter().map(|r| ClaudeOption { n: r.0, label: r.1.clone() }).collect();
        let screen = screen(ClaudeScreenKind::QuestionView, &question, options, 0, None, None);
        return Some(MultiQuestion { screen, top: q_at, bottom: submit_at, free: free_at, free_end: submit_at });
    }
    let mut options: Vec<ClaudeOption> = rows.iter().map(|r| ClaudeOption { n: r.0, label: r.1.clone() }).collect();
    options.push(ClaudeOption { n: submit_n, label: word.to_string() });
    let cursor = if submit_cursor { options.len() - 1 } else { rows.iter().position(|r| r.2)? };
    let screen = ClaudeScreen { submit: Some(submit_n), ..screen(ClaudeScreenKind::Question, &question, options, cursor, None, None) };
    Some(MultiQuestion { screen, top: q_at, bottom: submit_at, free: free_at, free_end: submit_at })
}
