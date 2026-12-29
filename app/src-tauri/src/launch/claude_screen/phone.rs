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

/// 額度用完選單裡不花錢的兩項給舊版手機的按鈕字（#1512）。新版照畫面原文給全部選項（見 `phone_options_full`）
pub const PHONE_USAGE_STOP: &str = "停下來，等額度恢復";

pub const PHONE_USAGE_WAIT: &str = "在這裡等，額度恢復後自動繼續";

const TRUST_HEADS: [&str; 2] = ["Accessing workspace:", TRUST_TITLE];
const BYPASS_HEAD: &str = "WARNING: Claude Code running in Bypass Permissions mode";

pub const LOGIN_ASKABLE: bool = true;

pub const LOGIN_BUTTON: &str = "登入";

pub const LOGIN_PHONE_TEXT: &str = "需要登入";

pub const LOGIN_COMMAND: &str = "/login";

pub const LOGIN_CODE_PHONE_TEXT: &str = "等你貼授權碼";

pub use crate::login_code_reply::LOGIN_CODE_KIND;

const LOGIN_SUBSCRIPTION: &str = "Claude account with subscription";

const LOGIN_BIND_MENU: &str = "login-menu";

const LOGIN_BIND_COMMAND: &str = "login-command";

const LOGIN_BIND_RETRY: &str = "login-retry";

pub fn login_needs_command(screen: &ClaudeScreen) -> bool {
    screen.kind == ClaudeScreenKind::Login && screen.options.is_empty()
}

pub(crate) fn login_rejected(screen: &ClaudeScreen) -> bool {
    screen.kind == ClaudeScreenKind::Login && matches!(screen.options.as_slice(), [only] if only.label == login_code::RETRY)
}

pub(super) fn login_choices(screen: &ClaudeScreen) -> Vec<ClaudeOption> {
    if screen.kind != ClaudeScreenKind::Login {
        return Vec::new();
    }
    let known = login_needs_command(screen) || login_rejected(screen) || screen.options.first().is_some_and(|o| o.n == 1 && o.label.starts_with(LOGIN_SUBSCRIPTION));
    if known {
        vec![ClaudeOption { n: 1, label: LOGIN_BUTTON.to_string() }]
    } else {
        Vec::new()
    }
}

fn multi_pickable(screen: &ClaudeScreen) -> Vec<ClaudeOption> {
    match screen.submit {
        Some(submit) => screen.options.iter().filter(|o| o.n + 1 != submit).cloned().collect(),
        None => screen.options.clone(),
    }
}

pub fn question_digit_rows(screen: &ClaudeScreen) -> Option<usize> {
    let after = if screen.submit.is_some() { 3 } else { 1 };
    (screen.kind == ClaudeScreenKind::Question).then(|| screen.options.len().saturating_sub(after))
}

