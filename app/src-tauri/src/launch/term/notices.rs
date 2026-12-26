use super::*;
#[cfg(term_host)]
use super::login_send::LoginAt;

pub(super) const PHONE_TEXT_MAX: usize = 16_000;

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

    pub fn is_login_code(&self) -> bool {
        self.text == super::claude_screen::LOGIN_CODE_PHONE_TEXT && self.options.is_empty() && self.options_full.is_empty()
    }
}

pub(super) fn phone_offer(shown: &DisplayName, screen: &super::claude_screen::ClaudeScreen, p: super::claude_screen::PromptText, cwd: Option<&str>) -> PhoneOffer {
    use super::claude_screen::ClaudeScreenKind as K;
    let full_len = p.text.chars().count();
    let too_long = full_len > PHONE_TEXT_MAX;
    let text: String = p.text.chars().take(PHONE_TEXT_MAX).collect();
    let complete = p.complete && !too_long;
    let permission = screen.kind == K::Permission;
    let risk = if permission {
        let numbered_rows = if super::claude_screen::needs_arrows(screen) { 0 } else { screen.options.len() };
        let mut r = super::perm_risk::assess(&p.text, numbered_rows, cwd.filter(|c| !c.is_empty()));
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
static LOGIN_SINCE: Mutex<super::login_since::LoginSince> = Mutex::new(super::login_since::LoginSince::new());

#[cfg(term_host)]
pub(super) fn mark_login(id: &str, text: &str) {
    LOGIN_SINCE.lock().unwrap_or_else(|e| e.into_inner()).mark(id, text);
}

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
    LOGIN_SINCE.lock().unwrap_or_else(|e| e.into_inner()).note(notices.iter(), crate::heartbeat::now_ms());
    if let Ok(mut g) = UNKNOWN_MENUS.lock() {
        *g = noticed.iter().filter(|(row, _)| unknown_menus.contains(row)).map(|(_, partner)| partner.clone()).collect();
    }
}

#[cfg(term_host)]
pub(super) fn clear_published() {
    LOGIN_SINCE.lock().unwrap_or_else(|e| e.into_inner()).clear();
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

#[cfg(feature = "gui")]
pub fn login_still_needed(logged_in_after: &dyn Fn(u64) -> bool) -> bool {
    LOGIN_SINCE.lock().unwrap_or_else(|e| e.into_inner()).still_needed(logged_in_after)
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
pub fn window_login_url(terms: &LiveTerms, notice: &PartnerNotice, hash: &str) -> Result<String, String> {
    screen_watch_required()?;
    terms.login_url(LoginAt::Window(&notice.name), hash)
}

#[cfg(term_host)]
pub fn window_login_code_send(terms: &LiveTerms, notice: &PartnerNotice, hash: &str, code: &[u8]) -> Result<(), String> {
    screen_watch_required()?;
    terms.login_code_send(LoginAt::Window(&notice.name), hash, code)
}

#[cfg(term_host)]
pub fn partner_login_url(terms: &LiveTerms, partner: &PartnerId, hash: &str) -> Result<String, String> {
    screen_watch_required()?;
    terms.login_url(LoginAt::Partner(partner, terms.live_session_of(partner)), hash)
}

#[cfg(term_host)]
pub fn partner_login_code_send(terms: &LiveTerms, partner: &PartnerId, hash: &str, code: &[u8]) -> Result<(), String> {
    screen_watch_required()?;
    terms.login_code_send(LoginAt::Partner(partner, terms.live_session_of(partner)), hash, code)
}

#[cfg(term_host)]
pub fn partner_phone_answer(terms: &LiveTerms, partner: &PartnerId, hash: &str, n: u32) -> Result<Option<&'static str>, String> {
    screen_watch_required()?;
    terms.phone_answer_noting(partner, hash, n, terms.live_session_of(partner))
}

#[cfg(term_host)]
pub fn partner_notices() -> Vec<PartnerNotice> {
    PARTNER_NOTICES.lock().map(|g| g.clone()).unwrap_or_default()
}

#[cfg(feature = "gui")]
pub fn screen_watch_active() -> bool {
    super::screen_watch::require_enabled(crate::flags::switch_raw(super::screen_watch::ENV_SCREEN_WATCH).as_deref()).is_ok()
}
