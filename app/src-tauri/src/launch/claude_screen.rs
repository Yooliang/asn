//! 從 Claude Code 的終端畫面判斷它停在哪種提示（藍圖 todo-next-162 第 1 段）。
//! 這裡只做判斷、不送字；這一段還沒有接到正式流程。
//!
//! 畫面文字會混入模型輸出與外部內容，所以規則的方向是：只看畫面最底下的區塊，每個條件都符合才給按鈕；
//! 有任何一點對不上，就回 `Attention`（需要人工確認、不給按鈕）或 `None`（沒有偵測到提示）。
//! 寧可漏報，不可給錯按鈕。規則字串會隨 Claude Code 版本變動，對不上時一樣落到沒有按鈕。
#![cfg_attr(not(test), allow(dead_code))]

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClaudeScreenKind {
    Permission,
    TrustFolder,
    ExternalImports,
    BypassWarning,
    Login,
    UsageLimit,
    UsageMenu,
    OtherAccount,
    PlanApproval,
    Question,
    QuestionView,
    Attention,
    HeldMessage,
    SwitchModel,
    LoginCode,
    FirstRun,
    StartupAsk,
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
    pub cursor: usize,
    pub allow_once: Option<u32>,
    pub deny: Option<u32>,
    pub pickable: bool,
    pub arrows: bool,
    pub submit: Option<u32>,
}

const CURSOR: char = '❯';
const MAX_FOOTER_LINES: usize = 3;
const MAX_MORE_MARKS: usize = 2;
const OPTION_LOOKUP_LINES: usize = 8;
const MAX_OPTIONS: usize = 9;
use super::screen_rule::is_rule;
const STATUS_LINE_MARKS: [&str; 6] = ["bypass permissions on", "auto mode on", "manual mode on", "accept edits on", "plan mode on", "? for shortcuts"];
const FOOTER_PREFIXES: [&str; 5] = ["Tab to amend", "Esc to cancel", "Enter to confirm", "Enter to select", "Enter to continue"];
const PLAIN_PERMISSION: [&str; 2] = ["No", "Yes"];
const QUESTION_FOOTER: &str = "Enter to select";
const QUESTION_CHAT: &str = "Chat about this";
const QUESTION_TYPE: &str = "Type something";
const QUESTION_TYPE_DOT: &str = "Type something.";
const QUESTION_TYPE_ELSE: &str = "Type something else";
pub(crate) const TRUST_NO: &str = "No, exit";
pub(crate) const TRUST_YES: &str = "Yes, I trust this folder";
pub(crate) const BYPASS_YES: &str = "Yes, I accept";
pub(crate) const TRUST_QUESTION: &str = "Quick safety check";
const TRUST_TITLE: &str = "Trust this folder?";
pub(crate) const BYPASS_QUESTION: &str = "Bypass Permissions mode";
const EXTERNAL_TITLE: &str = "Allow external CLAUDE.md file imports?";
const EXTERNAL_NO: &str = "No, disable external imports";
const EXTERNAL_FOOTER: &str = "enter to confirm · esc to disable";
const EXTERNAL_YES: &str = "Yes, allow external imports";
const LOGIN_MENU: &str = "Select login method";
const SWITCH_MODEL_TITLE: &str = "Switch model?";
const SWITCH_MODEL_YES: &str = "Yes, switch to ";
const SWITCH_MODEL_NO: &str = "No, go back";
const LOGIN_EXPIRED: &str = "Please run /login";
const LOGIN_ERROR_HEADS: [&str; 4] = ["Login expired", "OAuth token revoked", "Not logged in", "API Error"];
const LOGIN_ERROR_TAIL: &str = " · Please run /login";
const LOGIN_ERROR_FIRST: &str = "Please run /login · API Error: 401 ";
const NOTICE_MARK: char = '∷';
const ARROW_REFUSED: [&str; 5] = [TRUST_NO, TRUST_YES, BYPASS_YES, EXTERNAL_NO, EXTERNAL_YES];

