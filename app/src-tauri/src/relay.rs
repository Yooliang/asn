//! 收發室 HTTP 客戶端。節點金鑰只存在這個結構裡（x-relay-key 標頭），不進 log、不傳前端。
//! 協定與寄信欄位照 supabase/functions/relay/index.ts。
use serde_json::{json, Map, Value};
use crate::names::{partner_name_max, prune, OldName, PARTNER_NAME_MAX};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use std::path::PathBuf;

/// 手機要這台做的安裝或登入（presence 回應帶來）。只收字串並截長度，內容由本機檢查（agent_setup::remote、device_relay）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupAsk {
    /// 送出者的使用者代號
    pub by: String,
    /// claude（沒帶）、codex、agy、grok
    pub kind: String,
    /// 裝置碼型（codex、grok）才有
    pub device: Option<DeviceAsk>,
    /// install（沒帶＝舊行為：安裝並登入）、relogin（只重新登入，#1592）。其他字串由本機拒絕
    pub mode: String,
}

/// 裝置碼型的請求內容：手機簽的本文與簽章、發起的手機、後台這次給的手機公鑰（只用來判斷有沒有變，驗章用本機記住的）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceAsk {
    pub rid: String,
    pub payload: String,
    pub sig: String,
    pub p_node: String,
    pub p_sign_pub: Option<String>,
    pub p_signed: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CodePutErr {
    /// 這筆已經不在了：當成結束，不重試
    Gone,
    Other(String),
}

/// presence 回應裡的請求。沒有請求回 None；裝置碼型的欄位缺一個就整組不帶（之後由本機檢查拒絕）
pub fn setup_ask_of(v: &Value) -> Option<SetupAsk> {
    if v.get("setup_requested").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let s = |k: &str, max: usize| v.get(k).and_then(Value::as_str).filter(|x| x.len() <= max).map(str::to_string);
    let by = v.get("setup_requested_by").and_then(Value::as_str).unwrap_or("").chars().take(64).collect::<String>();
    let kind = match v.get("setup_kind") {
        None | Some(Value::Null) => "claude".to_string(),
        Some(k) => k.as_str().unwrap_or("").chars().take(16).collect(),
    };
    let device = match (s("setup_rid", 64), s("setup_payload", 1024), s("setup_sig", 128), s("setup_p_node", 64)) {
        (Some(rid), Some(payload), Some(sig), Some(p_node)) => Some(DeviceAsk { rid, payload, sig, p_node, p_sign_pub: s("setup_p_sign_pub", 64), p_signed: v.get("setup_p_signed").and_then(Value::as_bool) == Some(true) }),
        _ => None,
    };
    let mode = match v.get("setup_mode") {
        None | Some(Value::Null) => "install".to_string(),
        Some(m) => m.as_str().unwrap_or("").chars().take(16).collect(),
    };
    Some(SetupAsk { by, kind, device, mode })
}

