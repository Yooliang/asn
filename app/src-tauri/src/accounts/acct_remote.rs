//! 遠端切換 Claude 帳號（經收發室的「切換帳號」指令）。
//!
//! 流程（權杖只在各自那台電腦搬，絕不進收發室）：
//! 1. 每台 ASN 定期回報自己帳號庫的清單：email、方案、是否使用中，加上選填的額度窗（`acct_report`；Claude 的額度來源見 claude_quota.rs）。
//! 2. 發起端（擁有者設備）列出對方清單（`acct_list`）、選一個 email 送出（`acct_switch`）；
//!    後端只收擁有者節點、同租戶、且 email 在對方最近一次回報的清單裡。
//! 3. 對方 ASN 的背景程式取走自己的待辦（`acct_switch_pending`，見 incoming.rs，不靠畫面）→ 預設跳出確認、使用者按了才在本機搬檔
//!    （本人簽章與「信任我自己的設備」不用確認）→ 把結果（成功／失敗原因）回報（`acct_switch_result`）。
//! 4. 發起端用 `acct_switch_status` 查結果。
//!
//! 指令只帶目標帳號的 email；本機只接受「自己剛從收發室取走、尚未處理」的指令編號，
//! 所以介面端無法憑空要求切換，每個編號只能處理一次。
use crate::claude_accounts::{self, AccountInfo, Sub};
use crate::codex_accounts::CodexLogin;
use crate::relay::Relay;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ENTRY_TTL: Duration = Duration::from_secs(15 * 60);

/// 待處理的遠端指令：編號 → (email, 取走時間)。只有 `pending`（背景取）與重啟後讀回存檔會放進來。
static TAKEN: Mutex<Option<HashMap<String, (String, Instant)>>> = Mutex::new(None);
/// 掛著等本機確認的指令：編號 → 畫面讀過了沒。跟 META 一起在處理掉、過期時清掉。鎖的順序：TAKEN 之後才鎖它
static ASK: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);

/// TAKEN 每筆指令的附註：編號 → (發起端, 後端是否標了本人簽章)。只有 `pending` 依後端回的 signed=true 標成簽章；
/// 編號處理掉（切換、拒絕）就一起拿掉，過期的在 `with_taken` 清（只留還在 TAKEN 裡的）。
static META: Mutex<Option<HashMap<String, (String, bool)>>> = Mutex::new(None);
/// TAKEN 每筆指令是哪個廠商的：編號 → "claude" 或 "grok"（沒記就是 claude）。跟 META 一起在處理掉、過期時清掉。
static VENDORS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// 這次執行是否已經把上次沒處理完的指令（存在 acct-taken.json）讀回來
static RESTORED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[path = "acct_remote/tests.rs"]
#[cfg(test)]
mod tests;
#[path = "acct_remote/incoming_tests.rs"]
#[cfg(test)]
mod incoming_tests;
#[path = "acct_remote/quota_fail_tests.rs"]
#[cfg(test)]
mod quota_fail_tests;

#[path = "acct_remote/rate_limit_tests.rs"]
#[cfg(test)]
mod rate_limit_tests;
#[path = "acct_remote/codex_tests.rs"]
#[cfg(test)]
mod codex_tests;
#[path = "acct_remote/report_pace_tests.rs"]
#[cfg(test)]
mod report_pace_tests;

#[path = "acct_remote/build.rs"]
mod build;
#[path = "acct_remote/trust.rs"]
pub(crate) mod trust;
#[path = "acct_remote/taken.rs"]
mod taken;
#[path = "acct_remote/reporting.rs"]
mod reporting;
#[path = "acct_remote/outbox.rs"]
mod outbox;
#[path = "acct_remote/actions.rs"]
mod actions;
#[path = "acct_remote/incoming.rs"]
mod incoming;
#[allow(unused_imports)]
pub use self::incoming::{ASK_NO_SCREEN, ASK_ON_SCREEN, ASK_WAIT, AskPolicy, HEADLESS_NO_CONFIRM, INCOMING_EVERY, INCOMING_WAKE, Inbox, NO_WINDOW, Switched, Took, give_up_unread, give_up_unread_with, inbox, run_incoming, run_incoming_gated, take_incoming};
#[allow(unused_imports)]
pub(crate) use self::incoming::incoming_round;
#[allow(unused_imports)]
use self::actions::{refuse};
#[allow(unused_imports)]
pub use self::actions::{Switch, apply, apply_with, decline, local_switch_of, pending};
#[allow(unused_imports)]
use self::build::{is_bad_request, is_uuid, report_vendors, sub_state_str};
#[allow(unused_imports)]
pub use self::build::{build_report, build_report_all, build_report_full, build_report_windows, build_report_with_quota, report_attempts, send_attempts, valid_node, with_codex_saved, with_login_failed, with_quota_fail, with_reader_rows, with_sub_state};
#[allow(unused_imports)]
use self::outbox::{OUTBOX_MAX, OUTBOX_MAX_AGE_MS, RESULT_RETRY_DELAYS_MS, ResultSend, classify_send_error, flush_rows, outbox_path, outbox_push, outbox_read, outbox_write, post_result, send_result, send_with_retry};
#[allow(unused_imports)]
pub use self::outbox::{flush_outbox};
#[allow(unused_imports)]
use self::reporting::{REPORT_FAIL_LOG_EVERY, report_due, report_loop_paced, require_token};
#[allow(unused_imports)]
pub(crate) use self::reporting::report_loop_on;
#[allow(unused_imports)]
pub use self::reporting::{LoginTold, OtherLogins, ReportLog, decide, dropped_line, other_logins, other_logins_in, remote_list, remote_request, remote_status, report, report_loop, signin_prompt};
#[cfg(test)]
pub(crate) use self::reporting::report_loop_with;
#[allow(unused_imports)]
use self::taken::{AUTO_MAX_PER_HOUR, AUTO_WINDOW_MS, LOG_MAX_BYTES, auto_path, auto_record, auto_times, is_signed, log_event, log_path, row_vendor, set_meta, set_vendor, taken_path, taken_persist, taken_restore, vendor_of, with_taken};
#[allow(unused_imports)]
pub use self::taken::{auto_allowed};
#[allow(unused_imports)]
use self::trust::{VENDOR_WHY, switch_vendor, prefs, prefs_readable, set_pref};
#[allow(unused_imports)]
pub use self::trust::{DENIED_BY_USER, NOT_ALLOWED, Pending, RATE_LIMITED, allow_switch, needs_confirm, parse_pending, set_allow_switch, set_trust_own, set_trust_signed, trust_own, trust_signed};
#[allow(unused_imports)]
#[cfg(test)]
pub use self::trust::{prefs_path};

