//! 手機上顯示的選項與文字：固定代號、選項整理、完整選項、轉成手機文字。
use super::*;

/// 權限框傳到手機時給哪些選項（#853）。**只有這裡決定，** 要改就改這裡。
/// 目前只給「只有這一次」和拒絕：其他選項（例如以後都允許）影響的不只這一次，留在電腦上決定。
/// 內容不完整時本人看不到全部，只能拒絕。
/// 選項框的單選題全部給；多選、一次多題看得到但不能按；內容不完整也不給。
/// 權限框的按鈕字在手機上用中文（Claude 原文是英文的 Yes／No）；選項框的選項是夥伴自己寫的，照原文
pub const PHONE_ALLOW_ONCE: &str = "只有這一次";

pub const PHONE_DENY: &str = "拒絕";

/// 外來訊息確認框的兩顆按鈕字。沒有「以後都放行」這類選項
pub const PHONE_HELD_DENY: &str = "不放行";

pub const PHONE_HELD_DELIVER: &str = "放行這一則";

/// 額度用完選單的兩顆按鈕字與手機上顯示的固定文字（#1512）：不送畫面原文（重置時間、付費選項都不送）
pub const PHONE_USAGE_STOP: &str = "停下來，等額度恢復";

pub const PHONE_USAGE_WAIT: &str = "在這裡等，額度恢復後自動繼續";

pub const PHONE_USAGE_TEXT: &str = "額度用完了，Claude 在問接下來要怎麼做。\n付費相關的選項（改用額度點數、加值、升級方案）只能在電腦上選。";

pub fn phone_options(screen: &ClaudeScreen, complete: bool) -> Vec<ClaudeOption> {
    match screen.kind {
        // 游標不在「不放行」上就只能看，不給按鈕：送鍵的算法只認游標在第一項
        ClaudeScreenKind::HeldMessage if screen.cursor == 0 => vec![
            ClaudeOption { n: 1, label: PHONE_HELD_DENY.to_string() },
            ClaudeOption { n: 2, label: PHONE_HELD_DELIVER.to_string() },
        ],
        ClaudeScreenKind::Permission => screen
            .options
            .iter()
            .filter_map(|o| {
                let label = if Some(o.n) == screen.deny {
                    PHONE_DENY
                } else if complete && Some(o.n) == screen.allow_once {
                    PHONE_ALLOW_ONCE
                } else {
                    return None;
                };
                Some(ClaudeOption { n: o.n, label: label.to_string() })
            })
            .collect(),
        ClaudeScreenKind::Question if complete => screen.options.clone(),
        // 認字給按鈕，編號照畫面上的；其他選項（付費類、「不要自動繼續」等）一律不給
        ClaudeScreenKind::UsageMenu => screen
            .options
            .iter()
            .filter_map(|o| usage_phone_label(&o.label).map(|label| ClaudeOption { n: o.n, label: label.to_string() }))
            .collect(),
        _ => Vec::new(),
    }
}

/// 額度選單裡手機可以按的選項 → 按鈕字；其他回 None
pub(super) fn usage_phone_label(label: &str) -> Option<&'static str> {
    if label == USAGE_STOP {
        Some(PHONE_USAGE_STOP)
    } else if label.starts_with(USAGE_WAIT) {
        Some(PHONE_USAGE_WAIT)
    } else {
        None
    }
}

/// 選項的種類（#1445）：手機用來決定要不要按住一秒；舊手機看不到警告時，電腦端用它決定舊的選項只給拒絕。
/// 只有權限框才判斷，而且選項是從底部的選項區依位置解析出來的（`menu_at_bottom`），本文裡像選項的行不算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OptionKind {
    /// 只放行這一次：編號 1、字就是 Claude 固定的「Yes」
    AllowOnce,
    /// 其他以「Yes」開頭的（以後都允許、改成自動模式等）：影響不只這一次
    AllowAlways,
    /// 拒絕：權限框判斷出來的那一項
    Deny,
    /// 認不出的
    Other,
}

