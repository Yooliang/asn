//! 看畫面時的提示與代答：許可提示、手機選項、夥伴提醒清單與對外的查詢函式。
use super::*;

/// 權限詢問，給本機畫面確認用。`hash` 綁定顯示的文字：按下去時畫面變了就作廢
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PermissionPrompt {
    pub name: String,
    pub text: String,
    pub hash: String,
    /// 看得到完整的提示才可以按「允許」（電腦版的框可以捲動，行數多不算不完整）
    pub complete: bool,
    /// "permission"（權限框）或 "held_message"（外來訊息確認框）
    pub kind: &'static str,
    /// 權限框的完整原始選項（外來訊息框是空的）
    pub options: Vec<DeskOption>,
    /// 危險判斷（沿用手機那一套，只有權限框會判斷）
    pub risk: DeskRisk,
    /// 按選項時帶回來的雜湊：綁文字、選項、完整與否
    pub choice_hash: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DeskOption {
    pub n: u32,
    pub label: String,
    /// allow_once／allow_always／deny／other
    pub kind: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DeskRisk {
    pub codes: Vec<&'static str>,
    pub uncertain: bool,
}

/// 電腦版確認框要顯示的：是否完整、完整選項、危險判斷、綁定雜湊
pub(super) fn desk_view(screen: &super::claude_screen::ClaudeScreen, p: &super::claude_screen::PromptText, cwd: &str) -> (bool, Vec<DeskOption>, DeskRisk, String) {
    use super::claude_screen::ClaudeScreenKind as K;
    // 行數多但沒被收起來：框裡可以捲動看完，算完整（上限避免無限長）
    let complete = p.complete || (p.only_too_long && p.text.lines().count() <= DESK_TEXT_MAX_LINES);
    let options: Vec<DeskOption> = super::claude_screen::phone_options_full(screen)
        .into_iter()
        .map(|o| DeskOption { n: o.n, label: o.label, kind: super::claude_screen::option_kind_code(o.kind) })
        .collect();
    let risk = if screen.kind == K::Permission {
        let mut r = super::perm_risk::assess(&p.text, screen.options.len(), Some(cwd).filter(|c| !c.is_empty()));
        r.uncertain |= !complete;
        DeskRisk { codes: r.codes, uncertain: r.uncertain }
    } else {
        DeskRisk { codes: Vec::new(), uncertain: false }
    };
    let opts: Vec<String> = options.iter().map(|o| format!("{}:{}:{}", o.n, o.kind, o.label)).collect();
    let basis = format!("{}\u{0}{}\u{0}{complete}\u{0}{}", prompt_hash(p), opts.join("\u{1}"), risk.codes.join(","));
    (complete, options, risk, crate::term_remote::hash_hex(&basis))
}

/// 傳到手機的全文上限，和後台相同（字元數）
pub(super) const PHONE_TEXT_MAX: usize = 16_000;

/// 傳到手機的權限框
#[derive(Clone, Debug, PartialEq)]
pub struct PhoneOffer {
    pub name: String,
    pub text: String,
    pub complete: bool,
    /// 舊手機用的選項（0.2.20 以前只看這個）：權限框有危險、看不出全貌或不完整時只給拒絕（#1445 調查員二審第 1 點）
    pub options: Vec<super::claude_screen::ClaudeOption>,
    /// 新手機用：權限框的完整原始選項與種類（#1445）。其他框是空的
    pub options_full: Vec<super::claude_screen::FullOption>,
    /// 電腦端用完整內容判斷的危險代碼（#1445）。只有權限框會判斷
    pub risk: super::perm_risk::Risk,
    /// 截斷前的字數（只給手機顯示「後面還有幾字」，不拿來判斷任何事）
    pub full_len: usize,
    pub hash: String,
}

impl PhoneOffer {
    pub fn is_login(&self) -> bool {
        use super::claude_screen::{LOGIN_BUTTON, LOGIN_PHONE_TEXT};
        self.text == LOGIN_PHONE_TEXT && matches!(self.options_full.as_slice(), [o] if o.n == 1 && o.label == LOGIN_BUTTON)
    }
}

/// `shown`＝畫面上顯示的夥伴名（只顯示，不認人）；`cwd`＝這個視窗的工作資料夾（判斷寫到資料夾外面用；讀不到給 None）
pub(super) fn phone_offer(shown: &DisplayName, screen: &super::claude_screen::ClaudeScreen, p: super::claude_screen::PromptText, cwd: Option<&str>) -> PhoneOffer {
    use super::claude_screen::ClaudeScreenKind as K;
    let full_len = p.text.chars().count();
    let too_long = full_len > PHONE_TEXT_MAX;
    let text: String = p.text.chars().take(PHONE_TEXT_MAX).collect();
    let complete = p.complete && !too_long;
    let permission = screen.kind == K::Permission;
    // 危險字用截斷前的完整文字判斷；確認框本身沒畫完整（p.complete 是 false）也算看不出全貌
    let risk = if permission {
        let mut r = super::perm_risk::assess(&p.text, screen.options.len(), cwd.filter(|c| !c.is_empty()));
        r.uncertain |= !p.complete;
        r
    } else {
        super::perm_risk::Risk::default()
    };
    let options_full = super::claude_screen::phone_options_full(screen);
    // 舊手機看不到警告：有危險、看不出全貌或不完整時，舊的選項只給拒絕（和以前內容不完整時一樣）
    let options = super::claude_screen::phone_options(screen, complete && risk.is_clear());
    // 全文和選項都綁進雜湊：選項變了也算內容變了
    let opts: Vec<String> = options.iter().map(|o| format!("{}:{}", o.n, o.label)).collect();
    let steady = p.steady();
    let steady_shown: String = steady.chars().take(PHONE_TEXT_MAX).collect();
    let steady_len = steady.chars().count();
    let mut basis = format!("{steady_shown}\u{0}{}\u{0}{complete}", opts.join("\u{0}"));
    // 外來訊息框：顯示的是摘要，整個框的內文另外綁進來（其他框 bind 是空的，雜湊和以前一樣）
    if !p.bind.is_empty() {
        basis.push('\u{0}');
        basis.push_str(&p.bind);
    }
    // 權限框（#1445）：完整選項、危險代碼、截斷前字數也綁進來，中途改了答不出去。其他框不加，雜湊和以前一樣
    if permission {
        let full: Vec<String> = options_full.iter().map(|o| format!("{}:{}:{}", o.n, super::claude_screen::option_kind_code(o.kind), o.label)).collect();
        // 截斷前全文的雜湊也綁進來（asn真 審查非必修）：手機只看到前 16000 字，後面變了也要算內容變了
        basis.push_str(&format!("\u{0}full\u{0}{}\u{0}risk\u{0}{}\u{0}{}\u{0}len\u{0}{steady_len}\u{0}all\u{0}{}", full.join("\u{1}"), risk.codes.join(","), risk.uncertain, crate::term_remote::hash_hex(&steady)));
    }
    let hash = crate::term_remote::hash_hex(&basis);
    PhoneOffer { name: shown.to_string(), text, complete, options, options_full, risk, full_len, hash }
}

/// 給本機畫面的提醒：只有視窗名、固定代號與夥伴代號，沒有畫面內容
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PartnerNotice {
    pub name: String,
    pub code: &'static str,
    /// 這扇視窗是哪位夥伴（對照表列上記的代號，或還在等本人按確認的視窗在看畫面那份記錄裡的代號）；還沒認到的不帶。
    /// 畫面拿它問「這位的終端畫面是不是開著」，收發橋拿它問「這位卡在哪個畫面」（同名的別位不會混）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partner_id: Option<PartnerId>,
}

/// 判成這個代號＝認不得種類的選單（#1799）：只寫進 ui.log，不跳提醒、不推播
pub const ATTENTION_CODE: &str = "attention";

/// 這一次判斷要不要給畫面提醒（#1799）。認不得種類的選單一律不提醒：
/// 擁有者到那個視窗看常常根本沒有選項，提醒沒有人能據以行動。其他代號照舊
pub fn notice_for(shown: &DisplayName, code: &'static str) -> Option<PartnerNotice> {
    (code != ATTENTION_CODE).then(|| PartnerNotice { name: shown.to_string(), code, partner_id: None })
}

/// 認不得種類的選單寫進 ui.log 的一行（只有視窗名，沒有畫面內容）
pub fn attention_log_line(shown: &DisplayName) -> String {
    format!("[ASN] 夥伴「{shown}」的畫面像停在一個認不得的選單，只記錄、不提醒")
}

#[cfg(term_host)]
pub(super) static PARTNER_NOTICES: Mutex<Vec<PartnerNotice>> = Mutex::new(Vec::new());

#[cfg(term_host)]
pub(super) static UNKNOWN_MENUS: Mutex<Vec<PartnerId>> = Mutex::new(Vec::new());

#[cfg(term_host)]
pub(super) fn record_notice(notices: &mut crate::key_tables::TermIdMap<PartnerNotice>, attention_logged: &mut crate::key_tables::TermIdKeys, id: &str, shown: Option<&str>, code: Option<&'static str>, partner_id: Option<PartnerId>, note: &dyn Fn(&str)) {
    match (code, shown) {
        (Some(code), Some(name)) => match notice_for(&DisplayName::new(name), code) {
            Some(n) => {
                notices.insert(id.to_string(), PartnerNotice { partner_id, ..n });
                attention_logged.remove(id);
            }
            None => {
                notices.remove(id);
                if attention_logged.insert(id.to_string()) {
                    note(&attention_log_line(&DisplayName::new(name)));
                }
            }
        },
        _ => {
            notices.remove(id);
            attention_logged.remove(id);
        }
    }
}

#[cfg(term_host)]
pub(super) fn publish_notices(notices: &crate::key_tables::TermIdMap<PartnerNotice>, unknown_menus: &crate::key_tables::TermIdKeys, noticed: &[(String, PartnerId)]) {
    if let Ok(mut g) = PARTNER_NOTICES.lock() {
        *g = notices.values().cloned().collect();
    }
    if let Ok(mut g) = UNKNOWN_MENUS.lock() {
        *g = noticed.iter().filter(|(row, _)| unknown_menus.contains(row)).map(|(_, partner)| partner.clone()).collect();
    }
}

#[cfg(term_host)]
pub(super) fn clear_published() {
    if let Ok(mut g) = PARTNER_NOTICES.lock() {
        g.clear();
    }
    if let Ok(mut g) = UNKNOWN_MENUS.lock() {
        g.clear();
    }
}

#[cfg(any(term_host, test))]
pub fn askable(notices: &[PartnerNotice], unknown_menus: &[PartnerId]) -> Vec<PartnerId> {
    let known = notices.iter().filter(|n| super::claude_screen::goes_to_phone(n.code)).filter_map(|n| n.partner_id.clone());
    known.chain(unknown_menus.iter().cloned()).collect()
}

#[cfg(any(term_host, test))]
#[allow(dead_code)]
pub fn askable_windows(notices: &[PartnerNotice]) -> Vec<PartnerNotice> {
    notices.iter().filter(|n| n.partner_id.is_none() && super::claude_screen::goes_to_window_ask(n.code)).cloned().collect()
}

#[cfg(term_host)]
#[allow(dead_code)]
pub fn askable_window_notices() -> Vec<PartnerNotice> {
    askable_windows(&partner_notices())
}

#[cfg(term_host)]
pub fn askable_partners() -> Vec<PartnerId> {
    askable(&partner_notices(), &UNKNOWN_MENUS.lock().map(|g| g.clone()).unwrap_or_default())
}

#[cfg(term_host)]
pub fn screen_watch_set_user_off(off: bool) {
    super::screen_watch::set_user_off(off);
}

#[cfg(term_host)]
pub(super) fn screen_watch_required() -> Result<(), String> {
    super::screen_watch::require_enabled(crate::flags::switch_raw(super::screen_watch::ENV_SCREEN_WATCH).as_deref())
}

#[cfg(term_host)]
pub fn partner_phone_offer(terms: &LiveTerms, partner: &PartnerId) -> Result<PhoneOffer, String> {
    screen_watch_required()?;
    terms.phone_offer_with(partner, terms.live_session_of(partner))
}

#[cfg(term_host)]
#[allow(dead_code)]
pub fn window_phone_offer(terms: &LiveTerms, notice: &PartnerNotice) -> Result<PhoneOffer, String> {
    screen_watch_required()?;
    terms.window_phone_offer(&notice.name)
}

#[cfg(term_host)]
#[allow(dead_code)]
pub fn window_phone_answer(terms: &LiveTerms, notice: &PartnerNotice, hash: &str, n: u32) -> Result<(), String> {
    screen_watch_required()?;
    terms.window_phone_answer(&notice.name, hash, n)
}

#[cfg(term_host)]
pub fn partner_phone_answer(terms: &LiveTerms, partner: &PartnerId, hash: &str, n: u32) -> Result<Option<&'static str>, String> {
    screen_watch_required()?;
    terms.phone_answer_noting(partner, hash, n, terms.live_session_of(partner))
}

/// 本機畫面的命令用：權限詢問的文字
#[cfg(feature = "gui")]
pub fn partner_permission_prompt(terms: &LiveTerms, partner: &PartnerId) -> Result<PermissionPrompt, String> {
    screen_watch_required()?;
    terms.permission_prompt_with(partner, terms.live_session_of(partner))
}

/// 本機畫面的命令用：本人按了允許或拒絕
#[cfg(feature = "gui")]
pub fn partner_permission_answer(terms: &LiveTerms, partner: &PartnerId, hash: &str, allow: bool) -> Result<(), String> {
    screen_watch_required()?;
    terms.permission_answer_with(partner, hash, allow, terms.live_session_of(partner))
}

/// 本機畫面的命令用：本人按了框裡的某個選項
#[cfg(feature = "gui")]
pub fn partner_permission_choose(terms: &LiveTerms, partner: &PartnerId, hash: &str, n: u32) -> Result<(), String> {
    screen_watch_required()?;
    terms.permission_choose_with(partner, hash, n, terms.live_session_of(partner))
}

#[cfg(term_host)]
pub fn partner_notices() -> Vec<PartnerNotice> {
    PARTNER_NOTICES.lock().map(|g| g.clone()).unwrap_or_default()
}

#[cfg(feature = "gui")]
pub fn screen_watch_active() -> bool {
    super::screen_watch::require_enabled(crate::flags::switch_raw(super::screen_watch::ENV_SCREEN_WATCH).as_deref()).is_ok()
}
