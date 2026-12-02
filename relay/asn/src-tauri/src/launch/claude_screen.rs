//! 從 Claude Code 的終端畫面判斷它停在哪種提示（藍圖 todo-next-162 第 1 段）。
//! 這裡只做判斷、不送字；這一段還沒有接到正式流程。
//!
//! 畫面文字會混入模型輸出與外部內容，所以規則的方向是：只看畫面最底下的區塊，每個條件都符合才給按鈕；
//! 有任何一點對不上，就回 `Attention`（需要人工確認、不給按鈕）或 `None`（沒有偵測到提示）。
//! 寧可漏報，不可給錯按鈕。規則字串會隨 Claude Code 版本變動，對不上時一樣落到沒有按鈕。
#![cfg_attr(not(test), allow(dead_code))]

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaudeScreenKind {
    /// 工具權限詢問：選單第一項是 Yes，另有一項以 No 開頭
    Permission,
    /// 信任資料夾
    TrustFolder,
    /// 第一次使用略過權限模式的警告。字串取自執行檔，尚未實測真實畫面；同意與否一律由本人決定，不給按鈕
    BypassWarning,
    /// 未登入或登入失效。只標狀態
    Login,
    /// 額度用完。只標狀態
    UsageLimit,
    /// 額度用完後 Claude 問「What do you want to do?」的選單（#1512）。手機只給「停下來等」「在這裡等、恢復後自動繼續」兩項；
    /// 付費類（改用額度點數、加值、升級方案）一律不給手機
    UsageMenu,
    /// AI 用選項框問的單選題（AskUserQuestion）：按數字鍵就送出
    Question,
    /// 選項框，但手機不能按：多選、一次多題，或正停在自由輸入那一列
    QuestionView,
    /// 看起來停在某個選單，但不是認得的種類：需要人工確認
    Attention,
    /// 外來訊息確認框：只能由本人在電腦或手機的提示框上按，其他代答路徑一律不收
    HeldMessage,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeOption {
    pub n: u32,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaudeScreen {
    pub kind: ClaudeScreenKind,
    pub question: String,
    pub options: Vec<ClaudeOption>,
    /// 目前游標所在的選項（從 0 算）；沒有選單是 0
    pub cursor: usize,
    /// 「允許這一次」對應的選項編號。只有條件全符合才有值
    pub allow_once: Option<u32>,
    /// 「拒絕」對應的選項編號。只有條件全符合才有值
    pub deny: Option<u32>,
}

const CURSOR: char = '❯';
/// 選單最後一項到畫面底部之間，最多容許的頁尾行數
const MAX_FOOTER_LINES: usize = 3;
/// 選項區底下「↑／↓ N more lines」最多認幾行（#2256）
const MAX_MORE_MARKS: usize = 2;
/// 選單最多幾項：再多就不是認得的權限詢問
const MAX_OPTIONS: usize = 9;
/// 分隔線至少要有幾個線的字元
const MIN_RULE_CHARS: usize = 10;
const STATUS_LINE_MARKS: [&str; 6] = ["bypass permissions on", "auto mode on", "manual mode on", "accept edits on", "plan mode on", "? for shortcuts"];
const FOOTER_PREFIXES: [&str; 4] = ["Esc to cancel", "Enter to confirm", "Enter to select", "Enter to continue"];
const QUESTION_FOOTER: &str = "Enter to select";
const QUESTION_CHAT: &str = "Chat about this";
const QUESTION_TYPE: &str = "Type something";
const QUESTION_TYPE_DOT: &str = "Type something.";
const TRUST_NO: &str = "No, exit";
const TRUST_YES: &str = "Yes, I trust this folder";
const BYPASS_YES: &str = "Yes, I accept";
const LOGIN_MENU: &str = "Select login method";
const LOGIN_EXPIRED: &str = "Please run /login";
/// 登入失效那一行（#1512 C 收緊）：Claude Code 把錯誤掛在 ⎿ 底下，原樣是「<固定開頭> · Please run /login」。
/// 開頭只認這幾種（字串取自 claude.exe 內嵌文字）；● 開頭的是模型自己的回覆，一律不算
const LOGIN_ERROR_HEADS: [&str; 3] = ["Login expired", "OAuth token revoked", "API Error"];
const LOGIN_ERROR_TAIL: &str = " · Please run /login";

fn is_login_error(body: &str) -> bool {
    body.ends_with(LOGIN_ERROR_TAIL) && LOGIN_ERROR_HEADS.iter().any(|h| body.starts_with(h))
}
/// 登入逾時（#1792）：「Login reached its time limit · Please run /login」「Failed to authenticate: this login reached its time limit · Sign in again to continue」
/// 「Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in a…」（被截斷）。不認行位置，認開頭：
/// 去掉行首空白與 ⎿（真的登入錯誤掛在 ⎿ 底下）後，一開頭就是這兩句之一才算。句子中間才出現的都不算：
/// ● 開頭的模型回覆、⎿ 底下的工具輸出（grep 結果、文件）、使用者訊息的回顯（收發室轉進來的信內文）。
/// 「Could not refresh your login because another Claude Code process…」是暫時的，不是這兩句開頭，不算登入
const LOGIN_TIME_LIMIT_HEADS: [&str; 2] = ["login reached its time limit", "failed to authenticate: this login reached its time limit"];

fn is_login_time_limit(line: &str) -> bool {
    let t = line.trim_start();
    if t.starts_with('●') {
        return false;
    }
    let lower = t.to_ascii_lowercase();
    let rest = lower.strip_prefix('⎿').unwrap_or(lower.as_str()).trim_start();
    LOGIN_TIME_LIMIT_HEADS.iter().any(|h| rest.starts_with(h))
}
/// 額度用完那一句（#2335）：「You've hit your <名稱> limit」，後面接「 · resets <時間>」之類。名稱最多兩個詞，也可以沒有
const USAGE_LIMIT: &str = "You've hit your ";
const USAGE_NAME_MAX_CHARS: usize = 24;
const USAGE_NAME_MAX_WORDS: usize = 2;
/// claude 2.1.331 執行檔內嵌的額度名稱（空字串＝「You've hit your limit」）。名單外的名稱要後面真的帶「· resets」才算
const USAGE_KNOWN_NAMES: [&str; 9] = ["", "5-hour", "weekly", "session", "Opus", "Sonnet", "Fable", "usage credit", "monthly spend"];
/// 快速模式的冷卻提示（會自己退回一般速度），不是帳號額度用完
const USAGE_IGNORED_NAME: &str = "fast";
/// 額度提示在輸入框上方往回看幾行：提示後面可能接著子代理的結束通知（#2335）
const USAGE_LOOKBACK: usize = 30;
/// 提示之後出現這些開頭的 ● 行不代表對話又往下走了：背景子代理、背景指令的結束通知
const BACKGROUND_STATUS_HEADS: [&str; 2] = ["Agent \"", "Background command \""];
/// 工具被收起來時的摘要行（「Read 1 file」「Ran 1 shell command」）：開頭字後面接數字
const COLLAPSED_TOOL_HEADS: [&str; 5] = ["Read ", "Ran ", "Searched for ", "Listed ", "Called "];
/// 額度用完的選單（#1512，claude 2.1.325）：標題、頁尾和兩個不花錢的選項都是 Claude 固定的字。
/// 選項的順序因帳號而異（付費類可能排第一），所以認字、不認編號
const USAGE_MENU_TITLE: &str = "What do you want to do?";
const USAGE_MENU_FOOTER: &str = "Enter to confirm";
const USAGE_STOP: &str = "Stop and wait for limit to reset";
const USAGE_WAIT: &str = "Wait here, then continue automatically";
/// 畫面底部往回看幾行找登入失效；認不出輸入框時，找額度訊息也只看這麼多
const NOTICE_LOOKBACK: usize = 8;
/// 底部認不出的選單游標往上看幾行（真的選單底下可能還有預覽）
const MENU_CURSOR_LOOKBACK: usize = 16;

/// 這個種類對應的固定代號（寫進狀態檔的只有它，不含畫面文字）。
/// 代號、名單說明、提醒文字全部在 `screen_catalog::SCREEN_CATALOG`，這裡不再自己列一份（#1813）
pub fn status_code(kind: ClaudeScreenKind) -> &'static str {
    super::screen_catalog::code_of(kind)
}

/// 權限詢問顯示給本人看的文字最多幾行：再長就不算完整
const PROMPT_TEXT_MAX_LINES: usize = 40;

/// 權限詢問的完整文字（指令、路徑、選項）。只給本機畫面確認用
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptText {
    pub text: String,
    /// 看得到提示的開頭，而且沒有超過行數上限。不完整就不能按「允許」
    pub complete: bool,
    /// 只有行數超過上限（看得到開頭、也沒被收起來）：電腦版的框可以捲動看完，所以另外標出來；手機仍照 `complete` 判斷
    pub only_too_long: bool,
    /// 不顯示、只綁進雜湊的內容：外來訊息框是整個框的內文（顯示的只是摘要，兩則摘要相同也要分得出來）；其他是空字串
    pub bind: String,
}

/// 畫面文字是外部內容：去掉控制字元與會改變顯示順序、藏字的字元，只留換行
fn clean_prompt_line(line: &str) -> String {
    strip_unsafe(line).trim_end().to_string()
}

/// 去掉控制字元與會改變顯示順序、藏字的字元（不處理空白）：零寬字元、方向控制、行／段分隔、軟連字號、標籤字元等
pub(crate) fn strip_unsafe(s: &str) -> String {
    s.chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(
                    *c,
                    '\u{00AD}' | '\u{061C}' | '\u{180E}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}' | '\u{FFF9}'..='\u{FFFB}' | '\u{E0000}'..='\u{E007F}'
                )
        })
        .collect()
}

