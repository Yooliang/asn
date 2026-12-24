//! 本機 Claude 帳號庫：把目前登入加入帳號庫、在帳號之間切換、刪除。
//! 全部只在本機搬檔，權杖不離開這台電腦、不進 log、不回給前端（前端只拿得到 email、方案）。
//! 帳號以 email 識別，不再讓使用者取名字。
//!
//! 位置（`home` 是家目錄，測試一律指到暫存資料夾）：
//! - 登入權杖：`<home>\.claude\.credentials.json`
//! - 帳號資訊：`<home>\.claude.json` 的頂層欄位 `oauthAccount`
//! - 帳號庫：`<home>\.asn\claude-accounts\<email 正規化>\{.credentials.json, account.json}`
//!   資料夾名由 email 轉小寫、不安全字元改成 `_xx`（見 `email_dir`）；舊版以名字存的資料夾，
//!   第一次讀到時自動改名成新格式（`migrate_legacy`）。
//! - 切換前備份：`<home>\.asn\claude-backup\`（只留最近一次）
//!
//! 紅線：本模組的函式一律吃 `home` 參數；只有 `claude_home()` 會決定真實家目錄，測試不得呼叫它。
use crate::nowin::NoWindow;
use serde::Serialize;
use std::fmt;
use std::path::{Path, PathBuf};

const CRED: &str = ".credentials.json";
const FRAG: &str = "account.json";
/// 切走時查不到帳號（逾時、連不上）的權杖先放這裡，跟正式那份同一個資料夾；切換不會拿它來用，切回這個帳號時再查一次
const QUAR: &str = ".credentials.unverified.json";
const QUAR_IN_USE: &str = ".credentials.unverified.in-use";
/// 「上次確認可用」（#1512 C）：切走前核對成功的時間（毫秒，十進位數字），單獨一個小檔。只有時間，不含任何權杖或帳號內容
const USABLE_AT: &str = "usable-at";
const KEY: &str = "oauthAccount";
/// 切換到「存的登入不完整」的帳號時回給使用者的話（本機與遠端切換同一句）
pub const INCOMPLETE_LOGIN_MSG: &str = "這個帳號存的登入不完整，請重新登入一次再加入";

/// 權杖檔裡有沒有非空的 `claudeAiOauth.refreshToken`。只回布林：權杖內容不複製、不回傳、不進 log。
/// 不是 JSON、缺欄位、不是字串、空字串（含只有空白）都算沒有。
pub fn has_refresh_token(cred: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(cred)
        .ok()
        .and_then(|v| v.pointer("/claudeAiOauth/refreshToken").and_then(|x| x.as_str()).map(|t| !t.trim().is_empty()))
        .unwrap_or(false)
}

#[derive(Debug, PartialEq)]
pub enum AccErr {
    BadEmail,
    NotFound,
    NoLogin,
    CurrentUnsaved,
    /// 帳號庫裡存的權杖沒有 refreshToken（缺欄位或空字串）：切過去馬上會被撤銷，整台的 Claude 都失效
    IncompleteLogin,
    Corrupt(&'static str),
    Io(String),
    /// 切換寫完之後讀回實際登入的帳號，不是要切去的那個（#1880）
    NotSwitched,
    /// 同上，而且把檔案還原回切換前也沒成功（#1927 一審）
    NotSwitchedRollbackFailed,
}

impl fmt::Display for AccErr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AccErr::BadEmail => write!(f, "email 格式不對"),
            AccErr::NotFound => write!(f, "找不到這個帳號"),
            AccErr::NoLogin => write!(f, "這台電腦目前沒有 Claude 登入，請先登入再加入帳號"),
            AccErr::CurrentUnsaved => write!(f, "目前登入的帳號還沒加入帳號庫，切走會遺失；請等 ASN 自動加入（約一分鐘）後再切換"),
            AccErr::IncompleteLogin => write!(f, "{INCOMPLETE_LOGIN_MSG}"),
            AccErr::Corrupt(what) => write!(f, "{what}"),
            AccErr::Io(e) => write!(f, "檔案操作失敗：{e}"),
            AccErr::NotSwitched => write!(f, "{}", crate::claude_login::SWITCH_FAILED_TEXT),
            AccErr::NotSwitchedRollbackFailed => write!(f, "{}", crate::claude_login::SWITCH_ROLLBACK_FAILED_TEXT),
        }
    }
}
impl From<std::io::Error> for AccErr {
    fn from(e: std::io::Error) -> Self {
        AccErr::Io(e.kind().to_string())
    }
}
type R<T> = Result<T, AccErr>;

