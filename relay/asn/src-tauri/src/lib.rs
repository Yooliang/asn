//! ASN 即時通（Tauri 2）：金鑰、anon 金鑰、收發室 HTTP／WebSocket、心跳檔、設定與對話存檔都在 Rust 端；
//! 前端（ui/）只拿得到「信件與名單」，拿不到任何金鑰。
//! 電腦版（desktop）與安卓版共用同一份：電腦端才有的模組都掛 `#[cfg(desktop)]`，手機建置不編譯（設計見 docs/design/ANDROID.md）。
// 手機版沒有電腦端的功能，那些共用程式裡只給電腦用的函式在手機建置會變成「沒人叫」：不當成警告
#![cfg_attr(not(desktop), allow(dead_code, unused_variables, unused_imports))]
// 無視窗版（沒有 gui）不編視窗與指令那一半，留下的共用函式與型別在這裡看起來「沒人叫」：不當成警告
#![cfg_attr(not(feature = "gui"), allow(dead_code, unused_variables, unused_imports))]
// 寫不進去就略過的列印巨集 elog!／olog!（標準的 eprintln／println 寫失敗會 panic，release 是 panic=abort 會閃退，見 elog.rs）
// 要放在所有模組之前，後面的模組才看得到這兩個巨集
#[macro_use]
mod elog;
mod settings;
// ---- 手機與電腦都有的模組 ----
#[cfg(feature = "gui")]
mod account;
#[cfg(feature = "gui")]
mod android_update;
mod appdir;
mod attach;
#[cfg_attr(not(feature = "gui"), allow(dead_code))]
mod attach_cache;
mod auth;
mod auth_notice;   // 登入失效要看得見（#1764）
mod avatar;
mod bell;
mod datadir;
#[cfg(test)]
mod test_guard;   // 測試隔離守衛：測試碰到真的 ASN 資料夾／mux 就 panic（只在測試編譯）
mod device_login;
mod envc;
mod flags;        // 環境變數登記表與守門（#2163）：只登記，不改任何讀取行為
#[cfg(all(desktop, feature = "gui"))]
mod first_run;   // 新裝電腦的預設值（#1617）：只在全新安裝的第一次啟動套用
mod heartbeat;
// 本人接進收發室的視窗（只有電腦版有：手機沒有終端程序與本機 session 資料夾）
#[cfg(desktop)]
mod self_windows;
mod home;
mod identity;
mod invite_link;
mod lastlogin;
mod names;
// 系統通知與寄件名保留字的判斷（純函式，電腦與手機都編；橋、改名驗證、relay 都用）
mod notice_name;
mod model_id;   // 模型代號的統一格式（#2386）：各平台共用，不加 cfg
mod nowin;
mod timeutil;
mod nowplaying;
mod relay;
mod report;   // 回報匯流排的統一送出口（#2161）：電腦與無視窗橋共用，記錄由呼叫端注入
mod site_releases;
mod partner;   // 夥伴代號型別與目錄接口（#2479）：各平台都編，還沒接線
#[cfg(desktop)]
mod partner_repo;   // 夥伴工作資料夾對應的 GitHub 倉庫（#1776）：只讀 .git 設定檔，不碰網路
pub mod rt;
// ---- 安卓版專屬 ----
#[cfg(target_os = "android")]
mod android;
// ---- 只有電腦版有的模組（內建收發室橋、開 Claude／Codex 視窗與切換模型、密碼小幫手、Claude 帳號與外掛、用量、聽歌狀態、截圖、語音、系統匣、自動更新、多視窗）。
// 手機建置不編譯它們；守門測試 test/android.test.mjs 會檢查每一個都掛著 cfg(desktop) ----
#[cfg(desktop)]
mod acct_remote;
#[cfg(desktop)]
mod statusline_restore;
#[cfg(desktop)]
mod term_remote;
#[cfg(desktop)]
mod perm_remote;
// 手機要核對這台的指紋時自動跳出 QR Code 視窗（#1863）：開關視窗要 tauri，只在視窗版
#[cfg(all(desktop, feature = "gui"))]
mod fp_show;
mod device_id;
// 含睡眠的開機後時間（手機憑證、題目的到期要用它算）
#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod boottime;
// 手機確認電腦指紋的四選一（只在手機建置用；電腦版只編進測試）
#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod known_pick;
// 手機換一把新的節點金鑰（0.2.17）：只有安卓會跑；電腦版不編進去（測試在電腦上跑假依賴）
#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod node_rotate;
// 手機「記住這台」「忘記」要本人在這支手機上驗證過的一次性憑證（外殼驗證通過才寫憑證檔）
#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod consent;
// 用相機掃電腦畫面上的 QR code 核對指紋：QR 內容格式、掃到的字的判斷（兩端共用）；電腦版另外負責排出 QR 的格子
#[allow(dead_code)]
mod fp_scan;
// #933 PR-5b：手機替電腦登入裝置碼型 CLI 的請求與回傳格式（電腦、手機共用）
mod device_relay;
mod android_keywrap;
mod secret_file;
mod keystore;
mod view_handshake;
mod view_log;   // 握手紀錄的一行格式（#1700，兩端共用）
mod view_frame;
mod term_frame;
#[cfg(desktop)]
mod view_stream;
#[cfg(desktop)]
mod view_seen;
#[cfg(desktop)]
mod view_wake;   // 被看那台的輪詢：門鈴一響就醒（#1762）
mod view_remote;
#[cfg(feature = "gui")]
mod view_d;   // 看別台畫面（D）的共用核心：電腦與手機的命令都呼叫它
#[cfg(all(desktop, feature = "gui"))]
mod presence;
mod view_input;   // 打字的反向通道（判斷與密碼學）：電腦與手機都會打字（#1378）
#[cfg(feature = "gui")]
mod view_d_input;   // 打字的那台（D）的共用部分：開著的打字、送字、補送
#[cfg(all(desktop, feature = "gui"))]
mod input_consent;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod ads;
#[cfg(desktop)]
mod agent_setup;
#[cfg(desktop)]
mod agent_tools;
#[cfg(desktop)]
pub mod askpass;
pub mod secret_remote;
#[cfg(desktop)]
mod bridge;
#[cfg(test)]
mod golden_util;
#[cfg(desktop)]
pub mod headless;
#[cfg(desktop)]
pub mod inbox_mode;
#[cfg(desktop)]
pub mod cli;
#[cfg(desktop)]
mod claude_accounts;
#[cfg(desktop)]
mod claude_json;
#[cfg(desktop)]
mod claude_login;
#[cfg(desktop)]
mod claude_mod;
#[cfg(desktop)]
mod claude_quota;
#[cfg(desktop)]
mod quota_core;
#[cfg(feature = "gui")]
mod cloud_invite;   // 電腦與手機共用：邀請雲端代理（建立、清單、撤銷、核准無畫面主機的短碼）
#[cfg(desktop)]
mod codex_accounts;
#[cfg(desktop)]
mod codex_quota;
#[cfg(desktop)]
mod gemini_quota;
#[cfg(desktop)]
mod quota_readers;
#[cfg(desktop)]
mod claude_extra;
#[cfg(desktop)]
mod gemini_session;
#[cfg(desktop)]
mod grok_accounts;
#[cfg(desktop)]
mod launch;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod shot;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod stt;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod tray;
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub mod guard;   // ASN 意外關閉時自動重開（工作排程每 5 分鐘跑 asn.exe --guard；預設關，todo-next-191 B1）
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod tts;
#[cfg(feature = "gui")]
mod log_report;   // 電腦與手機共用（#2129 ②）：送記錄給開發者的預覽與寄出，遮罩只在這一層
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod relaunch;   // 重新啟動 ASN 的共用流程（#2204）：先確認執行檔、收橋、開新程序，開不起來不結束
#[cfg(feature = "gui")]
mod ui_log;   // 電腦與手機共用（#2129 ①）：手機的 ui_log 指令與其他記錄都走同一個 append
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod updater;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod login_watch;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod usage;
#[cfg(desktop)]
mod voicecfg;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod wins;

use relay::Relay;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Manager, State};