fn is_login_error(body: &str) -> bool {
    body.starts_with(LOGIN_ERROR_FIRST) || (body.ends_with(LOGIN_ERROR_TAIL) && LOGIN_ERROR_HEADS.iter().any(|h| body.starts_with(h)))
}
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
const NOTICE_LOOKBACK: usize = 8;
const LOGIN_LOOKBACK: usize = 14;
const MENU_CURSOR_LOOKBACK: usize = 16;

pub fn status_code(kind: ClaudeScreenKind) -> &'static str {
    super::screen_catalog::code_of(kind)
}

const PROMPT_TEXT_MAX_LINES: usize = 40;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptText {
    pub text: String,
    pub complete: bool,
    pub bind: String,
    pub countdown_allowed: bool,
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

pub(crate) fn picks_by_arrows(screen: &ClaudeScreen) -> bool {
    screen.kind == ClaudeScreenKind::Attention && screen.pickable && screen.arrows
}

pub(crate) fn needs_arrows(screen: &ClaudeScreen) -> bool {
    screen.kind == ClaudeScreenKind::Permission && screen.allow_once != Some(1)
}

pub fn permission_text(screen: &str) -> Option<PromptText> {
    let found = classify(screen).filter(|s| s.kind == ClaudeScreenKind::Permission)?;
    let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty() && !is_rule(l))? + 1;
    let cursor = lines[..end].iter().rposition(|l| l.trim_start().starts_with(CURSOR))?;
    let top = lines[..cursor].iter().rposition(|l| is_rule(l) && l.trim().starts_with('─'));
    let start = top.map_or(0, |t| t + 1);
    let mut kept: Vec<String> = lines[start..end].iter().map(|l| clean_prompt_line(l)).collect();
    if needs_arrows(&found) {
        kept[cursor - start] = hide_cursor(&kept[cursor - start]);
    }
    let elided = kept.iter().any(|l| is_elision_line(l));
    let complete = top.is_some() && kept.len() <= PROMPT_TEXT_MAX_LINES && !elided;
    Some(PromptText { text: kept.join("\n"), complete, bind: String::new(), countdown_allowed: true })
}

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