/// 介面看得到的欄位（沒有任何權杖）
#[derive(Serialize, Debug, PartialEq, Clone, Default)]
pub struct AccountInfo {
    pub email: String,
    pub plan: String,
    pub org: String,
    pub current: bool,
    pub saved: bool,
    pub login_incomplete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usable_at_ms: Option<i64>,
    #[serde(skip)]
    pub plan_from: &'static str,
}

/// 方案取自哪裡的標記（既有讀取分支的結果，沒有新增任何讀取）
pub const PLAN_FROM_NONE: &str = "無";
const PLAN_FROM_CRED: &str = "credentials";
const PLAN_KEYS: [&str; 3] = ["subscriptionType", "organizationType", "billingType"];

/// 使用中帳號方案變動的記錄狀態：記住上次的值，只有值變了才產生一行
#[derive(Default)]
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
pub struct PlanLog {
    last: Option<String>,
}

#[cfg_attr(not(feature = "gui"), allow(dead_code))]
impl PlanLog {
    /// 觀察目前方案；第一次回「初始」行，之後只有值變了才回一行。行內只有方案值與欄位名，不含帳號與其他欄位
    pub fn observe(&mut self, plan: &str, from: &str) -> Option<String> {
        let new: String = plan.chars().filter(|c| !c.is_control()).take(30).collect();
        let shown = |s: &str| if s.is_empty() { "（空）".to_string() } else { s.to_string() };
        let from = if new.is_empty() { PLAN_FROM_NONE } else { from };
        let line = match &self.last {
            None => format!("Claude 使用中帳號的方案初始：{}（取自 {from}）", shown(&new)),
            Some(old) if *old == new => return None,
            Some(old) => format!("Claude 使用中帳號的方案：{} → {}（取自 {from}）", shown(old), shown(&new)),
        };
        self.last = Some(new);
        Some(line)
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SwitchOutcome {
    pub email: String,
    /// 固定提示：開著的 Claude 視窗還握著舊權杖
    pub notice: String,
}

/// 注入失敗點（測試用）：切換寫完 .credentials.json 之後、寫 .claude.json 之前失敗
#[derive(Clone, Copy, PartialEq)]
pub enum Fault {
    None,
    AfterCredentials,
}

// ---------- 檔案：原子寫入、權限 ----------
use crate::settings::atomic;

// ---------- Tauri 指令（前端只拿得到 AccountInfo） ----------

// 這幾支都會讀寫帳號檔、拿 LOCK（切換時最多再等 5 秒網路查帳號）：一律在背景執行緒跑，不佔畫面那條執行緒（todo-next-191）。
// 同步的 Tauri 指令跑在主執行緒，記憶體吃緊、磁碟在換頁時一卡幾秒，Windows 就判定「沒有回應」（11-03 asn.exe 被關、收發室跟著斷）。
// 改成非同步後可能同時跑兩支：讀寫一律在同一把 LOCK 底下，照舊排隊。
// 背景執行緒出錯（panic）不能吞掉：吞掉的話畫面會顯示「沒有任何帳號」，看起來像帳號全不見了。記 log、回一句人話給畫面
const READ_FAILED: &str = "暫時讀不到帳號，請稍後再試";
async fn off_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| {
        elog!("帳號指令的背景工作失敗：{e}");
        READ_FAILED.to_string()
    })
}