#[path = "lib/relay_cmds.rs"]
mod relay_cmds;
#[path = "lib/quota_cmds.rs"]
mod quota_cmds;
#[path = "lib/remote_setup.rs"]
mod remote_setup;
#[path = "lib/partner_cmds.rs"]
mod partner_cmds;
#[path = "lib/view_backend.rs"]
mod view_backend;
#[path = "lib/view_poller.rs"]
mod view_poller;
#[path = "lib/term_view_cmds.rs"]
mod term_view_cmds;
#[path = "lib/term_cmds.rs"]
mod term_cmds;
#[path = "lib/system_cmds.rs"]
mod system_cmds;
#[path = "lib/relay_ui_cmds.rs"]
mod relay_ui_cmds;
#[path = "lib/settings_cmds.rs"]
mod settings_cmds;
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::partner_cmds::{agent_models, launch_cwd_browse, launch_cwd_candidates, launch_prefs_get, local_windows, model_switch_query, model_switch_run, partner_console_query, partner_console_set, partner_launch_local, partner_repo, pi_models, pi_providers, pi_setup_install, pi_setup_remove, pi_setup_status, subagents_query, task_manager_list, task_manager_restart_asn, task_manager_restart_mux, tasks_query, term_read, term_send, term_start};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::quota_cmds::{acct_remote_allow_get, acct_remote_allow_set, acct_remote_apply, acct_remote_decline, acct_remote_list, acct_remote_pending, acct_remote_request, acct_remote_status, acct_roster, agent_setup_cancel, agent_setup_plan, agent_setup_remote_allow_get, agent_setup_remote_allow_set, agent_setup_token_fn, quota_minimax_add, quota_minimax_remove, quota_readers_get, quota_readers_set, quota_share_create, quota_share_revoke};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::relay_cmds::{InviteInbox, deliver_invite, invite_pending, relay_ack, relay_group, relay_inbox, relay_list, relay_room_post, relay_room_read, relay_rooms};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::relay_cmds::{acct_remote_report, collect_and_report, relay_launch, relay_launchers, report_accounts};
#[allow(unused_imports)]
pub(crate) use self::relay_cmds::{relay_of};
#[allow(unused_imports)]
#[cfg(desktop)]
use self::relay_ui_cmds::{SaveDir};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::relay_ui_cmds::{relay_attachment_fetch, relay_avatar, relay_chat_history, relay_device_replace, relay_device_replace_candidates, relay_device_replace_dismiss, relay_partner_avatar, relay_partner_list, relay_partner_succeed, relay_read_sync, relay_send, relay_send_attachment, relay_sent_status, relay_set_avatar};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::relay_ui_cmds::{relay_attachment_reveal, relay_attachment_save, relay_partner_archive, relay_partner_op, relay_partner_ops};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub(crate) use self::relay_ui_cmds::{ATTACH_CACHE_CLEARED, attach_cache_of, clear_attach_cache};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::remote_setup::{agent_setup_start, claude_login_failed, claude_relogin_evidence, claude_screen_says_login, remote_setup_log, report_relogin, run_remote_device_login, run_remote_relogin, run_remote_setup};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::settings_cmds::{device_name_align, quit_app, report_get, report_send, set_foreground, set_presence, settings_patch, store_load, store_save};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::settings_cmds::{bridge_remove_keyless, bridge_retry_partner_sync, bridge_retry_roster, bridge_retry_sys_alert, bridge_retry_term_fetch, bridge_set_auto_resume, bridge_set_compact_handoff, bridge_set_enabled, bridge_set_mobile_view, bridge_set_perm_phone, bridge_set_remote_input, bridge_set_remote_launch, bridge_set_screen_watch, bridge_set_term_server, bridge_set_unaddressed_to, bridge_status, cli_info, compact_handoff_request, set_now_playing, voice_cfg_get, voice_cfg_set};
#[allow(unused_imports)]
pub(crate) use self::settings_cmds::{follow_self_rename};
#[allow(unused_imports)]
#[cfg(desktop)]
use self::system_cmds::{RelayLogPaths, open_in_file_manager, open_with_system};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::system_cmds::{capture_ui_ready, log_report_preview, log_report_send, open_link, shot_frontend_log, ui_log};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::system_cmds::{launch_prefs_set, open_machine_log_dir, open_ui_log, open_url, relay_log_paths};
#[allow(unused_imports)]
#[cfg(desktop)]
pub use self::system_cmds::{machine_log_dir, machine_log_dir_for};
#[allow(unused_imports)]
pub(crate) use self::system_cmds::{link_allowed};
#[allow(unused_imports)]
#[cfg(all(not(windows), desktop))]
pub(crate) use self::system_cmds::{spawn_browser};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub(crate) use self::system_cmds::{open_in_browser};
#[allow(unused_imports)]
#[cfg(windows)]
pub(crate) use self::system_cmds::{spawn_browser};
#[allow(unused_imports)]
#[cfg(all(desktop, feature = "gui"))]
use self::term_cmds::{start_perm_remote_poller, start_term_remote_poller};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::term_cmds::{auto_resume_status, launch_cwd_remove, partner_notices, partner_notices_active, partner_permission_answer, partner_permission_choose, partner_permission_prompt, term_adopt, term_adopt_candidates, term_adopt_unlock, term_answer, term_env_notice, term_list, term_remote_offer_answer, term_remote_offer_send, term_remote_pending, term_remote_withdraw, term_rename, term_status, term_stop};
#[allow(unused_imports)]
#[cfg(all(desktop, feature = "gui"))]
use self::term_view_cmds::{start_remote_view};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::term_view_cmds::{TermViews, WindowViewPort, term_view_active, term_view_available, term_view_close, term_view_history, term_view_input, term_view_open, term_view_set, term_view_state};
#[allow(unused_imports)]
#[cfg(all(not(desktop), feature = "gui"))]
use self::view_backend::{LiveSink};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::view_backend::{LiveBackend, pair_token, start_device_key_publish, view_backend_see};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::view_backend::{BeingViewed, device_known_forget, device_known_list, device_known_login_ok, device_own_fingerprint, device_own_fingerprint_qr, device_rename};
#[allow(unused_imports)]
#[cfg(all(desktop, feature = "gui"))]
use self::view_poller::{RemoteInputs, RemoteTarget, spawn_input_resend, start_view_poller};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::view_poller::{ViewNet};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::view_poller::{LiveTPort, term_view_remote_available, term_view_remote_input, term_view_remote_set, term_view_remote_start, term_view_remote_stop, term_viewed_stop};

/// 所有視窗共用的瀏覽器啟動參數（必須一致，否則第二扇視窗建不起來）。WebView2 才支援這些參數（自動播放，以及關掉隱藏／被遮住時的計時器節流與背景降權，讓縮在系統匣的名單畫面照常收信）；Linux WebKitGTK 略過。必須與 tauri.conf.json 名單視窗的 additionalBrowserArgs 一字不差（test/window-throttling.test.mjs 守著）。
#[cfg(windows)]
pub const BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion";
#[cfg(all(not(windows), desktop))]
pub const BROWSER_ARGS: &str = "";

pub struct App {
    pub relay: Option<Arc<Relay>>,
    pub init_error: Option<String>,
    pub node: String,
    pub work_dir: PathBuf,
    pub data_dir: PathBuf,
    pub shot: Option<PathBuf>,
    /// 叫醒「正在聽的歌」輪詢（開關切換時立刻讀一次）
    pub now_wake: std::sync::mpsc::Sender<()>,
}

#[derive(Serialize)]
struct StartupInfo {
    node: String,
    window_name: String,
    /// 設備名稱是使用者自己取過的（settings.json 有 window_name）；沒取過＝系統偵測的預設名
    window_name_custom: bool,
    old_names: Vec<String>,
    error: Option<String>,
    /// 要先顯示登入畫面：沒有節點金鑰，或有金鑰但還沒登入（除非選了「暫時不登入」）
    needs_login: bool,
    /// 登入畫面可以顯示「暫時不登入」：只有這台已有節點金鑰時
    can_skip_login: bool,
    /// 上次登入的方式與頭像（沒登入過就是空）
    last_login: Option<lastlogin::LastLoginView>,
    shot: bool,
    poll_ms: u64,
    roster_ms: u64,
    version: String,
}

fn env_ms(k: &str, d: u64) -> u64 {
    crate::envc::get(k).and_then(|v| v.parse().ok()).unwrap_or(d)
}

/// 視窗名：預設 `<節點>-ASN`；設定檔 settings.json 的 window_name 可改
pub fn default_window_name(node: &str) -> String {
    format!("{node}-ASN")
}
/// 登入時由後台自動產生的節點代號：`t<序號>-` 或 `n` 開頭，後面剛好 8 碼小寫十六進位（見 asn_node_create）。
/// 使用者不取也不會看到這種代號；舊電腦手動取的代號（H、w02…）不是這個格式，照舊。
pub fn is_auto_node_id(id: &str) -> bool {
    let rest = if let Some(r) = id.strip_prefix('t') {
        let digits = r.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return false;
        }
        match r[digits..].strip_prefix('-') {
            Some(x) => x,
            None => return false,
        }
    } else if let Some(r) = id.strip_prefix('n') {
        r
    } else {
        return false;
    };
    rest.len() == 8 && rest.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

/// 視窗名預設值：手動取代號的舊電腦＝`<代號>-ASN`；自動產生代號的新電腦改用電腦名稱（`<電腦名>-ASN`），畫面上不會出現節點代號
#[cfg(feature = "gui")]
pub fn default_window_name_for(node: &str, computer: &str) -> String {
    if is_auto_node_id(node) {
        let c: String = computer.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(36).collect();
        let c = if c.is_empty() { account::DEVICE_FALLBACK.to_string() } else { c };
        return format!("{c}-ASN");
    }
    default_window_name(node)
}
pub fn valid_window_name(s: &str) -> bool {
    !s.is_empty() && s.chars().count() <= 60 && s.trim() == s && !s.chars().any(|c| c.is_control())
}
pub fn read_settings_name(data_dir: &Path) -> Option<String> {
    // 走共用設定層（#2162）；合不合法在 NamesDoc::normalize 判斷
    settings::load_in::<settings::NamesDoc>(data_dir).value.window_name
}