pub fn option_kind_code(k: OptionKind) -> &'static str {
    match k {
        OptionKind::AllowOnce => "allow_once",
        OptionKind::AllowAlways => "allow_always",
        OptionKind::Deny => "deny",
        OptionKind::Other => "other",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FullOption {
    /// 畫面上的數字鍵（和 `phone_options` 同一套編號）
    pub n: u32,
    pub label: String,
    pub kind: OptionKind,
}

/// 選項的字上限（和後台相同）
pub(super) const FULL_LABEL_MAX: usize = 200;

/// 權限框的完整原始選項（#1445：擁有者要求照原本的選項顯示）。只有權限框有，其他框回空的（手機照舊用 `phone_options`）。
/// 種類只靠「這是認得的權限框」加上 Claude 固定的字與位置判斷；夥伴寫的字不會變成放行類：
/// - 編號 1 而且字恰好是「Yes」（而且權限框判斷的「允許這一次」就是它）才算 AllowOnce；
/// - 權限框判斷的拒絕那一項算 Deny；
/// - 其他以「Yes」開頭的一律算 AllowAlways（寧可多要求按住）。
pub fn phone_options_full(screen: &ClaudeScreen) -> Vec<FullOption> {
    if screen.kind != ClaudeScreenKind::Permission {
        return Vec::new();
    }
    screen
        .options
        .iter()
        .map(|o| {
            let kind = if o.n == 1 && o.label == "Yes" && screen.allow_once == Some(1) {
                OptionKind::AllowOnce
            } else if Some(o.n) == screen.deny {
                OptionKind::Deny
            } else if o.label.starts_with("Yes") {
                OptionKind::AllowAlways
            } else {
                OptionKind::Other
            };
            // cap_chars 截斷時會補一個「…」，所以少留一個字
            FullOption { n: o.n, label: cap_chars(&strip_unsafe(&o.label), FULL_LABEL_MAX - 1), kind }
        })
        .collect()
}

/// 這個狀態代號的內容要不要傳到手機（`status_code` 的值）
pub fn goes_to_phone(code: &str) -> bool {
    code == status_code(ClaudeScreenKind::Permission)
        || code == status_code(ClaudeScreenKind::Question)
        || code == status_code(ClaudeScreenKind::QuestionView)
        || code == status_code(ClaudeScreenKind::HeldMessage)
        || code == status_code(ClaudeScreenKind::UsageMenu)
}

/// 選項列開頭的游標符號換成空格：游標在哪一列不算內容。**雜湊就是從這份文字算的**，建請求和送字前重查
/// 都走 `phone_text`，所以只有這一處決定游標算不算（#921）。列的寬度不變，內容其餘部分一個字不動
pub(super) fn hide_cursor(line: &str) -> String {
    match line.strip_prefix(CURSOR) {
        Some(rest) => format!(" {rest}"),
        None => line.to_string(),
    }
}

/// 傳到手機的文字：權限框或選項框本身，不含上方的對話
pub fn phone_text(screen: &str) -> Option<PromptText> {
    match classify(screen)?.kind {
        ClaudeScreenKind::Permission => permission_text(screen),
        // 外來訊息只顯示整理過的摘要（寄件名、前幾行），不放畫面原文
        ClaudeScreenKind::HeldMessage => Some(PromptText { text: held_phone_text(&held_view(screen)), complete: true, only_too_long: false, bind: held_bind(screen) }),
        // 額度選單：手機只看固定文字；選單本身（游標不算）綁進雜湊，選項或重置時間變了就答不出去
        ClaudeScreenKind::UsageMenu => Some(PromptText { text: PHONE_USAGE_TEXT.to_string(), complete: true, only_too_long: false, bind: usage_menu_bind(screen)? }),
        ClaudeScreenKind::Question | ClaudeScreenKind::QuestionView => {
            let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
            let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
            let q = question_box(&lines[..end])?;
            // 自由輸入那一行（「N. Type something.」）手機沒有按鈕，內容也不放（#914）
            let kept: Vec<String> = lines[q.top + 1..q.bottom].iter().filter(|l| !is_free_input_row(l)).map(|l| hide_cursor(&clean_prompt_line(l))).collect();
            let complete = kept.len() <= PROMPT_TEXT_MAX_LINES;
            Some(PromptText { text: kept.join("\n").trim().to_string(), complete, only_too_long: false, bind: String::new() })
        }
        _ => None,
    }
}