/// 只有認得的權限詢問才有文字，其他畫面一律 None
pub fn permission_text(screen: &str) -> Option<PromptText> {
    if classify(screen)?.kind != ClaudeScreenKind::Permission {
        return None;
    }
    let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty() && !is_rule(l))? + 1;
    let cursor = lines[..end].iter().rposition(|l| l.trim_start().starts_with(CURSOR))?;
    // 提示框的開頭是實線（裡面的分隔是虛線）；看不到實線就是提示比畫面長
    let top = lines[..cursor].iter().rposition(|l| is_rule(l) && l.trim().starts_with('─'));
    let start = top.map_or(0, |t| t + 1);
    let kept: Vec<String> = lines[start..end].iter().map(|l| clean_prompt_line(l)).collect();
    // Claude Code 自己把長內容收起來（「… +12 lines」「(ctrl+o to expand)」這類）：畫面上本來就不完整（#1445 asn真 審查必修 2）
    let elided = kept.iter().any(|l| is_elision_line(l));
    let complete = top.is_some() && kept.len() <= PROMPT_TEXT_MAX_LINES && !elided;
    let only_too_long = top.is_some() && !elided && kept.len() > PROMPT_TEXT_MAX_LINES;
    Some(PromptText { text: kept.join("\n"), complete, only_too_long, bind: String::new() })
}