pub fn classify(text: &str) -> Option<ClaudeScreen> {
    // 外來訊息的確認框：絕不當成權限框或提問；只有本人在提示框上按，才會送鍵（送鍵在 launch/term.rs），其他代答路徑都碰不到（#1254 A）
    if is_held_message(text) {
        let (options, cursor) = held_options(text);
        return Some(screen(ClaudeScreenKind::HeldMessage, HELD_TITLE, options, cursor, Some(2), Some(1)));
    }
    if let Some((labels, cursor)) = other_account_choices(text) {
        let options = labels.into_iter().enumerate().map(|(i, label)| ClaudeOption { n: i as u32 + 1, label }).collect();
        return Some(screen(ClaudeScreenKind::OtherAccount, "", options, cursor, None, None));
    }
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
    let lines = &lines[..end];
    if login_code::is_login_code_page(lines) {
        return Some(screen(ClaudeScreenKind::LoginCode, "", Vec::new(), 0, None, None));
    }
    if login_code::is_rejected_page(lines) {
        return Some(screen(ClaudeScreenKind::Login, "", vec![ClaudeOption { n: 1, label: login_code::RETRY.to_string() }], 0, None, None));
    }
    if let Some(q) = question_box(lines) {
        return Some(q.screen);
    }
    if let Some(m) = multi_question(lines) {
        return Some(m.screen);
    }
    if input_box_at_bottom(lines) {
        return notice_above_input(lines);
    }
    if first_run(text).is_some() {
        return Some(screen(ClaudeScreenKind::FirstRun, "", vec![ClaudeOption { n: 1, label: FIRST_RUN_BUTTON.to_string() }], 0, None, None));
    }
    if let Some(p) = startup_ask(text) {
        return Some(screen(ClaudeScreenKind::StartupAsk, "", p.options, p.cursor, None, None));
    }
    if let Some(p) = plan_screen(text) {
        return Some(screen(ClaudeScreenKind::PlanApproval, "", p.options, p.cursor, None, None));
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

fn notice_above_input(lines: &[&str]) -> Option<ClaudeScreen> {
    let start = lines.len().saturating_sub(NOTICE_LOOKBACK);
    let login = (start..lines.len()).rev().find(|&i| is_login_notice(lines, i)).or_else(|| login_notice_row(lines));
    let usage = usage_notice_row(lines);
    let kind = match (login, usage) {
        (None, None) => return None,
        _ if login > usage => ClaudeScreenKind::Login,
        _ => ClaudeScreenKind::UsageLimit,
    };
    Some(screen(kind, "", Vec::new(), 0, None, None))
}

fn is_login_notice(lines: &[&str], i: usize) -> bool {
    let line = lines[i];
    let t = line.trim_start();
    if t.starts_with('⎿') && belongs_to_reply(lines, i) {
        return false;
    }
    let own = t.strip_prefix('⎿').or_else(|| line.strip_prefix(NOTICE_MARK));
    is_login_time_limit(t) || own.is_some_and(|body| is_login_error(body.trim_start()))
}

fn input_row(lines: &[&str]) -> Option<usize> {
    (1..lines.len()).rev().find(|&i| lines[i].trim_start().starts_with(CURSOR) && is_rule(lines[i - 1]))
}

fn login_notice_row(lines: &[&str]) -> Option<usize> {
    let above = &lines[..input_row(lines)? - 1];
    (above.len().saturating_sub(LOGIN_LOOKBACK)..above.len()).rev().find(|&i| is_login_notice(above, i) && !conversation_moved_on(&above[i + 1..]))
}

fn usage_notice_row(lines: &[&str]) -> Option<usize> {
    let (end, lookback) = input_row(lines).map_or((lines.len(), NOTICE_LOOKBACK), |i| (i - 1, USAGE_LOOKBACK));
    let above = &lines[..end];
    (end.saturating_sub(lookback)..end).rev().find(|&i| is_usage_error_row(above, i) && !conversation_moved_on(&above[i + 1..]))
}

pub(crate) fn shows_usage_notice(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().collect();
    (0..lines.len()).any(|i| lines[i].trim_start().strip_prefix('⎿').is_some_and(|rest| indent_of(lines[i]) <= 2 && usage_limit_name(rest.trim_start()).is_some() && !belongs_to_reply(&lines, i)))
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
    ClaudeScreen { kind, question: question.to_string(), options, cursor, allow_once, deny, pickable: false, arrows: false, submit: None }
}

struct Menu {
    question: String,
    options: Vec<ClaudeOption>,
    cursor: usize,
    numbered: bool,
    above: usize,
}

/// 額度選單給本人看、也算進雜湊的內容：選單所在區塊（標題上面那條分隔線以下到畫面底），每行去掉開頭的空白和游標（游標在哪一列不算內容）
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

fn starts_with_ci(line: &str, prefix: &str) -> bool {
    line.get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

fn contains_ci(line: &str, word: &str) -> bool {
    line.to_ascii_lowercase().contains(&word.to_ascii_lowercase())
}

fn is_footer_line(line: &str) -> bool {
    FOOTER_PREFIXES.iter().any(|f| starts_with_ci(line, f))
}

fn is_footer_continuation(lines: &[&str], idx: usize) -> bool {
    const TAIL_WORDS: [&str; 8] = ["·", "ctrl", "Tab to", "to cancel", "to amend", "to stop", "twice", "agents"];
    let t = lines[idx].trim();
    if idx == 0 || t.starts_with(CURSOR) || numbered(t).is_some() || !TAIL_WORDS.iter().any(|w| contains_ci(t, w)) {
        return false;
    }
    let above = lines[idx - 1].trim();
    is_footer_line(above)
}

fn option_text_column(line: &str) -> Option<usize> {
    let t = line.trim_start();
    let (_, label) = numbered(t.strip_prefix(CURSOR).map_or(t, str::trim_start))?;
    Some(line.chars().count().saturating_sub(label.chars().count()))
}

fn hangs_below_options(lines: &[&str], idx: usize) -> bool {
    let line = lines[idx];
    let t = line.trim_start();
    if t.starts_with([CURSOR, '●', '✻', '⎿', '⏺']) || numbered(t).is_some() {
        return false;
    }
    let indent = line.chars().count() - t.chars().count();
    lines[..idx].iter().rev().take(OPTION_LOOKUP_LINES).take_while(|l| !is_rule(l)).find_map(|l| option_text_column(l)).is_some_and(|column| indent < column)
}

fn menu_at_bottom(lines: &[&str]) -> Option<ClaudeScreen> {
    // 用來判斷的是最底下的區塊：往上跳過頁尾與分隔線，碰到別的內容就算不是選單
    let mut last = lines.len();
    let mut footers = 0;
    let mut confirm_footer = false;
    let mut more_marks = 0;
    let mut loose = 0;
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
        } else if is_footer_line(t) || t == EXTERNAL_FOOTER {
            footers += 1;
            confirm_footer |= starts_with_ci(t, USAGE_MENU_FOOTER);
            last -= 1;
        } else if is_footer_continuation(lines, last - 1) {
            footers += 1;
            last -= 1;
        } else if loose < MAX_FOOTER_LINES && hangs_below_options(lines, last - 1) {
            loose += 1;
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

fn switch_title_bound(context: &str) -> bool {
    let lines: Vec<&str> = context.lines().collect();
    let Some(title) = lines.iter().rposition(|l| l.trim() == SWITCH_MODEL_TITLE) else { return false };
    if lines.len() - title > 10 {
        return false;
    }
    let mut paragraphs: Vec<Vec<&str>> = Vec::new();
    for line in &lines {
        if line.trim().is_empty() {
            if paragraphs.last().is_some_and(|p: &Vec<&str>| !p.is_empty()) {
                paragraphs.push(Vec::new());
            }
        } else {
            if paragraphs.is_empty() {
                paragraphs.push(Vec::new());
            }
            paragraphs.last_mut().unwrap().push(line.trim());
        }
    }
    let paragraphs: Vec<&Vec<&str>> = paragraphs.iter().filter(|p| !p.is_empty()).collect();
    let Some(at) = paragraphs.iter().rposition(|p| p.first() == Some(&SWITCH_MODEL_TITLE)) else { return false };
    let after = paragraphs.len() - at - 1;
    after <= 1
}

fn judge(m: Menu, single_cursor: bool, context: &str, confirm_footer: bool) -> ClaudeScreen {
    let labels: Vec<&str> = m.options.iter().map(|o| o.label.as_str()).collect();
    let n_of = |want: &str| m.options.iter().find(|o| o.label == want).map(|o| o.n);
    let attention = |m: Menu| {
        let arrows = single_cursor && !m.numbered && confirm_footer && (2..=MAX_OPTIONS).contains(&m.options.len()) && !m.options.iter().any(|o| ARROW_REFUSED.contains(&o.label.as_str()));
        let pickable = single_cursor && m.numbered || arrows;
        ClaudeScreen { pickable, arrows, ..screen(ClaudeScreenKind::Attention, &m.question, m.options, m.cursor, None, None) }
    };
    if !single_cursor {
        return attention(m);
    }
    if !m.numbered && labels.len() == 2 && labels.contains(&TRUST_NO) && labels.contains(&TRUST_YES) && (context.contains(TRUST_QUESTION) || context.lines().any(|l| l.trim() == TRUST_TITLE)) {
        let (allow, deny) = (n_of(TRUST_YES), n_of(TRUST_NO));
        return screen(ClaudeScreenKind::TrustFolder, &m.question, m.options, m.cursor, allow, deny);
    }
    if !m.numbered && labels.len() == 2 && labels.contains(&EXTERNAL_NO) && labels.contains(&EXTERNAL_YES) && context.lines().find(|l| !l.trim().is_empty()).is_some_and(|l| l.trim() == EXTERNAL_TITLE) {
        return screen(ClaudeScreenKind::ExternalImports, &m.question, m.options, m.cursor, None, None);
    }
    if labels.contains(&BYPASS_YES) && labels.contains(&TRUST_NO) && context.contains(BYPASS_QUESTION) {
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
    let switch_model = m.numbered
        && labels.len() == 2
        && m.options[0].n == 1
        && m.options[1].n == 2
        && labels[0].strip_prefix(SWITCH_MODEL_YES).is_some_and(|model| !model.trim().is_empty())
        && labels[1] == SWITCH_MODEL_NO
        && switch_title_bound(context);
    if switch_model {
        return screen(ClaudeScreenKind::SwitchModel, &m.question, m.options, m.cursor, None, None);
    }
    let asks = m.question.starts_with("Do you want to ") && m.question.ends_with('?');
    let yes_first = m.options.first().is_some_and(|o| o.n == 1 && o.label == "Yes");
    if !m.numbered && asks && labels == PLAIN_PERMISSION {
        let (allow, deny) = (n_of(PLAIN_PERMISSION[1]), n_of(PLAIN_PERMISSION[0]));
        return screen(ClaudeScreenKind::Permission, &m.question, m.options, m.cursor, allow, deny);
    }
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
    let column = |l: &str| l.chars().take_while(|c| *c == ' ' || *c == CURSOR).count();
    let above = block[..cursor].iter().take_while(|l| column(l) < column(block[cursor])).count();
    let (start, block, cursor) = (start + above, &block[above..], cursor - above);
    if block.len() < 2 {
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

#[cfg(test)] #[path = "../vendors/claude/claude_phone_option_tests.rs"] mod phone_option_tests;

#[cfg(test)]
#[path = "../vendors/claude/claude_question_box_tests.rs"] mod question_box_tests;

#[cfg(test)] #[path = "../vendors/claude/claude_sensitive_tests.rs"] mod sensitive_tests;

#[cfg(test)] #[path = "../vendors/claude/claude_unknown_menu_tests.rs"] mod unknown_menu_tests;
#[cfg(test)]
#[path = "../vendors/claude/claude_arrow_menu_tests.rs"] mod arrow_menu_tests;
#[cfg(test)] #[path = "../vendors/claude/claude_switch_model_tests.rs"] mod switch_model_tests;

#[cfg(test)]
#[path = "../vendors/claude/claude_input_tests.rs"]
mod input_tests;

#[cfg(test)] #[path = "../vendors/claude/claude_login_ask_tests.rs"] mod login_ask_tests;
#[cfg(test)] #[path = "../vendors/claude/claude_real_358_tests.rs"] mod real_358_tests;

#[cfg(test)] #[path = "../vendors/claude/claude_external_imports_tests.rs"] mod external_imports_tests;

#[path = "../vendors/claude/claude_countdown.rs"]
mod countdown;
#[path = "../vendors/claude/claude_login_code.rs"]
mod login_code;
pub use self::login_code::{login_code_page, LoginCodePage};
#[cfg(any(term_host, test))]
pub(crate) use self::{login_code::{finishing_login, login_done}, phone::login_rejected};
#[cfg(any(term_host, test))]
#[path = "../vendors/claude/claude_login_mark.rs"]
mod login_mark;
#[cfg(any(term_host, test))]
pub(crate) use self::login_mark::{login_mark, LoginMark};
#[cfg(test)]
#[path = "../vendors/claude/claude_login_code_tests.rs"]
mod login_code_tests;
#[cfg(test)]
#[path = "../vendors/claude/claude_countdown_tests.rs"]
mod countdown_tests;
pub use self::countdown::without_countdown;
#[path = "../vendors/claude/claude_phone.rs"] mod phone;
#[path = "../vendors/claude/claude_question.rs"] mod question;
#[path = "../vendors/claude/claude_input.rs"]
pub mod input;
#[path = "../vendors/claude/claude_held.rs"]
mod held;
#[path = "../vendors/claude/claude_other_account.rs"]
mod other_account;
#[cfg(test)] #[path = "../vendors/claude/claude_footer_case_tests.rs"] mod footer_case_tests;
#[cfg(test)] #[path = "../vendors/claude/claude_plain_permission_tests.rs"] mod plain_permission_tests;
#[cfg(test)]
#[path = "../vendors/claude/claude_other_account_tests.rs"]
mod other_account_tests;
#[allow(unused_imports)]
pub use self::other_account::{OtherAccountMenu, OtherAccountScreen, other_account_menu, other_account_screen, other_account_unseen};
use self::other_account::{OTHER_ACCOUNT_HEADS, other_account_choices};
#[path = "../vendors/claude/claude_first_run.rs"] mod first_run;
#[cfg(test)] #[path = "../vendors/claude/claude_first_run_tests.rs"] mod first_run_tests;
pub use self::first_run::FIRST_RUN_BUTTON;
use self::first_run::{first_run, first_run_text};
#[path = "../vendors/claude/claude_startup_ask.rs"] mod startup_ask;
#[cfg(test)] #[path = "../vendors/claude/claude_startup_ask_tests.rs"] mod startup_ask_tests;
use self::startup_ask::{startup_ask, startup_kind};
pub(in crate::launch) use self::startup_ask::hidden_key_line;
#[path = "../vendors/claude/claude_plan.rs"] mod plan;
#[cfg(test)] #[path = "../vendors/claude/claude_plan_tests.rs"] mod plan_tests;
#[cfg(test)]
#[path = "../vendors/claude/claude_new_ask_tests.rs"] mod new_ask_tests;
#[cfg(test)]
#[path = "../vendors/claude/claude_narrow_ask_tests.rs"] mod narrow_ask_tests;
#[allow(unused_imports)]
pub use self::plan::{PlanScreen, plan_screen, plan_text};
#[cfg(test)]
#[path = "../vendors/claude/claude_held_hint_tests.rs"] mod held_hint_tests;
#[allow(unused_imports)]
use self::held::{HELD_BODY_HEAD, HELD_BODY_LINE_MAX, HELD_BODY_MAX_LINES, HELD_CLAIMS, HELD_RULE, HELD_SENDER_MAX, HELD_TOTAL_TAIL, cap_chars, held_options, held_phone_text, held_total_lines};
#[allow(unused_imports)]
pub use self::held::{HELD_TITLE, HeldView, held_bind, held_view, is_held_message};
#[allow(unused_imports)]
use self::phone::{FULL_LABEL_MAX, hide_cursor, usage_phone_label};
#[allow(unused_imports)]
pub use self::phone::{FullOption, OptionKind, PHONE_ALLOW_ONCE, PHONE_DENY, PHONE_HELD_DELIVER, PHONE_HELD_DENY, PHONE_USAGE_STOP, PHONE_USAGE_WAIT, LOGIN_ASKABLE, LOGIN_BUTTON, LOGIN_CODE_KIND, LOGIN_CODE_PHONE_TEXT, LOGIN_COMMAND, LOGIN_PHONE_TEXT, goes_to_phone, goes_to_window_ask, login_needs_command, option_kind_code, phone_options, phone_options_full, phone_text, question_digit_rows, phone_label};
#[allow(unused_imports)]
use self::question::{QuestionBox, is_free_input_row, multi_question, question_box, question_row, without_bar};