pub struct Relay {
    client: reqwest::Client,
    room_client: std::sync::OnceLock<reqwest::Client>,
    room_limits: client::RoomLimits,
    base: String,
    entry: &'static Entry,
    key: std::sync::RwLock<String>,
    pub node: String,
    pub window: Mutex<String>,
    old: Mutex<Vec<OldName>>,
    /// 最近一次收信時「信件 id → 是從哪個名字的信箱拿到的」，ack 要對同一個名字送
    ack_agent: Mutex<HashMap<String, String>>,
    /// 沒指定收件視窗、橋決定「交給本人」的信（原始內容）。ASN 視窗收信時一併交給畫面，由本人決定轉給誰或自己回；畫面確認收下（ack）才移除
    unaddressed: Mutex<Vec<Value>>,
    /// 剛 ack 掉的未指定收件人信件 id（橋晚一步才處理到同一封舊回應時，不能再把它收回來）
    unaddressed_acked: Mutex<Vec<String>>,
    /// 這個程式的內建橋正在跑（橋自己負責把沒指定收件人的信交給本人，這裡不再另外去節點信箱撈）
    bridge_on: AtomicBool,
    /// 連線階段失敗時的退避（毫秒，見 CONNECT_RETRY_MS）。單元測試預設空的＝不重試：
    /// 不少測試故意把 relay 指到連不上的埠，不能每次呼叫都多等將近 2 秒；要測重試的用 with_connect_retry 打開
    connect_retry_ms: &'static [u64],
    /// 閘道暫時回 502／503／504 時，唯讀動作的退避基準（毫秒，見 GATEWAY_RETRY_MS）。測試預設空的＝不重試，原因同上；要測的用 with_gateway_retry
    gateway_retry_ms: &'static [u64],
    /// 5xx 記錄的去處（電腦版接到 ui.log；沒設就只印 stderr。ui_log 只有電腦版有，所以用注入的，relay.rs 才能編進無頭／手機）
    log_sink: Mutex<Option<std::sync::Arc<dyn Fn(&str) + Send + Sync>>>,
    /// 存「誰負責撈節點信箱裡沒指定收件人的信」記號檔的資料夾（橋的工作資料夾）；None＝不做互斥（測試）
    owner_dir: Mutex<Option<PathBuf>>,
    /// 在線狀態回報：目前的狀態與個人訊息（前端改了就更新並叫醒回報迴圈）
    presence: Mutex<(String, String)>,
    /// 上一次在線回報被後台回 404／400：迴圈放慢再試（#3025），成功一次就清掉
    presence_slow: AtomicBool,
    /// 這次啟動以來，至少有一次在線回報成功（推播權杖要等到這個才註冊：後台要先從在線回報知道這台是手機）
    presence_ok: AtomicBool,
    /// 已經送過離線回報（關閉流程可能走兩次，只送一次，之後迴圈也不再回報）
    presence_closed: AtomicBool,
    /// 後台在回報回應裡說「本人要這台更新」：記下來等迴圈取走（只取一次，後台也只回一次）
    update_requested: AtomicBool,
    /// 手機要這台安裝並登入：後台說的送出者、種類與裝置碼型的請求內容（取走一次就清掉）
    setup_requested: Mutex<Option<SetupAsk>>,
    caps_sources: Mutex<Vec<(&'static str, CapsSource)>>,
    pub presence_wake: tokio::sync::Notify,
    pub(crate) link: crate::link_run::Rings,
    foreground_ms: AtomicU64,
    reports_foreground: bool,
    pub now_playing: std::sync::Arc<crate::nowplaying::NowPlaying>,
    ui_inbox_ms: AtomicU64,
    started_ms: u64,
    spool: Mutex<Vec<Value>>,
    presence_kind: std::sync::OnceLock<&'static str>,
    trouble: Mutex<Option<String>>,
    presence_live_ms: AtomicU64,
    presence_said: Mutex<Option<presence_loop::Said>>,
    roster_names: Mutex<Option<Vec<String>>>,
    roster_kept_at: Mutex<Option<tokio::time::Instant>>,
    presence_riding: Mutex<Option<client::PresenceAsk>>,
    presence_covered_at: Mutex<Option<tokio::time::Instant>>,
    mail_riding: AtomicBool,
    #[cfg(desktop)]
    presence_link: presence_state::Link,
    #[cfg(desktop)]
    update_handed: crate::handed::Handed,
    #[cfg(desktop)]
    update_unsure: AtomicBool,
    #[cfg(desktop)]
    pub(crate) pairs_on: AtomicBool,
}

pub const UI_STALE_MS: u64 = 300_000;
const SPOOL_MAX: usize = 500;
const SPOOL_FILE: &str = "window-spool.json";

impl Relay {
    pub fn set_presence_kind(&self, kind: &'static str) {
        if self.presence_kind.set(kind).is_err() {
            self.log_line(&format!("presence kind already set, ignoring {kind}"));
        }
    }

    pub(crate) fn link_kind(&self) -> &'static str {
        self.presence_kind.get().copied().unwrap_or("app")
    }
}

#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
mod caps_tests;
#[cfg(test)]
mod presence_ride_tests;
#[cfg(test)]
mod card_submit_tests;
#[cfg(test)]
mod partner_op_contract_tests;
#[cfg(test)]
mod usage_since_tests;
#[cfg(test)]
mod room_unsent_8337_tests;
#[cfg(test)]
mod room_again_tests;
#[cfg(test)]
mod signed_calls_1812_tests;
#[cfg(test)]
mod offline_3201_tests;
#[cfg(test)]
mod held_5162_tests;
#[cfg(test)]
mod not_json_8148_tests;
#[cfg(test)]
mod server_error_log_1939_tests;
#[cfg(test)]
mod group_rename_tests;
#[cfg(test)]
mod group_create_once_7838_tests;
#[cfg(test)]
mod group_cards_5904_tests;
#[cfg(test)]
mod group_cards_5961_tests;
#[cfg(test)]
mod group_member_remove_4407_tests;
#[cfg(test)]
mod group_member_update_4407_tests;
#[cfg(test)]
mod card_grant_once_8149_tests;
#[cfg(test)]
mod group_invite_note_6062_tests;
#[cfg(test)]
mod launch_body_6862_tests;
#[cfg(test)]
mod pair_bodies_3069_tests;
#[cfg(test)]
mod key_revoked_5162_tests;
#[cfg(test)]
mod tenant_inactive_8211_tests;
#[cfg(test)]
mod partner_op_body_6863_tests;
#[cfg(test)]
mod acct_switch_body_6864_tests;
#[cfg(test)]
mod group_invite_cards_5901_tests;
#[cfg(test)]
mod group_invite_consent_6854_tests;
#[cfg(test)]
pub(crate) mod closed_port_3031_tests;
#[cfg(test)]
pub(crate) use closed_port_3031_tests::{closed_port, stop_listening};
#[cfg(test)]
pub(crate) mod entry_tests;
#[cfg(test)]
mod gz_tests;
#[cfg(test)]
mod presence_token_tests;
#[cfg(test)]
mod presence_kind_5653_tests;
#[cfg(test)]
mod send_again_7111_tests;
#[cfg(all(test, desktop))]
mod update_again_8683_tests;
#[cfg(test)]
mod presence_state_tests;

