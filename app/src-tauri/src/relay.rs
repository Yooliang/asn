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
    /// App 目前在不在前景（只有手機版回報；#1281）。預設 false：推播把 App 在背景喚醒時，這一筆不能算前景；
    /// 畫面真的在前景時，外殼與網頁會立刻告知（set_foreground），前景時網頁每 30 秒再告知一次（續命）。電腦版不看這個值。
    /// 存「最後一次收到前景告知的時間（毫秒）」，0＝沒有（背景）；超過 [FG_TTL_MS] 沒續命就當背景（背景時網頁被凍住不會續命，
    /// 所以就算進背景的告知遺失、程序還活著，也不會永遠報前景）
    foreground_ms: AtomicU64,
    /// 這個 Relay 要不要在在線回報裡帶 foreground：手機版帶，電腦版不帶（維持舊行為）
    reports_foreground: bool,
    /// 正在聽的歌（預設關；開了才有值，回報時蓋過個人訊息）
    pub now_playing: std::sync::Arc<crate::nowplaying::NowPlaying>,
    /// 畫面端最近一次呼叫收信（relay_inbox）的時間（毫秒）；0＝這次啟動以來畫面從沒收過
    ui_inbox_ms: AtomicU64,
    /// 這個 Relay 建立的時間（毫秒），畫面從沒收過信時拿來算「已經多久沒人收」
    started_ms: u64,
    /// 畫面沒在收信時由 Rust 代收的信（已向後台 ack）。畫面下次收信時原樣交給畫面，畫面確認收下才移除；存檔 window-spool.json，重開程式不遺失
    spool: Mutex<Vec<Value>>,
}

/// 畫面端超過這麼久沒收信，Rust 就代收寄給 ASN 視窗的信（畫面自己每 120 秒收一次，留足餘裕）
pub const UI_STALE_MS: u64 = 300_000;
/// 代收存放最多留幾封（超過丟最舊的）
const SPOOL_MAX: usize = 500;
const SPOOL_FILE: &str = "window-spool.json";

impl Relay {

}

#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
mod caps_tests;
#[cfg(test)]
mod partner_op_contract_tests;
#[cfg(test)]
mod usage_since_tests;
#[cfg(test)]
mod signed_calls_1812_tests;
#[cfg(test)]
mod offline_3201_tests;
#[cfg(test)]
mod group_rename_tests;
#[cfg(test)]
mod closed_port_3031_tests;
#[cfg(test)]
pub(crate) mod entry_tests;
#[cfg(test)]
mod presence_token_tests;

pub type CapsSource = std::sync::Arc<dyn Fn() -> Option<Value> + Send + Sync>;

mod entry;
mod errors;
mod bodies;
mod builders;
mod client;
mod inbox_calls;
mod presence_loop;
#[cfg(test)]
mod presence_token;
mod signed_calls;
#[allow(unused_imports)]
pub use self::entry::{cloudflare_error, never_reached_backend, fallback_of, global as entry_global, judge, Entry, Verdict};
pub use self::presence_loop::{presence_loop, refuse_remote_requests, spawn_headless, HEADLESS_NO_SETUP, PRESENCE_EVERY_MS};
#[allow(unused_imports)]
pub use self::bodies::{merge_caps, FG_TTL_MS, PRESENCE_PSM_MAX, build_ack_body, build_history_body, build_presence_body, build_presence_body_fg, build_send_body, build_sent_status_body, build_set_name_body, build_succeed_body, build_window_rename_body, clean_presence_psm, inbox_action, normalize_presence_status, partner_sync_unsupported, pending_window_renames, platform_name, push_token_ok, set_name_unsupported, valid_before, valid_partner_id, with_before, with_partner_id, without_person};
#[allow(unused_imports)]
use self::builders::{LAUNCH_NAME_HINT, acct_node_ok, group_node_agent, group_room, group_seed, is_uuid_str, launch_model_field, launch_pi_fields, valid_room_agent, valid_window_key, window_keys};
#[allow(unused_imports)]
pub(crate) use self::builders::acct_email;
#[allow(unused_imports)]
pub use self::builders::{GROUP_ACTIONS, LAUNCH_CWD_MAX_CHARS, PARTNER_OPS, build_acct_cancel_body, build_acct_list_body, build_acct_status_body, build_acct_switch_body, build_group_body, build_launch_body, build_launch_cancel_body, build_launchers_body, build_partner_archive_body, build_partner_op_body, build_partner_ops_body, build_partner_usage_since_body, build_perm_decide_body, build_read_sync_body, build_room_post_body, build_room_read_action, build_term_decide_body, split_read_sync_marks, system_alert_body, valid_invite_code, valid_launch_name, valid_model_str, valid_room_id};
#[allow(unused_imports)]
use self::errors::{CONNECT_RETRY_MS, GATEWAY_RETRY_MS, jitter_rand};
#[allow(unused_imports)]
pub use self::errors::{BAD_REQUEST_TEXT, CODE_RENAME_FAILED, CODE_RENAME_INVALID_NAME, CODE_RENAME_LOGIN_EXPIRED, CODE_RENAME_RATE_LIMITED, CODE_RENAME_UNSIGNED, CODE_RENAME_UNSUPPORTED, DEVICE_RENAME_LOGIN, DEVICE_REPLACE_LOGIN, MAX_BODY, NUDGE_HINT, SIGN_HEADER, device_rename_error, device_replace_error, device_web_error, encode_component, fallback_due, ui_seen_text};
#[allow(unused_imports)]
pub(crate) use self::errors::{BODY_LOG_CHARS, body_excerpt, is_safe_read, is_transient_api_err, jittered_ms, long_token_ranges, mask_group_keep_lines, mask_long_tokens, net_err, new_client_id, server_error_line, with_client_id};

// 子模組裡原樣保留的 `super::X::…` 路徑（搬檔前這裡的 super 就是下面這些）