#[cfg(feature = "gui")]
#[tauri::command]
fn startup_info(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> StartupInfo {
    StartupInfo {
        node: app.node.clone(),
        window_name: app.relay.as_ref().map(|r| r.window_name()).unwrap_or_default(),
        window_name_custom: read_settings_name(&app.data_dir).is_some(),
        old_names: app.relay.as_ref().map(|r| r.active_names().into_iter().skip(1).collect()).unwrap_or_default(),
        error: app.init_error.clone(),
        needs_login: account::needs_login(app.relay.is_some(), auth.status().signed_in, account::login_skipped(&app.data_dir)),
        can_skip_login: app.relay.is_some(),
        last_login: lastlogin::view(&app.data_dir),
        shot: app.shot.is_some(),
        poll_ms: env_ms("ASN_POLL_MS", 120_000),
        roster_ms: env_ms("ASN_APP_ROSTER_MS", 60_000),
        version: env!("CARGO_PKG_VERSION").into(),
    }
}

/// 「改由 ASN 負責」：停掉舊版收發室橋（要使用者確認、要設定開關放行）再啟動內建橋
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn bridge_takeover(m: State<'_, bridge::Manager>, confirmed: bool) -> Result<bridge::Status, String> {
    m.takeover(confirmed).await
}

/// 這次結束的原因：一般結束要留「正常結束」記號；重新啟動不留，守護才救得回新程序沒起來的情況（#2204）
#[cfg(feature = "gui")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExitKind {
    Quit,
    Relaunch,
}

#[cfg(feature = "gui")]
pub(crate) fn cleanup(app: &AppHandle) {
    cleanup_with(app, ExitKind::Quit);
}

/// 結束前的收尾；`kind` 決定要不要留「正常結束」記號（重新啟動不留，#2204）
#[cfg(feature = "gui")]
pub(crate) fn cleanup_with(app: &AppHandle, kind: ExitKind) {
    // 正常結束（按結束、關視窗、更新安裝、登出關機都會走這裡）：留記號，守護就不會把 ASN 重開（todo-next-191 B1）
    #[cfg(desktop)]
    if let Some(gd) = guard::guard_dir() {
        guard::note_exit(&gd, kind == ExitKind::Relaunch);
    }
    #[cfg(not(desktop))]
    let _ = kind;
    // 內建橋：只關自己啟動的收發室 worker、釋放收信鎖（手機版沒有內建橋）
    #[cfg(desktop)]
    app.state::<bridge::Manager>().shutdown();
    let st = app.state::<App>();
    if let Some(r) = &st.relay {
        for n in r.active_names() {
            heartbeat::clear_heartbeat(&st.work_dir, &n, std::process::id());
        }
        // 關閉時盡力回報一次離線（最多等 3 秒，失敗不擋關閉；只送一次）
        r.report_offline_blocking(env!("CARGO_PKG_VERSION"));
    }
}

/// 發「登入有問題」事件給畫面（清掉登入時、或連續好幾次不確定的錯誤時）
#[cfg(feature = "gui")]
fn emit_auth_lost() {
    if let Some(h) = AUTH_APP.get() {
        let _ = h.emit(auth_notice::AUTH_LOST_EVENT, ());
    }
}