pub type CapsSource = std::sync::Arc<dyn Fn() -> Option<Value> + Send + Sync>;

mod entry;
mod gz;
mod errors;
mod bodies;
mod builders;
mod pair_bodies;
mod client;
mod resume_ride;
mod inbox_calls;
mod presence_loop;
mod trouble;
#[cfg(desktop)]
mod presence_state;
pub(crate) mod presence_token;
mod signed_calls;
#[allow(unused_imports)]
pub use self::entry::{cloudflare_error, never_reached_backend, fallback_of, global as entry_global, judge, Entry, Verdict};
pub use self::presence_loop::{presence_loop, refuse_remote_requests, spawn_headless, HEADLESS_NO_SETUP, PRESENCE_EVERY_MS};
#[cfg(desktop)]
pub(crate) use self::presence_state::presence_jitter;
#[allow(unused_imports)]
pub use self::bodies::{merge_caps, FG_TTL_MS, PRESENCE_PSM_MAX, build_ack_body, build_history_body, build_presence_body, build_presence_body_fg, build_send_body, build_sent_status_body, build_set_name_body, build_succeed_body, build_window_rename_body, clean_presence_psm, inbox_action, is_person_alias, normalize_presence_status, partner_sync_unsupported, pending_window_renames, platform_name, push_token_ok, set_name_unsupported, valid_before, valid_partner_id, with_before, with_held, with_partner_id, without_person};
#[allow(unused_imports)]
use self::builders::{LAUNCH_NAME_HINT, acct_node_ok, group_node_agent, group_room, group_seed, is_uuid_str, launch_model_field, launch_pi_fields, valid_room_agent, valid_window_key, window_keys};
#[allow(unused_imports)]
pub(crate) use self::builders::acct_email;
#[allow(unused_imports)]
pub use self::pair_bodies::{PAIR_ACK_MAX, PAIR_ACTIONS, build_pair_body, valid_pair_room};
#[allow(unused_imports)]
pub use self::builders::{GROUP_ACTIONS, LAUNCH_CWD_MAX_CHARS, PARTNER_OPS, build_acct_ask_body, build_acct_cancel_body, build_acct_list_body, build_acct_status_body, build_acct_switch_body, build_group_body, build_launch_body, build_launch_cancel_body, build_launchers_body, build_partner_archive_body, build_partner_op_body, build_partner_ops_body, build_partner_usage_since_body, build_perm_decide_body, build_read_sync_body, build_room_post_body, build_room_read_action, build_term_decide_body, split_read_sync_marks, system_alert_body, valid_invite_code, valid_launch_name, valid_room_id};
pub(crate) use self::builders::with_press_id;
#[allow(unused_imports)]
use self::errors::{CONNECT_RETRY_MS, GATEWAY_RETRY_MS, code_of};
#[allow(unused_imports)]
pub(crate) use self::errors::{TENANT_INACTIVE, is_tenant_inactive, key_tenant_inactive};
pub use self::errors::{BAD_REQUEST_TEXT, CODE_RENAME_FAILED, CODE_RENAME_INVALID_NAME, CODE_RENAME_LOGIN_EXPIRED, CODE_RENAME_RATE_LIMITED, CODE_RENAME_UNSIGNED, CODE_RENAME_UNSUPPORTED, DEVICE_RENAME_LOGIN, DEVICE_REPLACE_LOGIN, MAX_BODY, NUDGE_HINT, SIGN_HEADER, TENANT_INACTIVE_TEXT, device_rename_error, device_replace_error, device_web_error, encode_component, fallback_due, key_revoked, revoked_note, ui_seen_text, web_pin_error};
#[allow(unused_imports)]
pub(crate) use self::errors::{BODY_LOG_CHARS, body_excerpt, is_safe_read, is_transient_api_err, jitter_rand, jittered_ms, long_token_ranges, mask_group_keep_lines, mask_long_tokens, after_sent, net_err, never_sent, new_client_id, server_error_line, with_client_id};