#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_accounts_list() -> Result<Vec<AccountInfo>, String> {
    off_main(|| {
        let _g = lock_as("list");
        list_in(&claude_home(), std::env::var_os("CLAUDE_CONFIG_DIR"))
    })
    .await
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_current() -> Result<Option<AccountInfo>, String> {
    off_main(|| {
        let _g = lock_as("current");
        let home = claude_home();
        // 檔案在、卻讀不出帳號：回錯誤讓畫面寫「讀不到」，不當成沒登入（#1880）
        let path = crate::claude_login::live_json_path(&home, std::env::var_os("CLAUDE_CONFIG_DIR"));
        if let crate::claude_login::Login::Unreadable(why) = crate::claude_login::read_login_retry(&path, std::time::Duration::from_millis(150)) {
            crate::claude_login::log(&format!("{}：{why}", crate::claude_login::UNREADABLE_TEXT));
            return Err(crate::claude_login::UNREADABLE_TEXT.to_string());
        }
        Ok(current_login_in(&home, std::env::var_os("CLAUDE_CONFIG_DIR")))
    })
    .await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_save() -> Result<AccountInfo, String> {
    off_main(|| {
        let _g = lock_as("save");
        save_current(&claude_home()).map_err(|e| e.to_string())
    })
    .await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_switch(email: String) -> Result<SwitchOutcome, String> {
    off_main(move || local_switch(&email)).await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_delete(email: String) -> Result<(), String> {
    off_main(move || {
        let _g = lock_as("delete");
        delete(&claude_home(), &email).map_err(|e| e.to_string())
    })
    .await?
}
#[cfg_attr(feature = "gui", tauri::command)]
pub async fn claude_account_undo() -> Result<String, String> {
    off_main(|| {
        let _g = lock_as("undo");
        undo_last_switch(&claude_home()).map_err(|e| e.to_string())
    })
    .await?
}
/// 本機切換（Tauri 指令與遠端切換共用同一個入口，同一把鎖）。
/// 「隔一下再讀一次」（擋開著的視窗晚一步把舊帳號寫回去）在鎖外面睡，不擋設定頁與背景同步；再讀時重新拿鎖，對不上就還原
pub fn local_switch(email: &str) -> Result<SwitchOutcome, String> {
    let home = claude_home();
    let cfg = std::env::var_os("CLAUDE_CONFIG_DIR");
    let (out, seq) = {
        let _g = lock_as("local_switch");
        let out = switch_verified(&home, email, cfg.clone(), std::time::Duration::ZERO).map_err(|e| e.to_string())?;
        (out, switch_seq(&home))
    };
    std::thread::sleep(std::time::Duration::from_secs(2));
    let _g = lock_as("local_switch_recheck");
    recheck_switched(&home, out, seq, &cfg, std::time::Duration::from_millis(150)).map_err(|e| e.to_string())
}
pub fn local_list() -> Vec<AccountInfo> {
    let _g = lock_as("local_list");
    list_in(&claude_home(), std::env::var_os("CLAUDE_CONFIG_DIR"))
}
pub fn save_after_phone_login(home: &Path) -> R<AccountInfo> {
    let _g = lock_as("login_phone_after");
    save_current(home)
}
pub fn keep_before_phone_login(home: &Path, who: &dyn Fn(&[u8]) -> Lookup) -> R<AutoOutcome> {
    let _g = lock_as("login_phone_before");
    let old_cred = read_cred(home)?;
    let cur = current_fragment(home)?;
    let Some((frag, uuid)) = &cur else { return Ok(AutoOutcome::Nothing) };
    if old_cred.is_none() {
        return Ok(AutoOutcome::Nothing);
    }
    let email = email_of_fragment(frag);
    let saved = saved_accounts(home).into_iter().any(|s| &s.uuid == uuid || Some(&s.email) == email.as_ref());
    if !saved {
        return auto_sync(home);
    }
    switching::write_back_current(home, who, &old_cred, &cur)?;
    Ok(AutoOutcome::Updated(email.unwrap_or_default()))
}

#[path = "claude_accounts/hold_tests.rs"]
#[cfg(test)]
mod hold_tests;
#[path = "claude_accounts/tests.rs"]
#[cfg(test)]
mod tests;
#[path = "claude_accounts/keep_fresh_tests.rs"]
#[cfg(test)]
mod keep_fresh_tests;
#[path = "claude_accounts/config_dir_tests.rs"]
#[cfg(test)]
mod config_dir_tests;
#[path = "claude_accounts/auto_loop_tests.rs"]
#[cfg(test)]
mod auto_loop_tests;
#[path = "claude_accounts/store_mode_tests.rs"]
#[cfg(test)]
mod store_mode_tests;

#[path = "claude_accounts/store.rs"]
mod store;
#[path = "claude_accounts/scan.rs"]
mod scan;
#[path = "claude_accounts/library.rs"]
mod library;
#[path = "claude_accounts/profile.rs"]
mod profile;
#[path = "claude_accounts/switching.rs"]
mod switching;
#[path = "claude_accounts/auto.rs"]
mod auto;
#[allow(unused_imports)]
use self::auto::{OWN_WRITE, cred_owner, fingerprint, mark_own_write, take_own_write};
#[allow(unused_imports)]
pub use self::auto::{AutoOutcome, ExternalChange, Steady, Watch, AUTO_FIRST, auto_every, auto_loop, auto_loop_with, auto_sync, auto_tick};
#[allow(unused_imports)]
use self::library::{clear_unverified, drop_unverified_in_use, info_of, keep_unverified, mark_verified, read_cred, read_usable_at, saved_accounts, unverified_in_use, write_usable_at};
#[allow(unused_imports)]
pub use self::library::{current_email, current_identity, current_login_in, delete, identity_in_text, library_suspect, list_in, migrate_legacy, save_current};
#[allow(unused_imports)]
use self::profile::{PROFILE_TIMEOUT, access_token, fetch_profile, parse_profile, verdict};
#[allow(unused_imports)]
pub use self::profile::{HttpFail, Lookup, OrgInfo, Sub, SubLog, profile_lookup, subscription_state};
#[allow(unused_imports)]
pub(crate) use self::profile::{PROFILE_URL, account_of_profile, fetch_json, org_of_profile};
#[allow(unused_imports)]
use self::scan::{Saved, Top, current_fragment, email_of_fragment, field, fragment_at, line_indent, scan_top, skip_value, skip_ws, uuid_of_fragment};
#[allow(unused_imports)]
pub use self::scan::{extract_fragment, replace_fragment};
#[allow(unused_imports)]
use self::store::{account_dir, backup_dir, cj_path, ensure_store, restrict_dir, store_root};
#[allow(unused_imports)]
pub use self::store::{claude_home, email_dir_name, normalize_email};
#[cfg(test)]
pub(crate) use self::store::TEST_HOME;
#[allow(unused_imports)]
pub(crate) use self::store::{cred_path, cred_path_in};
#[allow(unused_imports)]
use self::switching::{ABSENT_CJ, ABSENT_CRED, LOCK, SWITCH_SEQ, bump_switch_seq, lock_as, lock_on, why_text};
#[allow(unused_imports)]
pub use self::switching::{check_switched, finish_switch, recheck_switched, switch_impl, switch_seq, switch_to, switch_verified, undo_last_switch};
#[allow(unused_imports)]
pub(crate) use self::switching::{HoldInfo, lock_holder, switch_busy};
#[cfg(test)]
pub(crate) use self::switching::lock_for_test;