/// 清掉登入的事件要用到的視窗控制把手（setup 時設一次）
#[cfg(feature = "gui")]
static AUTH_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(feature = "gui")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(not(windows), desktop))]
    {
        // WebKitGTK 在 Xvfb 下用 scrot 擷圖時，不關合成／DMABUF 常拍到空白。
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let args: Vec<String> = std::env::args().collect();
    #[cfg(desktop)]
    let background = args.iter().any(|a| a == tray::BACKGROUND_FLAG);
    let shot = args.iter().position(|a| a == "--shot").and_then(|i| args.get(i + 1)).map(PathBuf::from);
    #[cfg(desktop)]
    let is_shot = shot.is_some();

    // 使用者資料夾合併式遷移（#14 R2）：只做一次、失敗就照舊用舊位置；截圖模式（假家目錄）不做
    if shot.is_none() {
        home::migrate_at_startup();
    }
    let (relay, node, init_error, work_dir, anon, base) = match identity::resolve() {
        Ok(id) => {
            let wd = identity::work_dir(&id.relay_home, &id.node);
            (Some(id.node.clone()), id.node, None, wd, id.anon, Some((id.base_url, id.key)))
        }
        Err(e) => (None, String::new(), Some(e), PathBuf::new(), None, None),
    };
    let _ = relay;
    // panic 先寫進 ui.log 再結束（#1749：panic = "abort"，以前閃退什麼都沒留下）；截圖模式不寫
    #[cfg(desktop)]
    if !is_shot {
        ui_log::install_panic_hook(work_dir.clone());
        ui_log::set_elog_dir(work_dir.clone());   // elog! 也寫進 ui.log（#2104）
    }
    // 工作資料夾不在家目錄底下就記一行 log（只記 log）；截圖模式與沒有節點設定時不記
    #[cfg(desktop)]
    if shot.is_none() && !work_dir.as_os_str().is_empty() {
        bridge::name_files::log_if_work_dir_outside_home(&work_dir);
    }
    // 自己結束時寫原因用的資料夾（截圖模式不寫）
    #[cfg(desktop)]
    let exit_log_dir = if is_shot { PathBuf::new() } else { work_dir.clone() };

    // --shot 只准連本機假後端（紅線：測試不碰真實 relay）
    if shot.is_some() {
        // 看環境變數指的後台網址（沒有金鑰、模擬新電腦的截圖也要擋住真實後台）
        let u = identity::base_url(crate::envc::get("ASN_RELAY_URL"));
        let ok = u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost");
        if !ok {
            elog!("--shot 只能搭配指向本機假後端的 ASN_RELAY_URL（http://127.0.0.1…）");
            std::process::exit(5);
        }
    }

    // 資料資料夾：Windows 是 %APPDATA%\tw.yooliang.asn（舊識別資料夾的內容首次啟動時複製過來，見 datadir.rs）
    let data_dir = crate::envc::get_os("ASN_DATA").map(PathBuf::from).unwrap_or_else(|| datadir::startup(&work_dir, shot.is_some()));
    settings::init(settings::Roots { data: data_dir.clone(), home: identity::relay_home(), work: (!work_dir.as_os_str().is_empty()).then(|| work_dir.clone()) });
    settings::atomic::sweep_stale_in_background([Some(data_dir.clone()), Some(identity::relay_home()), (!work_dir.as_os_str().is_empty()).then(|| work_dir.clone())].into_iter().flatten().collect()); // #2171 清崩潰殘留的暫存檔（背景）
    // 新裝電腦的預設值（#1617）：要在任何東西寫進 data_dir／work_dir 之前判斷（之後它們就不是空的了）。
    // 截圖模式與 ASN_DATA 覆蓋（開發、測試用，不是真的安裝）不跑；沒有節點時 work_dir 是空路徑，當作沒有
    #[cfg(all(desktop, feature = "gui"))]
    if !is_shot && crate::envc::get_os("ASN_DATA").is_none() {
        let wd = (!work_dir.as_os_str().is_empty()).then_some(work_dir.as_path());
        let now = heartbeat::now_ms() as i64;
        // 家目錄的 ASN 資料夾也要看：沒有節點（wd 是 None）時，舊電腦的 ~/.asn 仍有東西
        let home = identity::relay_home();
        let others: Vec<&std::path::Path> = wd.into_iter().chain(std::iter::once(home.as_path())).collect();
        let o = first_run::run_at_startup(&data_dir, &others, first_run::documents_dir(), now);
        // 記錄要在決定之後才寫（ui.log 會讓 work_dir 變成非空）；以前就決定過的不再記
        if let Some(line) = first_run::log_line(&o) {
            match wd {
                Some(w) => {
                    let _ = ui_log::append(w, &[format!("{} info [ASN] {line}", quota_core::iso_secs(now))]);
                }
                None => elog!("[ASN] {line}"),
            }
        }
    }
    // 手機：清掉上次當掉留下的金鑰檔／登入資料換檔暫存檔（只認那兩種檔的暫存檔名）
    #[cfg(target_os = "android")]
    {
        let n = secret_file::cleanup_leftover_tmp(&identity::relay_home(), &data_dir);
        if n > 0 {
            elog!("[ASN] 清掉 {n} 個上次沒寫完的暫存檔");
        }
    }

    let relay_obj = base.map(|(url, key)| {
        let name = read_settings_name(&data_dir).unwrap_or_else(|| default_window_name_for(&node, &account::computer_name(|k| std::env::var(k).ok())));
        let r = Relay::new(url, key, node.clone(), name);
        r.set_old_names(names::prune(&names::read_old_names(&data_dir), &r.window_name(), heartbeat::now_ms()));
        Arc::new(r)
    });

    // 自己重開的新程序（--after-pid <舊 pid>）：先等舊的結束再做同名檢查，不然舊的心跳還新鮮會被判成同名已在跑（#581 審）
    #[cfg(desktop)]
    if let Some(old) = ui_log::after_pid(&args) {
        // 10 秒等不到再多等 110 秒（#2204）；還是等不到就由下面的同名檢查擋下新的（舊的仍在跑，不會兩邊都沒）
        ui_log::settle_after_pid(old, ui_log::AFTER_PID_WAIT, ui_log::AFTER_PID_EXTRA_WAIT, heartbeat::pid_alive, heartbeat::is_asn_process, |l| ui_log::log_info(&exit_log_dir, l));
    }

    // 同一個視窗名只留一個 ASN（另一個還活著就退出，同 recv.mjs 的 exit 3）。
    // 這個新開的是被邀請連結叫起來的（asn://invite/<碼>）：先把碼放進信箱檔，正在跑的那個 ASN 會取走並跳出「加入群組」
    if let Some(r) = &relay_obj {
        if let Some(h) = heartbeat::other_instance(&work_dir, &r.window_name(), std::process::id()) {
            let args: Vec<String> = std::env::args().skip(1).collect();
            if let Some(code) = invite_link::invite_code_from_args(&args) {
                let _ = invite_link::drop_in_inbox(&work_dir, &code);
            }
            elog!("視窗「{}」已經有一個 ASN 在跑（pid {}）", r.window_name(), h.pid);
            #[cfg(desktop)]
            ui_log::log_exit(&exit_log_dir, &format!("同一個視窗名已經有 ASN 在跑（pid {}），這個不開", h.pid));
            std::process::exit(3);
        }
    }

    // 意外關閉自動重開（todo-next-191 B1）：開起來就清掉「正常結束」記號、每分鐘更新心跳給守護看。
    // 放在「同一個視窗名只留一個」之後：被擋下的那個不能蓋掉正在跑的那個的心跳。截圖模式不碰
    #[cfg(desktop)]
    if !is_shot {
        if let Some(gd) = guard::guard_dir() {
            if std::fs::create_dir_all(&gd).is_ok() {
                guard::note_start(&gd, std::process::id(), heartbeat::now_ms());
                let spawned = std::thread::Builder::new().name("asn-guard-alive".into()).spawn(move || {
                    // 有勾、排程卻不在（手動覆蓋安裝時被舊版的解除安裝刪掉）：照設定重建（呼叫 schtasks，所以放在背景執行緒）
                    guard::restore_from_intent();
                    loop {
                        std::thread::sleep(std::time::Duration::from_millis(guard::ALIVE_EVERY_MS));
                        guard::touch_alive(&gd, std::process::id(), heartbeat::now_ms());
                    }
                });
                if let Err(e) = spawned {
                    elog!("自動重開的心跳開不了（不影響啟動）：{e}");
                }
            }
        }
    }

    #[cfg(desktop)]
    let term_data_dir = data_dir.clone();
    // 自帶終端的服務：畫面命令（State）與開新夥伴（經 pi）、名單切前後景（全域）用同一份對照表（#475）
    // #2498 H2：重開認回時要把視窗現名換成 ASN 用的名字，換算查「這段對話最後一個合規名」，要先告訴終端服務 known-partners.json 在哪
    #[cfg(desktop)]
    launch::term::set_known_file(work_dir.join(bridge::known::KNOWN_FILE));
    #[cfg(desktop)]
    let terms = Arc::new(launch::term::live(&term_data_dir, &work_dir));
    #[cfg(desktop)]
    launch::term::set_global(terms.clone());
    #[cfg(desktop)]
    launch::term::start_background_partner_watch(terms.clone());
    #[cfg(desktop)]
    self_windows::prune(&self_windows::dir_in(&identity::relay_home()), &heartbeat::process_started_ms);
    #[cfg(desktop)]
    launch::term::screen_watch_set_user_off(bridge::read_settings(&data_dir).screen_watch_off);
    #[cfg(desktop)]
    perm_remote::set_user_off(bridge::read_settings(&data_dir).perm_phone_off);
    #[cfg(desktop)]
    launch::term::start_screen_watch(terms.clone(), &work_dir);
    #[cfg(desktop)]
    launch::term::set_ui_log_dir(&work_dir);
    #[cfg(desktop)]
    launch::pretrust::set_log_dir(&work_dir);
    #[cfg(desktop)]
    login_watch::set_log_dir(&work_dir);
    #[cfg(desktop)]
    claude_login::set_log_dir(&work_dir);
    #[cfg(windows)]
    auth::set_dpapi_log_dir(&exit_log_dir);
    // 共用終端服務（mux）掛掉要有人知道：偵測、通知、接回（#596 第 4 項）。沒開 mux 模式時什麼都不做
    #[cfg(desktop)]
    launch::mux_watch::start(terms.clone(), &work_dir, &term_data_dir);
    // 重開 ASN 後認回還開著的看畫面視窗（#2309）；背景執行，不擋啟動
    #[cfg(desktop)]
    launch::term::start_viewer_adopt(terms.clone());
    // 重開後終端服務一時沒回應而暫存的夥伴列：背景定期重試接回，前台／後台鈕才會恢復（#2424）
    #[cfg(desktop)]
    launch::term::start_reclaim_retry(terms.clone());
    // 電腦重開後自動接回夥伴（#767）：要在內建橋更新開機時間之前看存檔，所以放在橋啟動之前
    #[cfg(desktop)]
    if !is_shot && relay_obj.is_some() {
        launch::auto_resume::start(&work_dir, &term_data_dir);
    }
    let frame_data_dir = data_dir.clone();
    let bridge_data_dir = data_dir.clone();
    let auto_acct_dir = data_dir.clone();
    #[cfg_attr(not(desktop), allow(unused_mut))]
    let mut auth_state = auth::AuthState::new(auth::default_store(&data_dir));
    // 清掉登入時記一行並發事件（電腦與手機同一個組合；以前只有電腦記，手機清掉登入一個字都不留，#1764）
    {
        let emit: Box<dyn Fn() + Send + Sync> = Box::new(emit_auth_lost);
        #[cfg(desktop)]
        let log = ui_log::signout_logger(exit_log_dir.clone());
        #[cfg(not(desktop))]
        let log = auth_notice::file_signout_logger(if shot.is_some() { PathBuf::new() } else { work_dir.clone() });
        auth_state.on_signout = Some(auth_notice::signout_hook(log, emit));
        // 沒清掉登入、但值得留一行的事（不確定的錯誤、存檔失敗與重試）；連續好幾次不確定的錯誤時發同一個事件，畫面提示重新登入（#1764 B）
        auth_state.on_note = Some(auth_notice::note_logger(if shot.is_some() { PathBuf::new() } else { work_dir.clone() }));
        auth_state.on_trouble = Some(Box::new(emit_auth_lost));
        // 拿不到簽章憑證的原因也記進同一個 ui.log
        auth_notice::set_log_dir(&if shot.is_some() { PathBuf::new() } else { work_dir.clone() });
    }
    // 端到端測試用：--shot 模式下假裝已登入（只連本機假後端；正式執行沒有這條路）
    if shot.is_some() {
        if let Some(email) = crate::flags::test_var("ASN_SHOT_LOGIN") {
            if !email.trim().is_empty() {
                auth_state.seed_shot_session(email.trim());
            }
        }
    }
    let (now_wake, now_wake_rx) = std::sync::mpsc::channel::<()>();
    #[cfg(desktop)]
    let now_wake_rx = std::sync::Mutex::new(Some(now_wake_rx));
    #[cfg(not(desktop))]
    drop(now_wake_rx);   // 手機版不讀系統媒體，沒有聽歌輪詢
    let state = App { relay: relay_obj.clone(), init_error, node: node.clone(), work_dir: work_dir.clone(), data_dir, shot, now_wake };
    let anon_url = relay_obj.as_ref().zip(anon).and_then(|(r, a)| bell::ws_url(r.base(), &a));
    if let Some(r) = &relay_obj {
        r.set_owner_dir(work_dir.clone());
        // 5xx 的回應內容寫進 ui.log（#1778）。ui_log 只有電腦版有；手機只印 stderr
        #[cfg(all(desktop, feature = "gui"))]
        {
            let wd = work_dir.clone();
            r.set_log_sink(Arc::new(move |line: &str| {
                let _ = ui_log::append(&wd, &[format!("{} info {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
            }));
        }
    }
    #[cfg(desktop)]
    let bridge_mgr = bridge::Manager::new(relay_obj.clone(), anon_url.clone(), node.clone(), work_dir.clone(), bridge_data_dir);
    // 讀畫面監看與找視窗用同一份名字對照表（只讀；#2498 H4a）
    #[cfg(desktop)]
    launch::term::set_shared_names(bridge_mgr.names());
    #[cfg(not(desktop))]
    drop(bridge_data_dir);

    let builder = tauri::Builder::default().manage(state).manage(auth_state).manage(InviteInbox::default()).plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_deep_link::init());
    // 電腦版專屬的狀態與外掛（多視窗、系統匣、截圖、自動更新、內建橋、密碼小幫手）
    #[cfg(desktop)]
    let builder = builder
        .manage(wins::Slots::default())
        .manage(wins::Painted::default())
        .manage(Arc::new(TermViews::default()))
        .manage(Arc::new(BeingViewed::default()))
        .manage(Arc::new(view_remote::RemoteViews::default()))
        .manage(Arc::new(RemoteInputs::default()))
        .manage(ViewNet(anon_url.clone()))
        .manage(wins::Frame::default())
        .manage(tray::CloseToTray::default())
        .manage(tray::TrayFailed::default())
        .manage(shot::ShotState::default())
        .manage(updater::Pending::default())
        .manage(SaveDir::default())
        .manage(bridge_mgr)
        .manage(terms)
        .manage(Arc::new(askpass::dialog::DialogState::default()))
        .plugin(tauri_plugin_updater::Builder::new().build());
    // 手機看電腦的終端（看、打字）：進行中的觀看、開著的打字與即時頻道網址
    #[cfg(all(not(desktop), feature = "gui"))]
    let builder = builder.manage(Arc::new(view_remote::RemoteViews::default())).manage(Arc::new(view_d_input::RemoteInputs::default())).manage(ViewNet(anon_url.clone()));
    // 安卓版專屬：開系統瀏覽器（登入、點連結）
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            term_view_cmds::term_view_open, term_view_cmds::term_view_close, term_view_cmds::term_view_input, term_view_cmds::term_view_active, term_view_cmds::term_view_available, term_view_cmds::term_view_state, term_view_cmds::term_view_history, term_view_cmds::term_view_set, view_backend::device_known_list, view_backend::device_known_forget, view_backend::device_rename, settings_cmds::device_name_align, view_backend::device_known_login_ok, view_backend::device_own_fingerprint, view_backend::device_own_fingerprint_qr, fp_show::fp_show_cancel, view_poller::term_viewed_stop, view_poller::term_view_remote_available, view_poller::term_view_remote_start, view_poller::term_view_remote_input, view_poller::term_view_remote_set, view_poller::term_view_remote_stop, self_windows::self_window_default, self_windows::self_window_register, settings_cmds::bridge_set_term_server, settings_cmds::bridge_retry_term_fetch, startup_info, settings_cmds::bridge_retry_roster, settings_cmds::bridge_retry_sys_alert, settings_cmds::bridge_retry_partner_sync, settings_cmds::bridge_remove_keyless, relay_cmds::relay_list, relay_cmds::relay_inbox, relay_cmds::relay_ack, relay_ui_cmds::relay_send, relay_ui_cmds::relay_chat_history, relay_ui_cmds::relay_read_sync, relay_ui_cmds::relay_partner_list, relay_ui_cmds::relay_device_replace_candidates, relay_ui_cmds::relay_device_replace, relay_ui_cmds::relay_device_replace_dismiss, relay_ui_cmds::relay_partner_succeed, relay_ui_cmds::relay_partner_op, relay_ui_cmds::relay_partner_ops, relay_ui_cmds::relay_partner_archive, relay_ui_cmds::relay_sent_status, relay_ui_cmds::relay_send_attachment, relay_ui_cmds::relay_attachment_fetch, relay_ui_cmds::relay_attachment_save, relay_ui_cmds::relay_attachment_reveal, relay_ui_cmds::relay_avatar, relay_ui_cmds::relay_partner_avatar, relay_ui_cmds::relay_set_avatar, relay_cmds::relay_rooms, relay_cmds::relay_group, relay_cmds::relay_room_read, relay_cmds::relay_room_post, relay_cmds::invite_pending, relay_cmds::relay_launch, relay_cmds::relay_launchers, partner_cmds::partner_launch_local, partner_cmds::local_windows, partner_cmds::task_manager_list, partner_cmds::launch_cwd_candidates, partner_cmds::launch_cwd_browse, term_cmds::launch_cwd_remove, partner_cmds::partner_console_query, partner_cmds::partner_console_set, partner_cmds::model_switch_query, partner_cmds::model_switch_run, partner_cmds::subagents_query, partner_cmds::tasks_query, partner_cmds::launch_prefs_get, system_cmds::launch_prefs_set, partner_cmds::pi_setup_status, partner_cmds::pi_setup_install, partner_cmds::pi_setup_remove, partner_cmds::pi_models, partner_cmds::agent_models, partner_cmds::pi_providers, partner_cmds::term_start, partner_cmds::term_send, partner_cmds::term_read, term_cmds::term_list, term_cmds::auto_resume_status, term_cmds::partner_notices, term_cmds::partner_notices_active, term_cmds::partner_permission_prompt, term_cmds::partner_permission_answer, term_cmds::partner_permission_choose, term_cmds::term_env_notice, term_cmds::term_stop, term_cmds::term_status, term_cmds::term_rename, term_cmds::term_answer, term_cmds::term_remote_offer_send, term_cmds::term_remote_withdraw, term_cmds::term_remote_offer_answer, term_cmds::term_remote_pending, term_cmds::term_adopt_candidates, term_cmds::term_adopt, term_cmds::term_adopt_unlock, system_cmds::relay_log_paths, system_cmds::ui_log, system_cmds::open_machine_log_dir, system_cmds::open_ui_log, system_cmds::log_report_preview, system_cmds::log_report_send, system_cmds::shot_frontend_log, system_cmds::open_url, system_cmds::open_link, ads::ads_fetch, settings_cmds::set_presence, settings_cmds::set_foreground, settings_cmds::set_now_playing, settings_cmds::bridge_status, settings_cmds::bridge_set_enabled, settings_cmds::bridge_set_remote_launch, settings_cmds::bridge_set_auto_resume, settings_cmds::bridge_set_screen_watch, settings_cmds::bridge_set_perm_phone, settings_cmds::bridge_set_mobile_view, settings_cmds::bridge_set_remote_input, settings_cmds::bridge_set_unaddressed_to, settings_cmds::bridge_set_compact_handoff, settings_cmds::compact_handoff_request, bridge_takeover, settings_cmds::cli_info, askpass::dialog::askpass_info, askpass::dialog::askpass_answer, askpass::dialog::askpass_helper_info, settings_cmds::store_load, settings_cmds::store_save, settings_cmds::settings_patch, settings_cmds::report_send, settings_cmds::report_get, settings_cmds::quit_app, partner_cmds::partner_repo, partner_cmds::task_manager_restart_asn, partner_cmds::task_manager_restart_mux,
            shot::shot_begin, shot::shot_image, shot::shot_ready, shot::shot_focus, shot::shot_pick, shot::shot_cancel, shot::shot_supported,
            claude_accounts::claude_accounts_list, claude_accounts::claude_account_current, claude_accounts::claude_account_save, claude_accounts::claude_account_switch, claude_accounts::claude_account_delete, claude_accounts::claude_account_undo, claude_mod::claude_mod_report, claude_mod::claude_mod_check, claude_quota::claude_quota_state,
            codex_accounts::codex_account_current, grok_accounts::grok_accounts_list, grok_accounts::grok_account_current, grok_accounts::grok_account_switch, usage::usage_summary,
            quota_cmds::quota_readers_get, quota_cmds::quota_readers_set, quota_cmds::quota_minimax_add, quota_cmds::quota_minimax_remove, quota_cmds::quota_share_create, quota_cmds::quota_share_revoke,
            relay_cmds::acct_remote_report, quota_cmds::acct_remote_list, quota_cmds::acct_roster, quota_cmds::acct_remote_request, quota_cmds::acct_remote_status, quota_cmds::acct_remote_pending, quota_cmds::acct_remote_apply, quota_cmds::acct_remote_decline, quota_cmds::acct_remote_allow_get, quota_cmds::acct_remote_allow_set, quota_cmds::agent_setup_remote_allow_get, remote_setup::claude_login_failed, quota_cmds::agent_setup_remote_allow_set, remote_setup::agent_setup_start, quota_cmds::agent_setup_plan, quota_cmds::agent_setup_cancel,
            settings_cmds::voice_cfg_get, settings_cmds::voice_cfg_set, tts::tts_voices, tts::tts_speak, stt::stt_status, stt::stt_install, stt::stt_transcribe,
            agent_tools::ai_cli_detect, agent_tools::ai_cli_status, agent_tools::ai_cli_install, agent_tools::ai_cli_login, stt::stt_cancel,
            wins::open_chat, wins::open_panel, wins::close_panels, wins::chat_visible, wins::close_chats, wins::open_windows, wins::main_visible, wins::show_main, wins::main_layout, wins::shake, wins::show_toast, wins::toast_painted, wins::toast_click, wins::setup_progress_snapshot, wins::win_ctl, wins::frame_native, wins::set_frame, wins::take_shot, system_cmds::capture_ui_ready,
            account::auth_status, account::last_login_set_avatar, account::auth_login, account::auth_cancel, account::auth_logout, account::auth_account_info, account::auth_account_name_set, account::auth_ai_wake_limit_get, account::auth_ai_wake_limit_set, account::auth_device_prefs_get, account::auth_device_prefs_set, account::auth_chat_pins_get, account::auth_chat_pins_set, account::auth_bind, account::auth_skip_login, account::update_remote_request, account::update_remote_status, account::setup_remote_request, account::setup_remote_status,
            cloud_invite::cloud_agent_create, cloud_invite::cloud_agent_list, cloud_invite::cloud_agent_revoke, cloud_invite::cloud_agent_rename, cloud_invite::cloud_agent_approve,
            site_releases::site_releases, tray::set_close_to_tray, tray::set_tray_unread, tray::tray_available, tray::autostart_supported, tray::autostart_get, tray::autostart_blocked, guard::guard_get, guard::guard_set, guard::guard_resume, tray::autostart_set, updater::update_check, updater::update_install,
        ]);
    // 手機只開放單欄名單與對話需要的指令；電腦端的指令（開視窗、橋、用量……）手機上根本不存在
    #[cfg(not(desktop))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        startup_info, relay_cmds::relay_list, relay_cmds::relay_inbox, relay_cmds::relay_ack, relay_cmds::relay_rooms, relay_cmds::relay_group, relay_cmds::invite_pending, relay_ui_cmds::relay_send, relay_ui_cmds::relay_chat_history, relay_ui_cmds::relay_read_sync, relay_ui_cmds::relay_sent_status, relay_ui_cmds::relay_send_attachment, relay_ui_cmds::relay_attachment_fetch, relay_ui_cmds::relay_avatar, relay_ui_cmds::relay_partner_avatar, relay_ui_cmds::relay_set_avatar,
        settings_cmds::set_presence, settings_cmds::set_foreground, settings_cmds::device_name_align, settings_cmds::store_load, settings_cmds::store_save, settings_cmds::settings_patch, settings_cmds::report_send, settings_cmds::report_get, settings_cmds::quit_app, system_cmds::capture_ui_ready, system_cmds::shot_frontend_log, system_cmds::ui_log, system_cmds::log_report_preview, system_cmds::log_report_send, system_cmds::open_link,
        account::auth_status, account::last_login_set_avatar, account::auth_login, account::auth_cancel, account::auth_logout, account::auth_account_info, account::auth_account_name_set, account::auth_ai_wake_limit_get, account::auth_ai_wake_limit_set, account::auth_device_prefs_get, account::auth_device_prefs_set, account::auth_chat_pins_get, account::auth_chat_pins_set, account::auth_bind,
        account::setup_remote_request, account::setup_remote_status, account::setup_device_request, account::setup_device_fetch, account::setup_device_cancel,
        cloud_invite::cloud_agent_create, cloud_invite::cloud_agent_list, cloud_invite::cloud_agent_revoke, cloud_invite::cloud_agent_rename, cloud_invite::cloud_agent_approve,
        site_releases::site_releases, android::relay_attachment_save, android::android_update_check, android::android_update_download, android::android_launchers, android::android_push_register, android::android_push_unregister, android::android_launch, android::android_partner_op, android::android_partner_ops, android::android_partner_archive, android::android_acct_list, android::android_acct_roster, android::android_acct_switch, android::android_acct_status, android::term_view_remote_available, android::term_view_remote_start, android::term_view_remote_input, android::term_view_remote_set, android::term_view_remote_stop, android::android_known_list, android::android_known_challenge, android::android_known_answer, android::android_known_token, android::android_known_scan_confirm, android::android_known_confirm, android::android_known_forget, android::android_known_rename, android::android_term_req_list, android::android_term_req_decide, android::android_perm_req_list, android::android_perm_req_decide, android::android_fp_show_request, android::android_fp_show_status, android::android_fp_show_end, android::android_secret_pending, android::android_secret_reply, android::android_room_read, android::android_room_post, relay_ui_cmds::relay_partner_list, relay_ui_cmds::relay_device_replace_candidates, relay_ui_cmds::relay_device_replace, relay_ui_cmds::relay_device_replace_dismiss, relay_ui_cmds::relay_partner_succeed,
    ]);
    let builder = builder
        .setup(move |app| {
            let handle = app.handle().clone();
            let _ = AUTH_APP.set(handle.clone());   // 清掉登入時發事件用
            // 邀請連結一鍵開啟：asn://invite/<碼>（電腦）、https://asnmessenger.web.app/i/<碼>（安卓 App Links）。
            // 三個來源：這次啟動的連結（冷啟動）、執行中收到的連結（外掛事件）、第二個 ASN 轉交的信箱檔。碼一律先過格式檢查才交給畫面
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let dl = handle.deep_link();
                let mut first: Vec<String> = dl.get_current().ok().flatten().map(|v| v.iter().map(|u| u.to_string()).collect()).unwrap_or_default();
                first.extend(std::env::args().skip(1));
                if let Some(code) = invite_link::invite_code_from_args(&first) {
                    deliver_invite(&handle, code);
                }
                let h = handle.clone();
                dl.on_open_url(move |ev| {
                    let urls: Vec<String> = ev.urls().iter().map(|u| u.to_string()).collect();
                    if let Some(code) = invite_link::invite_code_from_args(&urls) {
                        deliver_invite(&h, code);
                    }
                });
                // 沒經過安裝程式（開發、綠色版）也讓 asn:// 指到這個程式；失敗不影響其他功能。
                // 截圖模式（--shot，測試、CI）不登記：它會改真實使用者的登錄檔，把 asn:// 指到測試用的執行檔
                #[cfg(any(windows, target_os = "linux"))]
                if !is_shot {
                    let _ = dl.register("asn");
                }
            }
            #[cfg(desktop)]
            if handle.state::<App>().shot.is_none() {
                let h = handle.clone();
                let dir = handle.state::<App>().work_dir.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                        if let Some(code) = invite_link::take_from_inbox(&dir) {
                            deliver_invite(&h, code);
                        }
                    }
                });
            }
            #[cfg(desktop)]
            {
            // 視窗外框設定存在前端的 asn-me.json；沒有或壞掉就是自訂外框
            // 兩個欄位一次唯讀讀完（不搬檔、不寫檔）
            let me_flags = settings::me_flags(&frame_data_dir);
            wins::init_frame(&handle, me_flags.native_frame);
            // 關閉行為同樣讀 asn-me.json 的 closeTo；系統匣圖示永遠建立（左鍵叫回、右鍵開啟／結束）
            tray::init(&handle, me_flags.close_to_tray);
            tray::build(&handle);
            // 畫面端（名單視窗）超過 5 分鐘沒收信（開機自啟縮在系統匣、畫面沒在跑）：Rust 代收寄給本機 ASN 視窗的信並 ack，
            // 存進代收區等畫面下次收信時交給它；匣圖示提示框顯示未讀數，並通知畫面（開著時立刻補收）。--shot 截圖模式不動
            if handle.state::<App>().shot.is_none() {
                let h = handle.clone();
                let every = std::time::Duration::from_millis(env_ms("ASN_WINDOW_FALLBACK_MS", 30_000));
                let stale = env_ms("ASN_WINDOW_STALE_MS", relay::UI_STALE_MS);
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(every).await;
                        let Some(r) = h.state::<App>().relay.clone() else { return };
                        match r.fallback_tick(heartbeat::now_ms(), stale).await {
                            Ok(n) if n > 0 => {
                                elog!("window fallback: took {n} mail(s) for ASN window, spool={}", r.spool_len());
                                tray::set_tray_unread(h.clone(), r.spool_len() as u32);
                                let _ = h.emit("window-spool", r.spool_len());
                            }
                            Ok(_) => {}
                            Err(e) => elog!("window fallback failed: {e}"),
                        }
                    }
                });
            }
            // Claude 帳號自動加入／回存：啟動後 15 秒起每 60 秒一次（asn-me.json 的 autoAddClaude 開著才動，預設開）；--shot 截圖模式不動
            if handle.state::<App>().shot.is_none() {
                let h = handle.clone();
                let every = std::time::Duration::from_millis(env_ms("ASN_CLAUDE_AUTO_MS", 60_000));
                tauri::async_runtime::spawn(claude_accounts::auto_loop(auto_acct_dir.clone(), std::time::Duration::from_secs(15), every, move |o| {
                    let _ = h.emit("claude-account-auto", o);
                }));
            }
            // Grok 帳號自動加入／回存：啟動後 20 秒起每 60 秒一次（沒登入 Grok 就什麼都不動）；--shot 截圖模式不動
            if handle.state::<App>().shot.is_none() {
                let h = handle.clone();
                let every = std::time::Duration::from_millis(env_ms("ASN_GROK_AUTO_MS", 60_000));
                tauri::async_runtime::spawn(grok_accounts::auto_loop(std::time::Duration::from_secs(20), every, move |o| {
                    let _ = h.emit("grok-account-auto", o);
                }));
            }
            // pi 與 ASN 互通（#240 方案 A）預設開啟：啟動後 20 秒，第一次偵測到 pi 且還沒裝就自動安裝；使用者在設定關掉後不再裝回；--shot 截圖模式不動
            if handle.state::<App>().shot.is_none() {
                tauri::async_runtime::spawn(async {
                    tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                    match tauri::async_runtime::spawn_blocking(launch::pi_setup::auto_install_real).await {
                        Ok(Some(Ok(_))) => elog!("pi 與 ASN 互通：已自動安裝擴充"),
                        Ok(Some(Err(e))) => elog!("pi 與 ASN 互通：自動安裝沒成功：{e}"),
                        _ => {}
                    }
                });
            }
            // Claude Code 外掛：啟動後 5 秒在背景安裝一次（找不到 claude 就略過；有標記檔就不再碰；--shot 截圖模式不動）
            if handle.state::<App>().shot.is_none() {
                let h = handle.clone();
                let dir = auto_acct_dir.clone();
                claude_mod::set_report(Some(serde_json::json!({ "state": "checking" })));   // 設定頁與內建收發室下一輪名單回報都讀這份
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    let out = tauri::async_runtime::spawn_blocking(move || claude_mod::run_real(&dir)).await.unwrap_or_else(|_| claude_mod::Outcome::Failed("背景工作中斷".into()));
                    let rep = out.report();
                    claude_mod::set_report(Some(rep.clone()));
                    let _ = h.emit("claude-mod-status", rep);
                });
            }
            // 開機自動啟動帶 --background：只常駐系統匣，不跳出名單（系統匣建失敗就照常顯示）
            if background && !handle.state::<tray::TrayFailed>().0.load(std::sync::atomic::Ordering::Relaxed) {
                if let Some(w) = handle.get_webview_window("list") {
                    let _ = w.hide();
                }
            }
            }
            // 已登入且這台有節點金鑰：每次啟動在背景綁一次到帳號（舊租戶還沒被認領時會失敗，不擋使用，下次啟動再試）
            if relay_obj.is_some() && handle.state::<auth::AuthState>().status().signed_in {
                let h = handle.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    let _ = account::bind_this(&h.state::<App>(), &h.state::<auth::AuthState>()).await;
                });
            }
            // 手機換一把新的節點金鑰（只有安卓；背景、不擋啟動；成功後直接換上，不必重啟。見 node_rotate.rs）
            #[cfg(target_os = "android")]
            if let Some(r) = handle.state::<App>().relay.clone() {
                let node = handle.state::<App>().node.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    node_rotate::run_live(r, identity::relay_home(), node).await;
                });
            }
            #[cfg(desktop)]
            {
            // 密碼小幫手的管道（git／ssh 的 askpass 請 ASN 跳窗收密碼）：--shot 截圖模式不啟動
            if handle.state::<App>().shot.is_none() {
                askpass::dialog::start(&handle);
            }
            // 內建收發室橋：設定打開才啟動（預設關）；--shot 截圖模式不啟動
            if handle.state::<App>().shot.is_none() {
                handle.state::<bridge::Manager>().start_if_enabled();
                // 啟動時舊版收發室橋在跑而讓步的話，舊橋一退出就自動接手（設定仍開著）
                let h2 = handle.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                        h2.state::<bridge::Manager>().poll_handoff();
                    }
                });
            }
            // 正在聽的歌：輪詢執行緒常駐，但開關預設關（前端交來開才讀）；--shot 截圖模式不啟動
            if let (Some(r), Some(rx)) = (relay_obj.clone(), now_wake_rx.lock().unwrap().take()) {
                if handle.state::<App>().shot.is_none() {
                    let h = handle.clone();
                    let r6 = r.clone();
                    nowplaying::spawn_poller(r.now_playing.clone(), rx, move |v| {
                        r6.presence_wake.notify_one();
                        let _ = h.emit("asn:now-playing", v);
                    });
                }
            }
            }
            if let Some(r) = relay_obj.clone() {
                // 心跳：每 30 秒寫一次（格式同 self-recv.mjs），pid 用本程式
                let wd = work_dir.clone();
                let r2 = r.clone();
                // 啟動時把視窗名同步成這台設備的顯示名（別台設備的前台依設備分組時顯示它）
                let r3 = r.clone();
                tauri::async_runtime::spawn(async move { r3.sync_device_name().await });
                // 手機也上傳設備公鑰（電腦版在下面的終端輪詢那段啟動）
                #[cfg(not(desktop))]
                start_device_key_publish(r.clone(), handle.state::<App>().data_dir.clone());
                // 帳號回報：啟動後 5 秒起每 5 分鐘一次，停在登入畫面也照跑（用節點金鑰，不用本人登入）；--shot 截圖模式不動
                #[cfg(desktop)]
                if handle.state::<App>().shot.is_none() {
                    let (r6, wd6) = (r.clone(), work_dir.clone());
                    let every = std::time::Duration::from_secs(300);
                    tauri::async_runtime::spawn(acct_remote::report_loop(std::time::Duration::from_secs(5), every, move || report_accounts(r6.clone(), wd6.clone())));
                }
                // 這台實際登入的 Claude 帳號：盯著 .claude.json 的變化（不輪詢），帳號一換就立刻回報、立刻重查額度（#1880）
                #[cfg(desktop)]
                if handle.state::<App>().shot.is_none() {
                    claude_login::spawn_watch(claude_accounts::claude_home());
                }
                // Claude 額度：直接查這台目前登入的帳號（每 10 分鐘一次、切換後立刻一次）；先把舊版接在狀態列上的額度串接還原
                #[cfg(desktop)]
                if handle.state::<App>().shot.is_none() {
                    let wd8 = work_dir.clone();
                    let log8 = move |line: String| {
                        let _ = ui_log::append(&wd8, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
                    };
                    tauri::async_runtime::spawn(async move {
                        if let Some(line) = tauri::async_runtime::spawn_blocking(statusline_restore::restore_on_start).await.ok().flatten() {
                            log8(line);
                        }
                        claude_quota::run_loop(claude_accounts::claude_home(), log8).await
                    });
                }
                // 額度讀取器：全部預設關閉；關著時不連網、不執行任何程式
                #[cfg(desktop)]
                if handle.state::<App>().shot.is_none() {
                    let wd7 = work_dir.clone();
                    tauri::async_runtime::spawn(quota_readers::run_loop(identity::home_dir(), grok_accounts::grok_home(), launch::term::free_memory_bytes, move |line| {
                        let _ = ui_log::append(&wd7, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
                    }));
                }
                // 在線狀態與版本：啟動後（等前端把狀態交過來）與每 60 秒回報一次；前端改狀態會叫醒立刻回報。
                // 後台還沒部署（404／400）就停止，直到下次啟動；--shot 模式連的是本機假後端。
                let r4 = r.clone();
                let up_handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let every = std::time::Duration::from_millis(env_ms("ASN_PRESENCE_MS", 60_000));
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    while r4.report_presence(env!("CARGO_PKG_VERSION"), std::time::Duration::from_secs(10)).await {
                        // 本人在別台按了「更新」：用內建更新器自己下載、驗簽、安裝、重開（失敗回報原因）。手機版沒有內建更新器（走應用程式商店）
                        #[cfg(desktop)]
                        if r4.take_update_request() {
                            let (h, r5) = (up_handle.clone(), r4.clone());
                            tauri::async_runtime::spawn(async move {
                                match updater::run_remote(&h).await {
                                    Ok(updater::Remote::Latest) => r5.report_update_result(true, "已是最新版").await,
                                    Ok(_) => {}
                                    Err(e) => r5.report_update_result(false, &e).await,
                                }
                            });
                        }
                        // 本人在手機上要這台安裝並登入 Claude Code：本機三道把關（開關、已登入、同一個人）過了才做
                        #[cfg(desktop)]
                        if let Some(ask) = r4.take_setup_request() {
                            tauri::async_runtime::spawn(run_remote_setup(up_handle.clone(), r4.clone(), ask));
                        }
                        tokio::select! {
                            _ = tokio::time::sleep(every) => {}
                            _ = r4.presence_wake.notified() => {}
                        }
                    }
                });
                let mut last: Vec<String> = vec![];
                tauri::async_runtime::spawn(async move {
                    loop {
                        // 現用名與還沒過期的舊名各寫一份心跳；掉出清單的清掉
                        let names = r2.active_names();
                        for gone in last.iter().filter(|n| !names.contains(n)) {
                            heartbeat::clear_heartbeat(&wd, gone, std::process::id());
                        }
                        for n in &names {
                            if let Err(e) = heartbeat::write_heartbeat(&wd, n, std::process::id(), heartbeat::now_ms()) {
                                elog!("heartbeat failed: {e}");
                            }
                        }
                        last = names;
                        tokio::time::sleep(std::time::Duration::from_millis(heartbeat::heartbeat_ms())).await;
                    }
                });
                // 遠端密碼請求（#26 第二期）的確認端：門鈴響或每 60 秒保底查一次待確認；沒登入就不打後台。--shot 截圖模式不啟動
                #[cfg(desktop)]
                let secret_wake = if handle.state::<App>().shot.is_none() { Some(secret_remote::desktop::start(&handle, r.clone())) } else { None };
                #[cfg(desktop)]
                let (term_wake, view_notify, perm_notify, fp_notify) = if handle.state::<App>().shot.is_none() {
                    let w = Arc::new(tokio::sync::Notify::new());
                    let vw = Arc::new(tokio::sync::Notify::new());
                    let pw = Arc::new(tokio::sync::Notify::new());
                    let fw = Arc::new(tokio::sync::Notify::new());
                    // 手機要核對這台的指紋（#1863）：門鈴叫醒才領取，領到就跳出 QR Code 視窗
                    fp_show::start(handle.clone(), r.clone(), fw.clone());
                    start_perm_remote_poller(handle.clone(), r.clone(), handle.state::<Arc<launch::term::LiveTerms>>().inner().clone(), handle.state::<App>().data_dir.clone(), pw.clone());
                    start_device_key_publish(r.clone(), handle.state::<App>().data_dir.clone());
                    start_view_poller(handle.clone(), r.clone(), handle.state::<Arc<launch::term::LiveTerms>>().inner().clone(), handle.state::<App>().data_dir.clone(), handle.state::<App>().node.clone(), vw.clone());
                    start_term_remote_poller(
                        handle.clone(),
                        r.clone(),
                        handle.state::<Arc<launch::term::LiveTerms>>().inner().clone(),
                        handle.state::<App>().data_dir.clone(),
                        w.clone(),
                    );
                    (Some(w), Some(vw), Some(pw), Some(fw))
                } else {
                    (None, None, None, None)
                };
                // 門鈴：有 anon 金鑰才開；一響就叫前端去拉信
                if let Some(url) = anon_url {
                    let h = handle.clone();
                    #[cfg(desktop)]
                    let term_wake_bell = term_wake.clone();
                    #[cfg(desktop)]
                    let view_wake_bell = view_notify.clone();
                    #[cfg(desktop)]
                    let perm_wake_bell = perm_notify.clone();
                    #[cfg(desktop)]
                    let fp_wake_bell = fp_notify.clone();
                    tauri::async_runtime::spawn(async move {
                        let topic = loop {
                            match r.api("whoami", None).await {
                                Ok(v) => match v.get("bell_topic").and_then(Value::as_str) {
                                    Some(t) => break t.to_string(),
                                    None => tokio::time::sleep(std::time::Duration::from_secs(10)).await,
                                },
                                Err(_) => tokio::time::sleep(std::time::Duration::from_secs(5)).await,
                            }
                        };
                        bell::run(url, topic, move |ring| {
                            // 依門鈴種類分流（bell::ring_actions）：沒有 kind 的舊門鈴照舊叫醒全部，回報門鈴只通知回報
                            for act in bell::ring_actions(ring) {
                                match act {
                                    bell::BellAction::EmitBell(kind) => {
                                        let _ = h.emit("relay-bell", serde_json::json!({ "kind": kind }));
                                    }
                                    bell::BellAction::EmitReport { kind, node } => {
                                        let _ = h.emit("relay-report-bell", serde_json::json!({ "kind": kind, "node": node }));
                                    }
                                    #[cfg(desktop)]
                                    bell::BellAction::WakeSecret => {
                                        if let Some(w) = &secret_wake {
                                            w.notify_one();
                                        }
                                    }
                                    #[cfg(desktop)]
                                    bell::BellAction::WakePerm => {
                                        if let Some(w) = &perm_wake_bell {
                                            w.notify_one();
                                        }
                                    }
                                    #[cfg(desktop)]
                                    bell::BellAction::WakeTerm => {
                                        if let Some(w) = &term_wake_bell {
                                            w.notify_one();
                                        }
                                    }
                                    #[cfg(desktop)]
                                    bell::BellAction::WakeView => {
                                        if let Some(w) = &view_wake_bell {
                                            w.notify_one();
                                        }
                                    }
                                    #[cfg(desktop)]
                                    bell::BellAction::WakeFpShow => {
                                        if let Some(w) = &fp_wake_bell {
                                            w.notify_one();
                                        }
                                    }
                                    #[cfg(not(desktop))]
                                    _ => {}
                                }
                            }
                        })
                        .await;
                    });
                }
            }
            Ok(())
        });
    #[cfg(desktop)]
    let builder = builder
        .on_window_event(|w, ev| {
            // 手機核對指紋的 QR Code 視窗被關掉（#1863）：交給領取迴圈判斷是不是本人關的（是就回報取消）
            if wins::is_fp_show_label(w.label()) {
                if let tauri::WindowEvent::Destroyed = ev {
                    wins::fp_show_destroyed(w.label());
                    fp_show::on_window_closed(&w.app_handle(), w.label());
                }
            }
            // 關掉名單視窗：設定「縮到系統匣」（預設）就只藏起來，程序與收信照常；設「結束程式」才真的結束
            if w.label() == "list" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                    let h = w.app_handle();
                    if tray::should_hide_on_close(&h.state::<tray::CloseToTray>(), &h.state::<tray::TrayFailed>()) {
                        api.prevent_close();
                        let _ = w.hide();
                    } else {
                        cleanup(h);
                        h.exit(0);
                    }
                }
            }
        });
    let app = builder
        .build(tauri::generate_context!())
        .expect("ASN 啟動失敗");

    app.run(move |h, ev| {
        if let tauri::RunEvent::Exit = ev {
            #[cfg(desktop)]
            ui_log::log_exit(&exit_log_dir, "正常結束");
            cleanup(h);
        }
    });
}