/// Claude Code 收起長內容時留的記號：「… +N lines」「... +N lines」，或「ctrl+o to expand」這類展開提示。
/// 認不準就當收起來（只會讓手機多一層小心，不會少）
fn is_elision_line(line: &str) -> bool {
    let t = line.trim();
    let after = t.strip_prefix('…').or_else(|| t.strip_prefix("...")).map(str::trim_start);
    let plus_lines = after.is_some_and(|a| {
        let a = a.strip_prefix('+').unwrap_or("");
        let digits = a.chars().take_while(char::is_ascii_digit).count();
        digits > 0 && a[digits..].trim_start().starts_with("line")
    });
    let lc = t.to_ascii_lowercase();
    plus_lines || is_more_lines_marker(t) || lc.contains("to expand)") || lc.contains("ctrl+o to expand") || lc.contains("ctrl+r to expand")
}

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
fn usage_phone_label(label: &str) -> Option<&'static str> {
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
const FULL_LABEL_MAX: usize = 200;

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
fn hide_cursor(line: &str) -> String {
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

/// 選項框（AskUserQuestion）。樣本見 #853（Claude Code 2.1.318）。由下往上：頁尾、`N. Chat about this`、
/// 分隔線、選項、問題、標題列、分隔線。條件全符合才算，對不上就回 None，交給一般的判斷（不給按鈕）。
///
/// **單選和多選只差 `[ ]`：** 多選按數字只是切換勾選，不會送出，所以只有確定是單選才給按鈕。
struct QuestionBox {
    screen: ClaudeScreen,
    top: usize,
    bottom: usize,
}

/// 選項列：`❯ 1. 文字` 或兩格縮排的 `  2. 文字`。說明行縮排更深，內文裡的 `1. x` 沒有縮排，都不算。回（編號, 文字, 有游標）
fn question_row(line: &str) -> Option<(u32, &str, bool)> {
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
fn is_free_input_row(line: &str) -> bool {
    question_row(line).is_some_and(|(_, label, _)| label.ends_with(QUESTION_TYPE) || label.ends_with(QUESTION_TYPE_DOT))
}

fn question_box(lines: &[&str]) -> Option<QuestionBox> {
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

/// 判斷畫面。回 None 代表沒有偵測到提示（包含閒置、執行中，以及認不出來的畫面）
/// Claude Code 的「Held message from another session」確認框（#1254）：別的 session 塞進來的訊息被擋住，等本人決定要不要放行。
/// 以畫面最底端的框為準：最後兩個非空行是兩個沒有編號的選項（Deny…、Deliver…），只有一個游標，上面不遠處有標題列。
/// 對話記錄裡的「● Held peer message」在框收掉後還會留著，不能單獨當依據；對話內容剛好引用標題也不算（那時底端是輸入框）。
pub const HELD_TITLE: &str = "Held message from another session";
pub fn is_held_message(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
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

/// 外來訊息確認框底下兩個選項的原文與游標位置（0＝不放行、1＝放行）。只在 `is_held_message` 成立時呼叫
fn held_options(text: &str) -> (Vec<ClaudeOption>, usize) {
    let lines: Vec<&str> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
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

const HELD_CLAIMS: &str = "(peer claims name: ";
const HELD_BODY_HEAD: &str = "Message body (this is what will be delivered):";
const HELD_SENDER_MAX: usize = crate::names::PARTNER_NAME_MAX;
const HELD_BODY_LINE_MAX: usize = 100;
const HELD_BODY_MAX_LINES: usize = 6;

fn cap_chars(s: &str, max: usize) -> String {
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
const HELD_TOTAL_TAIL: &str = " chars total — full body will be delivered on approve]";
fn held_total_lines(line: &str) -> Option<u32> {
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

const HELD_RULE: &str = "────────────────────";

/// 傳給本人看的外來訊息摘要（不含對方的連線位址）
fn held_phone_text(v: &HeldView) -> String {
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

pub fn classify(text: &str) -> Option<ClaudeScreen> {
    // 外來訊息的確認框：絕不當成權限框或提問；只有本人在提示框上按，才會送鍵（送鍵在 launch/term.rs），其他代答路徑都碰不到（#1254 A）
    if is_held_message(text) {
        let (options, cursor) = held_options(text);
        return Some(screen(ClaudeScreenKind::HeldMessage, HELD_TITLE, options, cursor, Some(2), Some(1)));
    }
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
    let lines = &lines[..end];
    if let Some(q) = question_box(lines) {
        return Some(q.screen);
    }
    if input_box_at_bottom(lines) {
        return notice_above_input(lines);
    }
    menu_at_bottom(lines).or_else(|| {
        // 整頁被登入流程蓋住、沒有輸入框：只看最後幾行
        let start = lines.len().saturating_sub(4);
        lines[start..].iter().any(|l| is_login_time_limit(l)).then(|| screen(ClaudeScreenKind::Login, "", Vec::new(), 0, None, None))
    })
}

/// 底部有輸入框或狀態列：這時選單不會擋住輸入，畫面上任何長得像選單的文字都不當提示
fn input_box_at_bottom(lines: &[&str]) -> bool {
    // 有背景子代理時，狀態列下面還有一段代理清單（「● main」「○ 名字 … idle」）：先跳過，再看最後 4 行
    let mut end = lines.len();
    while end > 0 && is_agent_row(lines[end - 1]) {
        end -= 1;
    }
    let start = end.saturating_sub(4);
    (start..end).any(|i| {
        let t = lines[i].trim();
        if STATUS_LINE_MARKS.iter().any(|m| t.contains(m)) {
            return true;
        }
        is_input_row(lines, i)
    })
}

/// 一般輸入列：分隔線下面接 ❯，後面不是編號（編號的是選單）
fn is_input_row(lines: &[&str], i: usize) -> bool {
    let Some(rest) = lines[i].trim().strip_prefix(CURSOR) else { return false };
    let numbered_row = rest.trim_start().starts_with(|c: char| c.is_ascii_digit());
    i > 0 && is_rule(lines[i - 1]) && !numbered_row
}

/// 狀態列下面的背景代理清單一列：「● main」「○ quota-1184 …  9m 30s」（實心是目前這段、空心是背景的）
fn is_agent_row(line: &str) -> bool {
    let t = line.trim_start();
    let mut c = t.chars();
    matches!(c.next(), Some('●' | '○')) && c.next() == Some(' ')
}

/// 分隔線。有名字的視窗會把名字嵌在線上（`─── 名字 ─`），所以只要頭尾是線、線的字元夠多就算
fn is_rule(line: &str) -> bool {
    let is_line = |c: char| matches!(c, '─' | '╌' | '▔' | '▁');
    let t = line.trim();
    t.chars().next().is_some_and(is_line) && t.chars().last().is_some_and(is_line) && t.chars().filter(|c| is_line(*c)).count() >= MIN_RULE_CHARS
}

/// 輸入框還在，上方有 Claude 的錯誤訊息：只標狀態，不給按鈕。兩種都有時，靠下面（較新）的算數
fn notice_above_input(lines: &[&str]) -> Option<ClaudeScreen> {
    let start = lines.len().saturating_sub(NOTICE_LOOKBACK);
    let login = (start..lines.len()).rev().find(|&i| is_login_notice(lines[i]));
    let usage = usage_notice_row(lines);
    let kind = match (login, usage) {
        (None, None) => return None,
        _ if login > usage => ClaudeScreenKind::Login,
        _ => ClaudeScreenKind::UsageLimit,
    };
    Some(screen(kind, "", Vec::new(), 0, None, None))
}

fn is_login_notice(line: &str) -> bool {
    let t = line.trim_start();
    is_login_time_limit(t) || (t.starts_with('⎿') && is_login_error(t.trim_start_matches(['●', '⎿', ' '])))
}

/// 還有效的額度提示在第幾行。這個判斷會讓人換帳號，所以寧可漏報：
/// 要是 Claude 掛出來的錯誤行（不是對話或工具輸出裡引用的同一句話），而且之後對話沒有再往下走
fn usage_notice_row(lines: &[&str]) -> Option<usize> {
    // 輸入框：最底下那個「分隔線接 ❯」。框裡和框下面（狀態列、代理清單）的字都不看
    let input = (1..lines.len()).rev().find(|&i| lines[i].trim_start().starts_with(CURSOR) && is_rule(lines[i - 1]));
    let (end, lookback) = input.map_or((lines.len(), NOTICE_LOOKBACK), |i| (i - 1, USAGE_LOOKBACK));
    let above = &lines[..end];
    (end.saturating_sub(lookback)..end).rev().find(|&i| is_usage_error_row(above, i) && !conversation_moved_on(&above[i + 1..]))
}

fn indent_of(line: &str) -> usize {
    line.chars().take_while(|c| c.is_whitespace()).count()
}

/// 「You've hit your <名稱> limit」開頭的訊息才回名稱。limit 後面只能沒有字，或接「·」
fn usage_limit_name(body: &str) -> Option<&str> {
    let rest = body.strip_prefix(USAGE_LIMIT)?;
    let (name, tail) = match rest.strip_prefix("limit") {
        Some(tail) => ("", tail),
        None => rest.split_once(" limit")?,
    };
    let tail = tail.trim_start();
    let detail = tail.strip_prefix('·').map(str::trim_start);
    let plain = name.len() <= USAGE_NAME_MAX_CHARS
        && name.split_whitespace().count() <= USAGE_NAME_MAX_WORDS
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-'));
    let known = USAGE_KNOWN_NAMES.contains(&name) && (tail.is_empty() || detail.is_some());
    let has_reset = detail.is_some_and(|d| d.starts_with("resets "));
    (plain && name != USAGE_IGNORED_NAME && (known || has_reset)).then_some(name)
}

/// 這一行是不是 Claude 自己掛出來的額度錯誤：
/// - `⎿` 開頭、縮排不超過 2（引用在回覆、工具輸出裡的同一行縮排更深），而且不是某則 ● 訊息自己的內容，後面也沒有接著回覆內文
/// - `●` 開頭的只認舊的「You've hit your limit」：新字樣沒有看過掛在 ● 上，● 開頭的多半是模型在引用
fn is_usage_error_row(lines: &[&str], i: usize) -> bool {
    let line = lines[i];
    let t = line.trim_start();
    if let Some(rest) = t.strip_prefix('⎿') {
        return indent_of(line) <= 2 && usage_limit_name(rest.trim_start()).is_some() && !belongs_to_reply(lines, i) && !followed_by_reply_text(&lines[i + 1..]);
    }
    indent_of(line) == 0 && t.strip_prefix('●').and_then(|r| usage_limit_name(r.trim_start())) == Some("")
}

fn is_background_status(line: &str) -> bool {
    let body = line.trim_start_matches(['●', '⏺', ' ']);
    BACKGROUND_STATUS_HEADS.iter().any(|h| body.starts_with(h))
}

fn is_collapsed_tool_summary(line: &str) -> bool {
    COLLAPSED_TOOL_HEADS.iter().any(|h| line.strip_prefix(h).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit())))
}

/// 第 i 行的 `⎿` 是不是某則 ● 訊息自己的內容（工具的第一行輸出、模型回覆裡引用的字）。
/// 往上找到訊息開頭（沒有縮排的行）：是 ● 而且中間沒有別的 `⎿` 或工具摘要，就算它的內容
fn belongs_to_reply(lines: &[&str], i: usize) -> bool {
    let mut nearest = None;
    for line in lines[..i].iter().rev().filter(|l| !l.trim().is_empty()) {
        let t = line.trim_start();
        if indent_of(line) == 0 {
            return t.starts_with(['●', '⏺']) && !is_background_status(t);
        }
        if t.starts_with('⎿') || is_collapsed_tool_summary(t) {
            return false;
        }
        nearest.get_or_insert(*line);
    }
    // 訊息開頭捲出畫面：緊鄰的上一行像回覆內文（縮排不超過 4），當成回覆裡引用的
    nearest.is_some_and(|l| indent_of(l) <= 4)
}

/// 錯誤訊息的續行縮排在 5 以上。接下來第一個縮排較淺的行如果是一般內文，代表那句話只是某段回覆中間的引用
fn followed_by_reply_text(after: &[&str]) -> bool {
    let next = after.iter().find(|l| !l.trim().is_empty() && indent_of(l) < 5);
    next.is_some_and(|l| indent_of(l) > 0 && !l.trim_start().starts_with(['⎿', '✻', '✢', '✳', '✶', '✽', '○']))
}

/// 提示之後對話有沒有再往下走（額度恢復了，或換帳號後繼續做事）：
/// 新的 ● 回覆或工具呼叫、本人送出新的提問、登入成功。斜線指令（/usage-credits 之類）不算
fn conversation_moved_on(after: &[&str]) -> bool {
    after.iter().any(|line| {
        let t = line.trim_start();
        if t.strip_prefix('⎿').is_some_and(|r| r.trim_start().starts_with("Login successful")) {
            return true;
        }
        if indent_of(line) != 0 {
            return false;
        }
        if t.starts_with(['●', '⏺']) {
            return !is_background_status(t);
        }
        t.strip_prefix([CURSOR, '>']).map(str::trim).is_some_and(|q| !q.is_empty() && !q.starts_with('/'))
    })
}

fn screen(kind: ClaudeScreenKind, question: &str, options: Vec<ClaudeOption>, cursor: usize, allow_once: Option<u32>, deny: Option<u32>) -> ClaudeScreen {
    ClaudeScreen { kind, question: question.to_string(), options, cursor, allow_once, deny }
}

struct Menu {
    question: String,
    options: Vec<ClaudeOption>,
    cursor: usize,
    numbered: bool,
    above: usize,
}

/// 額度選單綁進雜湊的內容：選單所在區塊（標題上面那條分隔線以下到畫面底），每行去掉開頭的空白和游標（游標在哪一列不算內容）。只綁不顯示
fn usage_menu_bind(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
    let start = lines[..end].iter().rposition(|l| l.trim() == USAGE_MENU_TITLE)?;
    let top = lines[..start].iter().rposition(|l| is_rule(l)).map_or(start, |i| i + 1);
    Some(lines[top..end].iter().map(|l| clean_prompt_line(l).trim_start().trim_start_matches(CURSOR).trim_start().to_string()).collect::<Vec<_>>().join("\n"))
}

/// Claude Code 在選項下方標「還有幾行沒顯示」：`↑ 10 more lines`、`↓ 1 more line`（#2256）。不是選項，也不是對話內容
fn is_more_lines_marker(line: &str) -> bool {
    let Some(rest) = line.trim().strip_prefix(['↑', '↓']) else { return false };
    let rest = rest.trim_start();
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    digits > 0 && matches!(rest[digits..].trim(), "more line" | "more lines")
}

/// 頁尾太長在窄視窗折成好幾行：第一行是 `Esc to cancel` 這類開頭，後面緊接的延續行也算頁尾（#2256）。
/// 只認「緊接在頁尾行下面一行」，而且那行要像頁尾的後半段（含 `·`、`ctrl` 或頁尾常見字）：
/// 判成權限框後手機可以遠端回答、答案會當按鍵送進終端，所以這裡寧可認不出來，也不要把一般文字當頁尾（#2256 二審）
fn is_footer_continuation(lines: &[&str], idx: usize) -> bool {
    const TAIL_WORDS: [&str; 8] = ["·", "ctrl", "Tab to", "to cancel", "to amend", "to stop", "twice", "agents"];
    let t = lines[idx].trim();
    if idx == 0 || t.starts_with(CURSOR) || numbered(t).is_some() || !TAIL_WORDS.iter().any(|w| t.contains(w)) {
        return false;
    }
    let above = lines[idx - 1].trim();
    FOOTER_PREFIXES.iter().any(|f| above.starts_with(f))
}

fn menu_at_bottom(lines: &[&str]) -> Option<ClaudeScreen> {
    // 用來判斷的是最底下的區塊：往上跳過頁尾與分隔線，碰到別的內容就算不是選單
    let mut last = lines.len();
    let mut footers = 0;
    let mut confirm_footer = false;
    let mut more_marks = 0;
    while last > 0 {
        let t = lines[last - 1].trim();
        if is_more_lines_marker(t) {
            // 上下各一個就夠了；連著好幾個不是權限框會有的樣子（#2256 二審）
            more_marks += 1;
            if more_marks > MAX_MORE_MARKS {
                return None;
            }
            last -= 1;
        } else if t.is_empty() || is_rule(t) {
            last -= 1;
        } else if FOOTER_PREFIXES.iter().any(|f| t.starts_with(f)) {
            footers += 1;
            confirm_footer |= t.starts_with(USAGE_MENU_FOOTER);
            last -= 1;
        } else if is_footer_continuation(lines, last - 1) {
            footers += 1;
            last -= 1;
        } else {
            break;
        }
        if footers > MAX_FOOTER_LINES {
            return None;
        }
    }
    let Some(menu) = parse_options(&lines[..last]) else {
        // 底部沒有認得的選單。底部那一塊（最後 MENU_CURSOR_LOOKBACK 行）有「選單形狀」的游標列，才算有東西在等但認不出來（#1799）。
        // 只看到 ❯ 開頭不夠：視窗被捲動、重繪中或對話記錄模式時看不到輸入框，對話區裡使用者提問的回顯（`❯ 提問`）也會落在這一塊。
        // 範圍放到 16 行：真的選單底下可能還有預覽（例如第一次啟動選佈景，游標下面約 13 行）
        let bottom = lines.len().saturating_sub(MENU_CURSOR_LOOKBACK);
        let shaped = (bottom..lines.len()).any(|i| lines[i].trim_start().starts_with(CURSOR) && !is_input_row(lines, i) && menu_shaped_cursor(lines, i, footers > 0));
        return shaped.then(|| screen(ClaudeScreenKind::Attention, "", Vec::new(), 0, None, None));
    };
    // 同一個區塊裡只能有一個游標：區塊從上一條分隔線算起
    let block_start = lines[..menu.above].iter().rposition(|l| is_rule(l)).map_or(0, |i| i + 1);
    let cursors_in_block = lines[block_start..last].iter().filter(|l| l.trim_start().starts_with(CURSOR)).count();
    let kind_ok = cursors_in_block == 1;
    let context = lines[block_start..menu.above].join("\n");
    Some(judge(menu, kind_ok, &context, confirm_footer))
}

/// 這一列游標像不像選單的游標（#1799，只給「認不出的選單」的後備判斷用）。三條都要成立：
/// 1. 緊鄰（上一列或下一列、中間沒有空行）有選項列：選項列的縮排比游標列深（文字對齊在 ❯ 之後）
/// 2. 游標列之後到畫面底沒有對話標記（● ✻ ⎿ ⏺）：使用者提問的回顯後面一定接 Claude 的回覆，選單後面不會
/// 3. 有操作提示頁尾，或游標列帶編號（`❯ 1. …`），或上下連著至少兩個選項列（選佈景那種沒有頁尾、沒有編號的清單）
fn menu_shaped_cursor(lines: &[&str], i: usize, has_footer: bool) -> bool {
    let indent = |l: &str| l.chars().take_while(|c| *c == ' ').count();
    let is_dialogue = |l: &str| l.trim_start().starts_with(['●', '✻', '⎿', '⏺']);
    let option_like = |l: &str| !l.trim().is_empty() && !is_rule(l) && !is_dialogue(l) && indent(l) > indent(lines[i]);
    let above = lines[..i].iter().rev().take_while(|l| option_like(l)).count();
    let below = lines[i + 1..].iter().take_while(|l| option_like(l)).count();
    let no_dialogue_after = !lines[i + 1..].iter().any(|l| is_dialogue(l));
    let body = lines[i].trim_start()[CURSOR.len_utf8()..].trim_start();
    above + below >= 1 && no_dialogue_after && (has_footer || numbered(body).is_some() || above + below >= 2)
}

fn judge(m: Menu, single_cursor: bool, context: &str, confirm_footer: bool) -> ClaudeScreen {
    let labels: Vec<&str> = m.options.iter().map(|o| o.label.as_str()).collect();
    let n_of = |want: &str| m.options.iter().find(|o| o.label == want).map(|o| o.n);
    let attention = |m: Menu| screen(ClaudeScreenKind::Attention, &m.question, m.options, m.cursor, None, None);
    if !single_cursor {
        return attention(m);
    }
    if !m.numbered && labels.len() == 2 && labels.contains(&TRUST_NO) && labels.contains(&TRUST_YES) && context.contains("Quick safety check") {
        let (allow, deny) = (n_of(TRUST_YES), n_of(TRUST_NO));
        return screen(ClaudeScreenKind::TrustFolder, &m.question, m.options, m.cursor, allow, deny);
    }
    if labels.contains(&BYPASS_YES) && labels.contains(&TRUST_NO) && context.contains("Bypass Permissions mode") {
        return screen(ClaudeScreenKind::BypassWarning, &m.question, m.options, m.cursor, None, None);
    }
    // 額度用完的選單（#1512）：標題完全相同、頁尾是「Enter to confirm」、有編號，「停下來等」「在這裡等」各恰好一項
    let count = |f: &dyn Fn(&str) -> bool| m.options.iter().filter(|o| f(&o.label)).count();
    if m.numbered && confirm_footer && m.question == USAGE_MENU_TITLE && count(&|l| l == USAGE_STOP) == 1 && count(&|l| l.starts_with(USAGE_WAIT)) == 1 {
        return screen(ClaudeScreenKind::UsageMenu, &m.question, m.options, m.cursor, None, None);
    }
    if context.contains(LOGIN_MENU) || m.question.contains(LOGIN_MENU) {
        return screen(ClaudeScreenKind::Login, &m.question, m.options, m.cursor, None, None);
    }
    let asks = m.question.starts_with("Do you want to ") && m.question.ends_with('?');
    let yes_first = m.options.first().is_some_and(|o| o.n == 1 && o.label == "Yes");
    let deny = m.options.iter().rev().find(|o| o.label == "No" || o.label.starts_with("No,")).map(|o| o.n);
    if m.numbered && asks && yes_first && m.cursor == 0 && deny.is_some() {
        return screen(ClaudeScreenKind::Permission, &m.question, m.options, m.cursor, Some(1), deny);
    }
    attention(m)
}

/// 由下往上解析選單：`❯ 1. Yes`、`  2. Yes, and …`（可折行），或沒有編號的 `❯ No, exit`。
/// 編號要從 1 連續；只有一個游標；對不上就回 None
fn parse_options(lines: &[&str]) -> Option<Menu> {
    let mut rows: Vec<(usize, String, bool)> = Vec::new();
    let mut pending: Vec<String> = Vec::new();
    let mut i = lines.len();
    let base_indent = |l: &str| l.chars().take_while(|c| *c == ' ').count();
    while i > 0 {
        let line = lines[i - 1];
        let t = line.trim_start();
        if t.is_empty() {
            break;
        }
        let selected = t.starts_with(CURSOR);
        let body = if selected { t[CURSOR.len_utf8()..].trim_start() } else { t };
        if selected || numbered(body).is_some() {
            let mut label = body.to_string();
            for p in pending.drain(..).rev() {
                label.push(' ');
                label.push_str(&p);
            }
            rows.push((base_indent(line), label, selected));
            i -= 1;
            if rows.len() > MAX_OPTIONS {
                return None;
            }
            continue;
        }
        // 沒有編號也沒有游標：可能是折行，或（沒有編號的選單）下一個選項。先記著，上面碰到選項才算折行
        if rows.is_empty() && base_indent(line) == 0 {
            return None;
        }
        pending.push(t.to_string());
        i -= 1;
        if pending.len() > 3 {
            break;
        }
    }
    let above_extra = pending.len();
    rows.reverse();
    if rows.iter().filter(|r| r.2).count() != 1 {
        return unnumbered(lines);
    }
    if rows.len() == 1 {
        return unnumbered(lines);
    }
    let mut options = Vec::with_capacity(rows.len());
    for (idx, r) in rows.iter().enumerate() {
        let (n, label) = numbered(&r.1)?;
        if n as usize != idx + 1 {
            return None;
        }
        options.push(ClaudeOption { n, label: label.to_string() });
    }
    let cursor = rows.iter().position(|r| r.2)?;
    let above = i + above_extra;
    Some(Menu { question: question_above(lines, above), options, cursor, numbered: true, above })
}

/// 信任資料夾這種沒有編號的選單：最底下連續的幾行，恰好一行帶游標
fn unnumbered(lines: &[&str]) -> Option<Menu> {
    let mut start = lines.len();
    while start > 0 && !lines[start - 1].trim().is_empty() {
        start -= 1;
    }
    let block = &lines[start..];
    if !(2..=MAX_OPTIONS).contains(&block.len()) {
        return None;
    }
    let cursor = block.iter().position(|l| l.trim_start().starts_with(CURSOR))?;
    if block.iter().filter(|l| l.trim_start().starts_with(CURSOR)).count() != 1 {
        return None;
    }
    let options = block
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let t = l.trim_start();
            let label = if i == cursor { t[CURSOR.len_utf8()..].trim_start() } else { t };
            ClaudeOption { n: i as u32 + 1, label: label.to_string() }
        })
        .collect();
    Some(Menu { question: question_above(lines, start), options, cursor, numbered: false, above: start })
}

fn numbered(s: &str) -> Option<(u32, &str)> {
    let (n, rest) = s.split_once(". ")?;
    if n.is_empty() || n.len() > 2 || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((n.parse().ok()?, rest.trim()))
}

fn question_above(lines: &[&str], above: usize) -> String {
    lines[..above].iter().rev().map(|l| l.trim()).find(|l| !l.is_empty() && !is_rule(l)).unwrap_or("").to_string()
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod phone_option_tests;

#[cfg(test)]
mod question_box_tests;
