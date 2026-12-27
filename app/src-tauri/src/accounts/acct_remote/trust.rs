//! 遠端切換的本機設定：信任自己的設備、信任簽章、允許切換，與待辦的解析。
use super::*;

/// 設定：remote_trust_own＝信任自己的設備，不用本機確認（預設 false）
#[cfg(test)]
pub fn prefs_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-prefs.json")
}

/// 讀整份偏好（走共用設定層，#2162）。壞檔、缺欄位、型別不對各欄退回預設（預設值見 `AcctPrefsDoc`）
pub(super) fn prefs(data_dir: &Path) -> crate::settings::AcctPrefsDoc {
    crate::settings::load_in::<crate::settings::AcctPrefsDoc>(data_dir).value
}

/// 設定是不是照實讀到的。沒存過（檔案不存在）算數；壞檔、暫時讀不到不算：這時任何「免確認」都不成立，一律要在這台按確認（asn#2723）
pub(super) fn prefs_readable(data_dir: &Path) -> bool {
    use crate::settings::LoadStatus;
    let status = crate::settings::load_in::<crate::settings::AcctPrefsDoc>(data_dir).status;
    !matches!(status, LoadStatus::Recovered | LoadStatus::Unreadable { .. } | LoadStatus::Corrupt { .. })
}

/// 寫一個設定：持鎖「讀、改、寫」，保留檔裡其他設定與不認得的欄位。
/// 寫不進去（讀不到原檔、備份失敗、磁碟錯誤）回錯誤字串，呼叫端照舊處理
pub(super) fn set_pref(data_dir: &Path, f: impl FnOnce(&mut crate::settings::AcctPrefsDoc)) -> Result<(), String> {
    crate::settings::update_in::<crate::settings::AcctPrefsDoc, _>(data_dir, f).map_err(|e| e.to_string())
}

pub fn trust_own(data_dir: &Path) -> bool {
    prefs(data_dir).remote_trust_own
}

pub fn set_trust_own(data_dir: &Path, on: bool) -> Result<(), String> {
    set_pref(data_dir, |p| p.remote_trust_own = on)
}

/// 設定：remote_trust_signed＝後端標了「本人簽章」的指令（手機上用本人帳號發出）不用在本機確認（預設 true，可關）。
/// 沒簽章、簽章不成立的指令不受這項影響，一律照舊要本機確認。
pub fn trust_signed(data_dir: &Path) -> bool {
    prefs(data_dir).remote_trust_signed
}

pub fn set_trust_signed(data_dir: &Path, on: bool) -> Result<(), String> {
    set_pref(data_dir, |p| p.remote_trust_signed = on)
}

pub fn allow_switch(data_dir: &Path) -> bool {
    let local = crate::settings::account_security::AccountSecurity { allow_switch: allow_switch_file(data_dir), ..crate::settings::account_security::LOCAL_ALL_ON };
    crate::settings::account_security::no_looser(crate::settings::account_security::read(data_dir), local).allow_switch
}

pub fn allow_switch_file(data_dir: &Path) -> bool {
    let p = prefs(data_dir);
    if crate::settings::is_set_aside_in::<crate::settings::AcctPrefsDoc>(data_dir) {
        return false;
    }
    p.remote_allow_switch.unwrap_or(p.remote_trust_own || p.remote_trust_signed)
}

pub fn set_allow_switch(data_dir: &Path, on: bool) -> Result<(), String> {
    set_pref(data_dir, |p| p.remote_allow_switch = Some(on))
}

/// 不允許切換帳號時回給發起端的原因
pub const NOT_ALLOWED: &str = "這台沒有允許切換帳號";

pub const DENIED_BY_USER: &str = "對方電腦上的使用者沒有同意";

pub const RATE_LIMITED: &str = "一小時內切換太多次，請稍後再試";

/// 這個指令要不要在本機按確認：信任自己的設備，或（信任簽章且這筆指令後端標了簽章）就不用
pub fn needs_confirm(trust_own: bool, trust_signed: bool, signed: bool) -> bool {
    !(trust_own || (trust_signed && signed))
}

/// 對方送來的待辦一列：編號、email、發起端節點。格式不對回錯誤原因。
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Pending {
    pub id: String,
    pub email: String,
    pub requested_by: String,
    pub needs_confirm: bool,
    /// 要切換哪個廠商的帳號："claude" 或 "grok"
    pub vendor: String,
}

pub(super) const VENDOR_WHY: &str = "這個服務的帳號還不能從這裡切換";

pub(super) fn switch_vendor(vendor: &str) -> Option<&'static str> {
    ["claude", "grok", "codex"].into_iter().find(|v| *v == vendor && (*v != "codex" || crate::launch::codex_open::desk::manage_on()))
}

pub fn parse_pending(row: &Value) -> Result<(String, String, String), String> {
    let id = row.get("id").and_then(Value::as_str).filter(|s| is_uuid(s)).ok_or("指令編號不對")?;
    let by = row.get("requested_by").and_then(Value::as_str).filter(|s| valid_node(s)).ok_or("發起端不對")?;
    if row.get("vendor").and_then(Value::as_str).and_then(switch_vendor).is_none() {
        return Err(VENDOR_WHY.into());
    }
    let email = row.get("email").and_then(Value::as_str).and_then(claude_accounts::normalize_email).ok_or("email 格式不對")?;
    Ok((id.to_string(), email, by.to_string()))
}