pub fn phone_options(screen: &ClaudeScreen, complete: bool) -> Vec<ClaudeOption> {
    match screen.kind {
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
        ClaudeScreenKind::Question if complete => multi_pickable(screen),
        ClaudeScreenKind::SwitchModel if complete => screen.options.clone(),
        ClaudeScreenKind::Login => login_choices(screen),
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

pub(super) const FULL_LABEL_MAX: usize = 200;

pub fn phone_options_full(screen: &ClaudeScreen) -> Vec<FullOption> {
    let choices = if screen.kind == ClaudeScreenKind::Login {
        login_choices(screen)
    } else if screen.kind == ClaudeScreenKind::Question && screen.submit.is_some() {
        multi_pickable(screen)
    } else {
        screen.options.clone()
    };
    choices
        .iter()
        .filter_map(|o| Some(FullOption { n: o.n, kind: full_kind(screen, o)?, label: cap_chars(&strip_unsafe(&o.label), FULL_LABEL_MAX - 1) }))
        .collect()
}

/// 這一項算哪一種（決定要不要按住）；這種框不給完整選項回 None。
/// 權限框只靠「這是認得的權限框」加上 Claude 固定的字與位置判斷，夥伴寫的字不會變成放行類：
/// - 編號 1 而且字恰好是「Yes」（而且權限框判斷的「允許這一次」就是它）才算 AllowOnce；
/// - 權限框判斷的拒絕那一項算 Deny；
/// - 其他以「Yes」開頭的一律算 AllowAlways（寧可多要求按住）。
///
/// 其他幾種：同意類、花錢的、會結束 Claude 的一律算 AllowAlways（舊版不用認新種類就會要求按住）；
/// 只有額度選單裡不花錢的兩項點一下就好
fn full_kind(screen: &ClaudeScreen, o: &ClaudeOption) -> Option<OptionKind> {
    Some(match screen.kind {
        ClaudeScreenKind::Permission => {
            if o.label == "Yes" && Some(o.n) == screen.allow_once {
                OptionKind::AllowOnce
            } else if Some(o.n) == screen.deny {
                OptionKind::Deny
            } else if o.label.starts_with("Yes") {
                OptionKind::AllowAlways
            } else {
                OptionKind::Other
            }
        }
        ClaudeScreenKind::UsageMenu if usage_phone_label(&o.label).is_some() => OptionKind::Other,
        // 略過權限警告的畫面沒有實測過：不是剛好兩項就不給按鈕
        ClaudeScreenKind::BypassWarning if screen.options.len() != 2 => return None,
        // 計畫核准只放同意類；「要改什麼」要打字，不放進框（#2439）
        ClaudeScreenKind::PlanApproval if !o.label.starts_with("Yes, ") => return None,
        ClaudeScreenKind::UsageMenu | ClaudeScreenKind::TrustFolder | ClaudeScreenKind::BypassWarning | ClaudeScreenKind::OtherAccount | ClaudeScreenKind::PlanApproval => OptionKind::AllowAlways,
        ClaudeScreenKind::Attention if screen.pickable && screen.arrows => OptionKind::AllowAlways,
        ClaudeScreenKind::Attention if screen.pickable => OptionKind::Other,
        ClaudeScreenKind::SwitchModel | ClaudeScreenKind::FirstRun => OptionKind::Other,
        ClaudeScreenKind::StartupAsk => startup_kind(&o.label),
        ClaudeScreenKind::Question if screen.submit.is_some() => OptionKind::Other,
        ClaudeScreenKind::Login if o.n == 1 && o.label == LOGIN_BUTTON => OptionKind::Other,
        _ => return None,
    })
}

/// 這個狀態代號的內容要不要傳到手機（`status_code` 的值）
pub fn goes_to_phone(code: &str) -> bool {
    code == status_code(ClaudeScreenKind::Permission)
        || code == status_code(ClaudeScreenKind::Question)
        || code == status_code(ClaudeScreenKind::QuestionView)
        || code == status_code(ClaudeScreenKind::HeldMessage)
        || code == status_code(ClaudeScreenKind::UsageMenu)
        || code == status_code(ClaudeScreenKind::TrustFolder)
        || code == status_code(ClaudeScreenKind::BypassWarning)
        || code == status_code(ClaudeScreenKind::OtherAccount)
        || code == status_code(ClaudeScreenKind::PlanApproval)
        || code == status_code(ClaudeScreenKind::Attention)
        || code == status_code(ClaudeScreenKind::SwitchModel)
        || code == status_code(ClaudeScreenKind::FirstRun)
        || code == status_code(ClaudeScreenKind::StartupAsk)
        || (LOGIN_ASKABLE && code == status_code(ClaudeScreenKind::Login))
        || code == status_code(ClaudeScreenKind::LoginCode)
}

pub fn goes_to_window_ask(code: &str) -> bool {
    code == status_code(ClaudeScreenKind::TrustFolder) || code == status_code(ClaudeScreenKind::BypassWarning) || code == status_code(ClaudeScreenKind::Login) || code == status_code(ClaudeScreenKind::LoginCode) || code == status_code(ClaudeScreenKind::FirstRun) || code == status_code(ClaudeScreenKind::StartupAsk)
}

pub(super) fn hide_cursor(line: &str) -> String {
    let body = line.trim_start();
    match body.strip_prefix(CURSOR) {
        Some(rest) => format!("{} {rest}", &line[..line.len() - body.len()]),
        None => line.to_string(),
    }
}

fn plain_prompt(text: String) -> PromptText {
    PromptText { text, complete: true, bind: String::new(), countdown_allowed: false }
}

fn whole_box(screen: &str, heads: &[&str]) -> Option<PromptText> {
    let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
    let start = lines[..end].iter().rposition(|l| heads.iter().any(|h| l.trim_start().starts_with(h)))?;
    let kept: Vec<String> = lines[start..end].iter().map(|l| hide_cursor(&clean_prompt_line(l))).collect();
    (!kept.iter().any(|l| l.contains('…') || is_elision_line(l))).then(|| plain_prompt(kept.join("\n")))
}

fn is_first_option(line: &str) -> bool {
    let t = line.trim_start();
    numbered(t.strip_prefix(CURSOR).map_or(t, str::trim_start)).is_some_and(|(n, _)| n == 1)
}

fn unknown_menu_box(screen: &str, arrow_cursor: Option<usize>) -> Option<PromptText> {
    let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty() && !is_rule(l))? + 1;
    let first = match arrow_cursor {
        Some(cursor) => lines[..end].iter().rposition(|l| l.trim_start().starts_with(CURSOR))?.checked_sub(cursor)?,
        None => lines[..end].iter().rposition(|l| is_first_option(l))?,
    };
    let floor = lines[..first].iter().rposition(|l| l.trim_start().starts_with(['●', '✻', '⎿', '⏺'])).map_or(0, |i| i + 1);
    let ruled = lines[floor..first].iter().rposition(|l| is_rule(l) && l.trim().starts_with('─')).map(|i| floor + i + 1);
    let mut top = ruled.unwrap_or(first);
    if ruled.is_none() {
        while top > floor && lines[top - 1].trim().is_empty() {
            top -= 1;
        }
        while top > floor && first - top < OPTION_LOOKUP_LINES && !lines[top - 1].trim().is_empty() {
            top -= 1;
        }
    }
    let kept: Vec<String> = lines[top..end].iter().skip_while(|l| l.trim().is_empty()).map(|l| hide_cursor(&clean_prompt_line(l))).collect();
    let complete = kept.len() <= PROMPT_TEXT_MAX_LINES && !kept.iter().any(|l| is_elision_line(l));
    Some(PromptText { text: kept.join("\n"), complete, bind: String::new(), countdown_allowed: false })
}

pub fn phone_text(screen: &str) -> Option<PromptText> {
    let found = classify(screen)?;
    match found.kind {
        ClaudeScreenKind::Attention if found.pickable => unknown_menu_box(screen, found.arrows.then_some(found.cursor)),
        ClaudeScreenKind::SwitchModel => unknown_menu_box(screen, None),
        ClaudeScreenKind::Permission => permission_text(screen),
        ClaudeScreenKind::HeldMessage => Some(PromptText { text: held_phone_text(&held_view(screen)), complete: true, bind: held_bind(screen), countdown_allowed: false }),
        ClaudeScreenKind::UsageMenu => usage_menu_bind(screen).map(plain_prompt),
        ClaudeScreenKind::TrustFolder => whole_box(screen, &TRUST_HEADS),
        ClaudeScreenKind::BypassWarning => whole_box(screen, &[BYPASS_HEAD]),
        ClaudeScreenKind::OtherAccount => whole_box(screen, &OTHER_ACCOUNT_HEADS),
        ClaudeScreenKind::FirstRun => first_run(screen).map(|page| plain_prompt(first_run_text(&page))),
        ClaudeScreenKind::StartupAsk => startup_ask(screen).map(|page| plain_prompt(page.text)),
        ClaudeScreenKind::Login => {
            let bind = match () {
                () if login_needs_command(&found) => LOGIN_BIND_COMMAND,
                () if login_rejected(&found) => LOGIN_BIND_RETRY,
                () => LOGIN_BIND_MENU,
            };
            Some(PromptText { text: LOGIN_PHONE_TEXT.to_string(), complete: true, bind: bind.to_string(), countdown_allowed: false })
        }
        ClaudeScreenKind::LoginCode => {
            let page = login_code_page(screen)?;
            Some(PromptText { text: LOGIN_CODE_PHONE_TEXT.to_string(), complete: true, bind: page.url, countdown_allowed: false })
        }
        ClaudeScreenKind::Question | ClaudeScreenKind::QuestionView => {
            let lines: Vec<&str> = screen.lines().map(str::trim_end).collect();
            let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
            if let Some(m) = multi_question(&lines[..end]) {
                let kept: Vec<String> = (m.top..=m.bottom).filter(|k| !(m.free..m.free_end).contains(k)).map(|k| hide_cursor(&clean_prompt_line(without_bar(lines[k])))).collect();
                let complete = kept.len() <= PROMPT_TEXT_MAX_LINES;
                return Some(PromptText { text: kept.join("\n").trim().to_string(), complete, bind: String::new(), countdown_allowed: false });
            }
            let q = question_box(&lines[..end])?;
            let kept: Vec<String> = lines[q.top + 1..q.bottom].iter().filter(|l| !is_free_input_row(l)).map(|l| hide_cursor(&clean_prompt_line(l))).collect();
            let complete = kept.len() <= PROMPT_TEXT_MAX_LINES;
            Some(PromptText { text: kept.join("\n").trim().to_string(), complete, bind: String::new(), countdown_allowed: false })
        }
        _ => None,
    }
}