#[cfg(all(test, feature = "gui"))]
mod tests {
    #[test]
    fn 守門_紀錄只寫機器資料夾的_ui_log_不寫_data_dir() {
        let src = crate::settings::src_scan::module_source("lib.rs");
        let code = &crate::settings::src_scan::prod_source(&src);
        for bad in ["ui_log::append(&self.data_dir", "ui_log::append(&data_dir", "ui_log::append(&app.data_dir"] {
            assert!(!code.contains(bad), "紀錄要寫到 work_dir 的 ui.log：{bad}");
        }
    }

    #[test]
    fn 守門_截圖模式不登記_asn_協定_不改使用者的登錄檔() {
        let src = &crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("lib.rs"));
        let at = src.find("dl.register(\"asn\")").expect("有登記 asn:// 的地方");
        let before = &src[at.saturating_sub(120)..at];
        assert!(before.contains("if !is_shot"), "登記 asn:// 前要擋掉截圖模式：{before}");
    }

    use super::*;

    #[test]
    fn 訊息連結只准一般網址() {
        assert!(link_allowed("https://example.com/a?b=1&c=2#x") && link_allowed("http://example.org:8080/"));
        for bad in ["", "javascript:alert(1)", "data:text/html,<script>1</script>", "file:///C:/Windows/system32/calc.exe", "ftp://x.com/", "mailto:a@b.c",
                    "https://u:p@example.com/", "https://example.com/a b", "https://example.com/\n", "//example.com", "calc.exe", "\\\\server\\share"] {
            assert!(!link_allowed(bad), "{bad:?} 不該放行");
        }
        assert!(!link_allowed(&format!("https://example.com/{}", "a".repeat(2000))));
    }

    #[test]
    fn 視窗名規則與預設值() {
        assert_eq!(default_window_name("H"), "H-ASN");
        assert!(valid_window_name("家用-ASN"));
        assert!(!valid_window_name("") && !valid_window_name(" x") && !valid_window_name("a\nb") && !valid_window_name(&"字".repeat(61)));
    }

    #[test]
    fn 自動產生的節點代號辨識_舊電腦手動代號不受影響() {
        for id in ["t5-ab12cd34", "t12-00000000", "n1a2b3c4d"] {
            assert!(is_auto_node_id(id), "{id}");
        }
        for id in ["H", "w02", "cloud", "t5-ab12cd3", "t5-ab12cd345", "t-ab12cd34", "t5ab12cd34", "n1a2b3c4", "t5-AB12CD34", "n1a2b3c4g", "home-pc", ""] {
            assert!(!is_auto_node_id(id), "{id}");
        }
    }

    #[test]
    fn 視窗名預設值_新電腦用電腦名稱_不含節點代號() {
        assert_eq!(default_window_name_for("H", "PC-1"), "H-ASN", "手動代號照舊");
        assert_eq!(default_window_name_for("w02", "PC-1"), "w02-ASN");
        let n = default_window_name_for("t5-ab12cd34", "  擁有者的電腦\n");
        assert_eq!(n, "擁有者的電腦-ASN");
        assert!(!n.contains("ab12cd34") && !n.contains("t5"));
        assert!(valid_window_name(&n));
        // 電腦名稱太長或空白：視窗名仍合格
        let long = default_window_name_for("n1a2b3c4d", &"字".repeat(80));
        assert!(valid_window_name(&long) && long.chars().count() <= 40);
        assert_eq!(default_window_name_for("n1a2b3c4d", "  "), "我的電腦-ASN");
    }

    #[test]
    fn 設定檔讀寫_壞檔或不合格就當沒設() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read_settings_name(d.path()), None);
        crate::settings::atomic::write(&d.path().join("settings.json"), r#"{"window_name":"我的ASN"}"#.as_bytes(), crate::settings::atomic::STATE).unwrap();
        assert_eq!(read_settings_name(d.path()).as_deref(), Some("我的ASN"));
        crate::settings::atomic::write(&d.path().join("settings.json"), r#"{"window_name":" bad"}"#.as_bytes(), crate::settings::atomic::STATE).unwrap();
        assert_eq!(read_settings_name(d.path()), None);
        crate::settings::atomic::write(&d.path().join("settings.json"), "{壞掉".as_bytes(), crate::settings::atomic::STATE).unwrap();
        assert_eq!(read_settings_name(d.path()), None);
    }

    #[test]
    fn machine_log_dir_只准_relay_home_底下的_machine_節點() {
        let root = tempfile::tempdir().unwrap();
        let relay = root.path().join("relay-home");
        std::fs::create_dir_all(relay.join("machine-H")).unwrap();
        let ok = relay.join("machine-H");
        assert_eq!(machine_log_dir_for(&ok, &relay).unwrap(), ok);
        assert!(machine_log_dir_for(root.path().join("etc/passwd").as_path(), &relay).is_err());
        assert!(machine_log_dir_for(&relay.join("machine-../etc"), &relay).is_err());
        assert!(machine_log_dir_for(&relay.join("machine-bad!"), &relay).is_err());
        assert!(machine_log_dir_for(&relay.join("other-H"), &relay).is_err());
    }
}
