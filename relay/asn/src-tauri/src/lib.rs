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

pub(crate) fn relay_of(app: &App) -> Result<Arc<Relay>, String> {
    app.relay.clone().ok_or_else(|| app.init_error.clone().unwrap_or_else(|| "尚未連上 ASN".into()))
}

#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_list(app: State<'_, App>) -> Result<Value, String> {
    relay_of(&app)?.list().await
}
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_inbox(app: State<'_, App>) -> Result<Value, String> {
    relay_of(&app)?.inbox().await
}
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_ack(app: State<'_, App>, ids: Vec<String>) -> Result<Value, String> {
    relay_of(&app)?.ack(&ids).await
}
/// 群組列表（GET room_list）：有登入就帶本人簽章，後台才會把本人在跨租戶群組的成員身分一起列出
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_rooms(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    // 沒憑證時照舊走沒簽章的列表，但結果要標 signed:false 與原因，畫面才能說「需要重新登入才看得到所有群組」（#1764）
    let (token, why) = match account::signing_token_checked(&auth).await {
        Ok(t) => (Some(t), None),
        Err(f) => {
            auth_notice::report_fail(f);
            (None, Some(f))
        }
    };
    let v = relay_of(&app)?.rooms_as(token.as_deref()).await?;
    Ok(auth_notice::mark_signed(v, why))
}
/// 真人的群組動作（建群組、邀請、接受邀請、退出、帶自己的 AI、主持人確認…）：一定要本人簽章，沒登入回錯、不打後台
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_group(app: State<'_, App>, auth: State<'_, auth::AuthState>, action: String, body: Value) -> Result<Value, String> {
    let token = account::signing_token(&auth).await;
    relay_of(&app)?.group_signed(&action, &body, token.as_deref()).await
}
/// 讀群組訊息（電腦版對話用）：有登入就帶本人簽章；一定帶 since；mark＝讀完標已讀
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_room_read(app: State<'_, App>, auth: State<'_, auth::AuthState>, room: String, agent: Option<String>, since: u64, limit: Option<u64>, mark: bool) -> Result<Value, String> {
    let token = account::signing_token(&auth).await;
    relay_of(&app)?.room_read_as(&room, agent.as_deref(), since, limit, mark, token.as_deref()).await
}
/// 在群組發言（電腦版對話用）：要本人簽章，沒登入回錯、不打後台
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_room_post(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let token = account::signing_token(&auth).await;
    relay_of(&app)?.room_post_signed(&body, token.as_deref()).await
}

/// 還沒交給畫面的邀請碼（第一次點連結時畫面可能還沒載入）。畫面啟動時取走；之後的連結走 asn:invite 事件
#[cfg(feature = "gui")]
#[derive(Default)]
struct InviteInbox(std::sync::Mutex<Option<String>>);
#[cfg(feature = "gui")]
#[tauri::command]
fn invite_pending(inbox: State<'_, InviteInbox>) -> Option<String> {
    inbox.0.lock().ok().and_then(|mut g| g.take())
}
/// 收到邀請連結：記下來並通知畫面（畫面沒載入也不會漏）。把名單視窗叫到前面
#[cfg(feature = "gui")]
fn deliver_invite(app: &tauri::AppHandle, code: String) {
    use tauri::{Emitter, Manager};
    if let Some(inbox) = app.try_state::<InviteInbox>() {
        if let Ok(mut g) = inbox.0.lock() {
            *g = Some(code.clone());
        }
    }
    let _ = app.emit("asn:invite", code);
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window("list") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn relay_launch(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    // 原文留在 ui.log（只有動作名、狀態碼、後台錯誤代碼），畫面只顯示白話
    let dir = app.work_dir.clone();
    let log = move |line: String| {
        let _ = ui_log::append(&dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
    };
    launch::relay_launch(r.as_ref(), body, token.as_deref(), &log).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn relay_launchers(app: State<'_, App>, auth: State<'_, auth::AuthState>, ids: Option<Vec<String>>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    launch::relay_launchers(r.as_ref(), ids, token.as_deref()).await
}

// ---------- 遠端切換 Claude 帳號（設計見 acct_remote.rs；權杖只在各自那台搬，不進收發室） ----------
/// 把本機帳號庫的清單（只有 email、方案、使用中）回報給收發室，讓擁有者設備看得到
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_report(app: State<'_, App>) -> Result<Value, String> {
    let relay = relay_of(&app)?;
    report_accounts(relay, app.work_dir.clone()).await
}

/// 回報一次並留紀錄。背景工作和畫面都走這裡；不用本人登入，只要這台有節點金鑰
#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn report_accounts(relay: Arc<Relay>, work_dir: std::path::PathBuf) -> Result<Value, String> {
    static REPORT_LOG: std::sync::Mutex<acct_remote::ReportLog> = std::sync::Mutex::new(acct_remote::ReportLog::new());
    let write = |line: String| {
        let _ = ui_log::append(&work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
    };
    let r = collect_and_report(relay, work_dir.clone(), &write).await;
    let line = REPORT_LOG.lock().unwrap_or_else(|e| e.into_inner()).line(&r);
    if let Some(line) = line {
        write(line);
    }
    r
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn collect_and_report(relay: Arc<Relay>, work_dir: std::path::PathBuf, write: &(impl Fn(String) + Sync)) -> Result<Value, String> {
    let list = tauri::async_runtime::spawn_blocking(claude_accounts::local_list).await.map_err(|e| e.to_string())?;
    // 使用中帳號的方案有變動就記一行（用這次回報本來就要送的 list，沒有新增讀取；只記方案值與欄位名）
    {
        static PLAN_LOG: std::sync::Mutex<Option<claude_accounts::PlanLog>> = std::sync::Mutex::new(None);
        if let Some(cur) = list.iter().find(|a| a.current) {
            let line = PLAN_LOG.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Default::default).observe(&cur.plan, cur.plan_from);
            if let Some(line) = line {
                write(line);
            }
        }
    }
    // Codex 目前登入（只有 email／方案）；讀不到或沒登入就不放，不影響 Claude 的回報
    let codex = tauri::async_runtime::spawn_blocking(codex_accounts::codex_account_current).await.ok().and_then(|r| r.ok()).flatten();
    // 這台目前登入的 Claude 帳號剛向 Claude 查到的額度窗（查不到就是空的，帳號本身仍照常回報）
    let quotas = tauri::async_runtime::spawn_blocking(|| claude_quota::report_windows(&claude_accounts::claude_home(), heartbeat::now_ms() as i64)).await.unwrap_or_default();
    // Grok 帳號庫（email 與是否使用中）；沒有就是空的
    let grok = tauri::async_runtime::spawn_blocking(grok_accounts::local_list).await.unwrap_or_default();
    // Codex 的額度窗：橋的 Codex 引擎存在工作資料夾；帳號跟目前登入對得上才帶（沒開 Codex 橋接就沒有）
    let login = codex.as_ref().filter(|c| c.mode == "chatgpt").map(|c| c.email.clone());
    let codex_windows = tauri::async_runtime::spawn_blocking(move || login.map(|e| codex_quota::windows_for(&work_dir, &e, heartbeat::now_ms() as i64)).unwrap_or_default()).await.unwrap_or_default();
    // Gemini：ASN 開的 agy 視窗狀態列記下的帳號與額度（沒開過就是空的）
    let gemini = tauri::async_runtime::spawn_blocking(|| gemini_quota::report_rows(&gemini_quota::load_all(&identity::home_dir()), heartbeat::now_ms() as i64)).await.unwrap_or_default();
    // 登入失效（對話紀錄判定，見 login_watch.rs）：隨帳號回報帶 login_failed；判定為失效時用節點金鑰呼叫後台 acct_login_alert 通知本人
    let ctx = login_watch::NoticeCtx {
        email: list.iter().find(|a| a.current).map(|a| a.email.clone()).unwrap_or_default(),
    };
    let notifier = login_watch::RelayNotifier { relay: relay.clone() };
    let login_failed = tauri::async_runtime::spawn_blocking(move || login_watch::tick_real(heartbeat::now_ms() as i64, &ctx, &notifier)).await.unwrap_or(false);
    // 讀畫面認出夥伴視窗要求重新登入（#1512 C）：也算登入失效，手機的設備頁才會出現「重新登入 Claude」（只是入口，放不放行仍由本機決定）
    let login_failed = login_failed || claude_screen_says_login();
    // 訂閱狀態（#1646 E）：只對應目前登入的帳號；Unknown 不會被帶出去（見 acct_remote::with_sub_state）
    let sub = tauri::async_runtime::spawn_blocking(|| {
        let home = claude_accounts::claude_home();
        (claude_accounts::current_email(&home), claude_quota::claude_subscription(&home).0)
    })
    .await
    .unwrap_or((None, claude_accounts::Sub::Unknown));
    acct_remote::report(relay.as_ref(), &list, codex.as_ref(), &quotas, &grok, &codex_windows, &gemini, login_failed, sub, write).await
}
// ---------- 額度來源與查詢代碼（todo-next-193） ----------
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn quota_readers_get() -> Value {
    quota_readers::view(&identity::home_dir())
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn quota_readers_set(source: String, on: bool) -> Result<Value, String> {
    let home = identity::home_dir();
    quota_readers::set_source(&home, &source, on)?;
    Ok(quota_readers::view(&home))
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn quota_minimax_add(email: String, key: String) -> Result<Value, String> {
    let home = identity::home_dir();
    quota_readers::add_minimax(&home, &email, &key)?;
    Ok(quota_readers::view(&home))
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn quota_minimax_remove(email: String) -> Result<Value, String> {
    let home = identity::home_dir();
    quota_readers::remove_minimax(&home, &email)?;
    Ok(quota_readers::view(&home))
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn quota_share_create(app: State<'_, App>, auth: State<'_, auth::AuthState>, vendor: String, account: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.quota_share_signed(true, &vendor, &account, token.as_deref()).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn quota_share_revoke(app: State<'_, App>, auth: State<'_, auth::AuthState>, vendor: String, account: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.quota_share_signed(false, &vendor, &account, token.as_deref()).await
}
/// 帳號列表（#374）：本人所有設備回報的各廠牌帳號與額度。要本人簽章；沒登入回錯，不打後台
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_roster(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.acct_roster_signed(token.as_deref()).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_list(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token_checked(&auth).await;
    if let Err(f) = &token {
        auth_notice::report_fail(*f);
    }
    acct_remote::remote_list(r.as_ref(), &node, token).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_request(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, email: String, vendor: Option<String>) -> Result<Value, String> {
    let token = account::signing_token_checked(&auth).await;
    if let Err(f) = &token {
        auth_notice::report_fail(*f);
    }
    acct_remote::remote_request(relay_of(&app)?.as_ref(), &node, &email, vendor.as_deref().unwrap_or("claude"), token).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_status(app: State<'_, App>, ids: Vec<String>) -> Result<Value, String> {
    acct_remote::remote_status(relay_of(&app)?.as_ref(), ids).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_pending(app: State<'_, App>) -> Result<Vec<acct_remote::Pending>, String> {
    acct_remote::pending(relay_of(&app)?.as_ref(), &app.data_dir).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_apply(app: State<'_, App>, id: String, confirmed: bool) -> Result<Value, String> {
    acct_remote::apply(relay_of(&app)?.as_ref(), &app.data_dir, id, confirmed).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn acct_remote_decline(app: State<'_, App>, id: String) -> Result<(), String> {
    acct_remote::decline(relay_of(&app)?.as_ref(), &app.data_dir, id).await
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn acct_remote_allow_get(app: State<'_, App>) -> bool {
    acct_remote::allow_switch(&app.data_dir)
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn acct_remote_allow_set(app: State<'_, App>, on: bool) -> Result<(), String> {
    acct_remote::set_allow_switch(&app.data_dir, on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn agent_setup_remote_allow_get(app: State<'_, App>) -> bool {
    agent_setup::switch::remote_allowed(&app.data_dir)
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn agent_setup_remote_allow_set(app: State<'_, App>, on: bool) -> Result<(), String> {
    agent_setup::switch::set_remote_allowed(&app.data_dir, on)
}
/// 取本人簽章的函式（來源只有視窗程式的記憶體）。在安裝並登入的執行緒裡被呼叫（不是非同步工作執行緒），用 block_on 等權杖是安全的
#[cfg(feature = "gui")]
#[cfg(desktop)]
fn agent_setup_token_fn(handle: &AppHandle) -> agent_setup::setup::TokenFn {
    let h = handle.clone();
    Arc::new(move || rt::block_on(async { account::signing_token(&h.state::<auth::AuthState>()).await }).filter(|t| !t.is_empty()))
}
/// 確認窗要給本人看的文字（固定）：做什麼、不做什麼
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn agent_setup_plan() -> &'static str {
    "將在這台電腦安裝官方的 Claude Code（從 downloads.claude.ai 下載，驗過雜湊與數位簽章，簽署者必須是 Anthropic, PBC），再把登入網址送到你的手機，由你在手機上授權。已經裝好的不會重裝，已經登入的不會重新登入。"
}
/// 人在這台電腦前按了取消：在目前這一步做完之後生效
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn agent_setup_cancel() {
    agent_setup::setup::request_cancel();
}
/// 手機要求「替這台登入 Claude」、而 Claude 顯示已登入時，這台本機有沒有登入已經失效的證據（#1512 C）。
/// 只認對話紀錄的失效判定（login_watch，要是新的判定）。讀畫面的結果只拿來顯示入口與標籤，不當放行的證據。
/// 回的原因只進 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
fn claude_relogin_evidence() -> Option<&'static str> {
    login_watch::failed_recently(heartbeat::now_ms() as i64).then_some("對話紀錄判定登入失效")
}

/// 這台本機的 Claude 是不是剛被判定登入失效（只讀，#1645）：和手機要求重新登入時看的是同一個判定（login_watch，要是新的判定）。
/// 給電腦版設備頁決定要不要出現本機的「重新登入 Claude」；沒判定過、太舊、沒失效都回 false
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn claude_login_failed() -> bool {
    claude_relogin_evidence().is_some()
}

/// 讀畫面（背景工作最新的判斷）有沒有夥伴視窗停在「要重新登入」（Please run /login）
#[cfg(feature = "gui")]
#[cfg(desktop)]
fn claude_screen_says_login() -> bool {
    let login = launch::claude_screen::status_code(launch::claude_screen::ClaudeScreenKind::Login);
    launch::term::partner_notices().iter().any(|n| n.code == login)
}

/// 手機觸發的安裝並登入（presence 回應帶來的請求）：本機三道把關過了才開始，開始時跳出看得見的通知（附取消），結果回報到手機
#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn run_remote_setup(handle: AppHandle, relay: Arc<Relay>, ask: relay::SetupAsk) {
    use agent_setup::remote::{gate, Gate};
    // #1592：重新登入走自己的一條路（不看安裝開關、不安裝）；不認得的模式一律拒絕，不當成安裝
    if ask.mode == "relogin" {
        return run_remote_relogin(handle, relay, ask).await;
    }
    if ask.mode != "install" {
        elog!("手機要求的模式不認得，已拒絕");
        relay.report_setup_result(false, agent_setup::remote::REFUSE_BAD_REQUEST, None).await;
        return;
    }
    // #933：別家的裝置碼型登入走另一條路（同樣先過本機把關）
    if ask.kind != "claude" {
        return run_remote_device_login(handle, relay, ask).await;
    }
    let requested_by = ask.by;
    let app = handle.state::<App>();
    let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
    if let Gate::Refuse(why) = gate(agent_setup::switch::remote_allowed(&app.data_dir), token.as_deref(), &requested_by) {
        elog!("手機要求安裝並登入被拒絕：{why}");
        relay.report_setup_result(false, why, None).await;
        return;
    }
    // 已經有一輪在跑：直接回報，不去動那一輪的小窗
    if agent_setup::setup::is_busy() {
        relay.report_setup_result(false, "這台電腦正在安裝並登入，請稍後再試", None).await;
        return;
    }
    // 右下角的常駐進度小窗：人在電腦前看得到、能取消，是不跳本機確認窗的前提。開不起來就不開始，回報手機
    let round = match wins::open_setup_progress(&handle) {
        Ok(r) => r,
        Err(e) => {
            elog!("開進度小窗失敗，不開始安裝：{e}");
            relay.report_setup_result(false, "這台電腦無法顯示進度，沒有開始安裝", None).await;
            return;
        }
    };
    let _ = handle.emit("agent-setup-remote", serde_json::json!({ "phase": "starting", "text": "正在依你手機的要求安裝並登入 Claude Code", "cancellable": true }));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (h1, h2) = (handle.clone(), handle.clone());
    let started = agent_setup::setup::start_claude(
        relay.clone(),
        agent_setup_token_fn(&handle),
        // 已登入時要不要重新登入（#1512 C）：只看這台本機的失效證據，手機的請求裡沒有、也不能有這個選項
        Arc::new(claude_relogin_evidence),
        move |e| wins::progress_emit(&h1, e.to_json()),
        move |d| {
            let _ = tx.send(d);
        },
    );
    if let Err(e) = started {
        relay.report_setup_result(false, &e, None).await;
        wins::close_setup_progress(&handle, round);
        return;
    }
    match rx.await {
        Ok(d) => {
            wins::progress_emit(&h2, d.to_json());
            let (ok, text, replaced) = d.report_fields();
            relay.report_setup_result(ok, &text, replaced.as_deref()).await;
        }
        Err(_) => {
            wins::progress_emit(&h2, serde_json::json!({ "phase": "done", "ok": false, "text": "安裝並登入中途中斷" }));
            relay.report_setup_result(false, "安裝並登入中途中斷", None).await
        }
    }
    // 結果留在畫面上幾秒讓人看到，再自己關
    tokio::time::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS)).await;
    wins::close_setup_progress(&handle, round);
}

/// 手機請求（重新登入）的紀錄寫進 ui.log（和其他紀錄、設定頁「開啟記錄」同一份）。只寫固定句型與原因類別，不寫網址、授權碼、帳號
#[cfg(feature = "gui")]
#[cfg(desktop)]
fn remote_setup_log(handle: &AppHandle, line: &str) {
    let _ = ui_log::append(&handle.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
}

/// 重新登入的結果回報到手機；回報沒送到也寫一行到 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn report_relogin(handle: &AppHandle, relay: &Relay, ok: bool, text: &str) {
    if relay.try_report_setup_result(ok, text, None).await {
        remote_setup_log(handle, if ok { "手機要求重新登入 Claude：已回報成功" } else { "手機要求重新登入 Claude：已回報失敗" });
    } else {
        remote_setup_log(handle, "手機要求重新登入 Claude：回報沒有送到");
    }
}

/// 手機要這台重新登入 Claude（#1592）：不受「允許從手機安裝並登入」的開關限制，改確認是本人（這台登入著同一個 ASN 帳號）；
/// 只重新登入，不裝、不更新、不下載任何東西（Claude Code 沒裝好就擋下）。登入網址走既有的「要你確認」請求送到本人的設備。
/// 收到、把關結果、回報結果、回報失敗各寫一行固定句子到 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn run_remote_relogin(handle: AppHandle, relay: Arc<Relay>, ask: relay::SetupAsk) {
    use agent_setup::remote::{gate_relogin, refuse_tag, Gate, REFUSE_BAD_REQUEST};
    remote_setup_log(&handle, "手機要求重新登入 Claude：電腦已收到");
    let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
    let verdict = if ask.kind == "claude" { gate_relogin(token.as_deref(), &ask.by) } else { Gate::Refuse(REFUSE_BAD_REQUEST) };
    if let Gate::Refuse(why) = verdict {
        elog!("手機要求重新登入被拒絕：{why}");
        remote_setup_log(&handle, &format!("手機要求重新登入 Claude：把關擋下（{}）", refuse_tag(why)));
        report_relogin(&handle, &relay, false, why).await;
        return;
    }
    remote_setup_log(&handle, "手機要求重新登入 Claude：把關通過，開始確認");
    if agent_setup::setup::is_busy() {
        remote_setup_log(&handle, "手機要求重新登入 Claude：這台電腦正在處理別的登入，沒有動作");
        report_relogin(&handle, &relay, false, "這台電腦正在安裝或登入，請稍後再試").await;
        return;
    }
    // 右下角的常駐進度小窗：人在電腦前看得到、能取消。開不起來就不開始，回報手機
    let round = match wins::open_setup_progress(&handle) {
        Ok(r) => r,
        Err(e) => {
            elog!("開進度小窗失敗，不重新登入：{e}");
            remote_setup_log(&handle, "手機要求重新登入 Claude：無法顯示進度，沒有動作");
            report_relogin(&handle, &relay, false, "這台電腦無法顯示進度，沒有開始重新登入").await;
            return;
        }
    };
    let _ = handle.emit("agent-setup-remote", serde_json::json!({ "phase": "starting", "text": "正在依你手機的要求重新登入 Claude", "cancellable": true }));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (h1, h2) = (handle.clone(), handle.clone());
    let started = agent_setup::setup::start_claude_relogin(
        relay.clone(),
        agent_setup_token_fn(&handle),
        // 登入看起來正常時要不要重新登入：只看這台本機的失效證據，手機的請求裡沒有、也不能有這個選項
        Arc::new(claude_relogin_evidence),
        move |e| wins::progress_emit(&h1, e.to_json()),
        move |d| {
            let _ = tx.send(d);
        },
    );
    if let Err(e) = started {
        elog!("重新登入無法開始：{e}");
        remote_setup_log(&handle, "手機要求重新登入 Claude：沒有開始（已經有別的登入在進行）");
        report_relogin(&handle, &relay, false, &e).await;
        wins::close_setup_progress(&handle, round);
        return;
    }
    match rx.await {
        Ok(d) => {
            wins::progress_emit(&h2, d.to_json());
            let (ok, text, _) = d.report_fields();
            remote_setup_log(&handle, &format!("手機要求重新登入 Claude：結果 {}", d.finish.tag()));
            report_relogin(&handle, &relay, ok, &text).await;
        }
        Err(_) => {
            wins::progress_emit(&h2, serde_json::json!({ "phase": "done", "ok": false, "text": "重新登入中途中斷" }));
            remote_setup_log(&handle, "手機要求重新登入 Claude：中途中斷");
            report_relogin(&handle, &relay, false, "重新登入中途中斷").await;
        }
    }
    // 結果留在畫面上幾秒讓人看到，再自己關
    tokio::time::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS)).await;
    wins::close_setup_progress(&handle, round);
}

/// #933 PR-5b：手機要這台登入裝置碼型 CLI（Codex、Grok）。依序：本機把關（開關、同一個人）→ 檢查請求（本機認得的手機、
/// 簽章、欄位、到期、沒處理過）→ 有驗證過的執行檔 → 開進度小窗（看得到、能取消）→ 跑登入，網址＋代碼加密後放回後台給那支手機
/// → 回報結果（固定句子，不帶網址或代碼）。任何一步不過就不跑登入、不送任何東西
#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn run_remote_device_login(handle: AppHandle, relay: Arc<Relay>, ask: relay::SetupAsk) {
    use agent_setup::device_remote as dr;
    use agent_setup::remote::{gate, Gate};
    let app = handle.state::<App>();
    let name = dr::vendor_name(&ask.kind);
    let token = account::signing_token(&handle.state::<auth::AuthState>()).await;
    if let Gate::Refuse(why) = gate(agent_setup::switch::remote_allowed(&app.data_dir), token.as_deref(), &ask.by) {
        elog!("手機要求登入 {name} 被拒絕：{why}");
        relay.report_setup_result(false, why, None).await;
        return;
    }
    let Some(d) = ask.device.as_ref() else {
        relay.report_setup_result(false, "要求的格式不對", None).await;
        return;
    };
    let now_s = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_secs() as i64).unwrap_or(0);
    let now = now_s();
    // 同一筆只處理一次：驗章前先查存檔的紀錄（重開 ASN 也擋得住）；讀不到紀錄也不接受
    match view_seen::check_unseen_in(&app.data_dir, dr::LOGIN_SEEN_FILE, &d.rid, now) {
        Ok(()) => {}
        Err(e) if e == view_seen::ALREADY_SEEN => {
            relay.report_setup_result(false, device_relay::Refuse::Replayed.text(), None).await;
            return;
        }
        Err(e) => {
            elog!("手機要求登入 {name}：讀不到處理紀錄：{e}");
            relay.report_setup_result(false, "這台電腦讀不到處理紀錄，沒有開始登入", None).await;
            return;
        }
    }
    let known = match device_id::live::known(&app.data_dir) {
        Ok(k) => k,
        Err(e) => {
            elog!("手機要求登入 {name}：讀不到認得的設備：{e}");
            relay.report_setup_result(false, "這台電腦讀不到認得的設備紀錄，沒有開始登入", None).await;
            return;
        }
    };
    let checked = device_relay::verify_request(&d.payload, &d.sig, &ask.kind, &relay.node, &d.p_node, d.p_sign_pub.as_deref(), &known, now);
    let req = match checked {
        Ok(r) if r.rid == d.rid => r,
        Ok(_) => {
            relay.report_setup_result(false, "要求的格式不對", None).await;
            return;
        }
        Err(r) => {
            // log 記真正的原因（不認得／金鑰變了／沒允許），回給手機的是同一句
            elog!("手機要求登入 {name} 被拒絕：{r:?}");
            relay.report_setup_result(false, r.text(), None).await;
            return;
        }
    };
    // 驗過就先記下並存檔，存不進去就不開始。rid 在這裡就算用掉了：之後任何一步沒過（例如沒裝 Codex、正在忙），手機都要重新發起
    if let Err(e) = view_seen::record_in(&app.data_dir, dr::LOGIN_SEEN_FILE, &req.rid, req.exp, now) {
        elog!("手機要求登入 {name}：記不下這次要求：{e}");
        relay.report_setup_result(false, "這台電腦記不下這次要求，沒有開始登入", None).await;
        return;
    }
    let eng = match dr::engine_here(&ask.kind) {
        Ok(e) => e,
        Err(e) => {
            relay.report_setup_result(false, &e, None).await;
            return;
        }
    };
    // 和安裝並登入 Claude Code 同一把鎖：正在跑就不開始、不去動那一輪的小窗
    let lock = match agent_setup::setup::begin_remote_round() {
        Ok(g) => g,
        Err(_) => {
            relay.report_setup_result(false, "這台電腦正在安裝或登入，請稍後再試", None).await;
            return;
        }
    };
    let key = match device_id::live::key_async(&app.data_dir).await {
        Ok(k) => k,
        Err(e) => {
            elog!("手機要求登入 {name}：讀不到設備金鑰：{e}");
            relay.report_setup_result(false, "這台電腦讀不到設備金鑰，沒有開始登入", None).await;
            return;
        }
    };
    // 右下角的常駐進度小窗：人在電腦前看得到、能取消。開不起來就不開始
    let round = match wins::open_setup_progress(&handle) {
        Ok(r) => r,
        Err(e) => {
            elog!("開進度小窗失敗，不開始登入：{e}");
            relay.report_setup_result(false, "這台電腦無法顯示進度，沒有開始登入", None).await;
            return;
        }
    };
    let text = format!("你的手機正在替這台登入 {name}。登入網址和代碼只會出現在那支手機上");
    let _ = handle.emit("agent-setup-remote", serde_json::json!({ "phase": "starting", "text": text, "cancellable": true }));
    wins::progress_emit(&handle, serde_json::json!({ "phase": "login", "text": text }));
    // 登入程序的上限：請求到期和 15 分鐘取較早的；代碼過了這個時間一定用不了。前面可能等過金鑰庫、開小窗，開始前重取時間
    let started = now_s();
    let total = std::time::Duration::from_secs((req.exp - started).clamp(1, device_relay::MAX_LIFETIME_SECS) as u64);
    let lim = agent_setup::device_login::Limits { total, ..Default::default() };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<device_relay::Sealed>();
    let stop: dr::StopWhy = Default::default();
    let show = dr::RemoteShow { req: req.clone(), key, code_exp: started + total.as_secs() as i64, tx, stop: stop.clone(), cancelled: agent_setup::setup::cancel_requested };
    let h = handle.clone();
    let login = tokio::task::spawn_blocking(move || {
        let _lock = lock;
        let sp = agent_setup::proc::RealSpawner { pid_file: Some(identity::relay_home().join("setup").join("device_login.pid")), env: vec![] };
        agent_setup::device_login::run_device_login(eng.as_ref(), &sp, &show, &lim, &|step| wins::progress_emit(&h, dr::step_json(step)))
    });
    // 讀到的網址＋代碼（已加密）放回後台，其他錯誤最多試 3 次。
    // 第一次就 404＝這筆已經不在（過期、被新的請求蓋掉）：請登入程序停下，不重試。
    // 重試時才 404：多半是前一次其實已經放進去、只是回應沒收到（後台只收一次），當成已送達，讓本人繼續授權
    let (r2, stop2, rid) = (relay.clone(), stop.clone(), req.rid.clone());
    let sender = tokio::spawn(async move {
        while let Some(s) = rx.recv().await {
            for tries in 1..=3 {
                match r2.setup_code_put(&rid, &s).await {
                    Ok(()) => break,
                    Err(relay::CodePutErr::Gone) if tries == 1 => {
                        dr::stop_with(&stop2, dr::STOP_GONE);
                        return;
                    }
                    Err(relay::CodePutErr::Gone) => break,
                    Err(relay::CodePutErr::Other(e)) => {
                        elog!("登入資料放回失敗（第 {tries} 次）：{e}");
                        if tries == 3 {
                            dr::stop_with(&stop2, dr::STOP_UNSENT);
                            return;
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    }
                }
            }
        }
    });
    let outcome = login.await.unwrap_or_else(|_| agent_setup::device_login::Outcome::Failed("登入中途中斷".to_string()));
    let _ = sender.await;
    let why = *stop.lock().unwrap_or_else(|e| e.into_inner());
    let (ok, text) = dr::report_of(&outcome, &ask.kind, why);
    wins::progress_emit(&handle, serde_json::json!({ "phase": "done", "ok": ok, "text": text }));
    relay.report_setup_result(ok, &text, None).await;
    // 結果留在畫面上幾秒讓人看到，再自己關
    tokio::time::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS)).await;
    wins::close_setup_progress(&handle, round);
}

/// 本人在這台電腦上按「安裝並登入 Claude Code」。本人簽章不在這裡取好帶著走：安裝要好幾分鐘，權杖可能中途過期，
/// 所以建一個「取權杖的函式」交給流程，登入網址送出前才取（來源仍只有視窗程式的記憶體）。
/// 沒登入帳號就不開始（登入網址要靠本人簽章才送得到手機）；已經有一個在跑，直接回錯；
/// 進度與結果用事件 `agent-setup` 送給畫面，立刻回來。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn agent_setup_start(app: State<'_, App>, auth: State<'_, auth::AuthState>, handle: AppHandle, confirmed: bool) -> Result<(), String> {
    // 本機確認：畫面要先把 agent_setup_plan 的文字給本人看，本人按了才帶 confirmed = true。沒確認就不開始（不能只有按鈕沒有確認窗）
    if !confirmed {
        return Err("需要你先確認才能開始".to_string());
    }
    let relay = relay_of(&app)?;
    account::signing_token(&auth).await.filter(|t| !t.is_empty()).ok_or("請先登入你的帳號，才能把登入網址送到手機")?;
    let token = agent_setup_token_fn(&handle);
    // 已經有一輪在跑（可能是手機要求的）：直接回錯，不去動那一輪的小窗
    if agent_setup::setup::is_busy() {
        return Err("這台電腦正在安裝並登入，請等它做完".to_string());
    }
    // 人就在電腦前：右下角的進度小窗跟手機要求時是同一個（開不起來也沒關係，設備頁裡也看得到進度）
    let round = wins::open_setup_progress(&handle).map_err(|e| elog!("開進度小窗失敗：{e}")).ok();
    let (h1, h2) = (handle.clone(), handle.clone());
    let started = agent_setup::setup::start_claude(
        relay,
        token,
        // 本人在這台電腦前按的：照舊（已登入就不動）
        Arc::new(|| None),
        move |e| wins::progress_emit(&h1, e.to_json()),
        move |r| {
            wins::progress_emit(&h2, r.to_json());
            // 結果留在畫面上幾秒再關（編號不是這一輪就不關）
            if let Some(round) = round {
                let h = h2.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(wins::PROG_DONE_SECS));
                    wins::close_setup_progress(&h, round);
                });
            }
        },
    );
    if started.is_err() {
        if let Some(round) = round {
            wins::close_setup_progress(&handle, round);
        }
    }
    started
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_launch_local(app: State<'_, App>, req: launch::LocalLaunchReq) -> Result<Value, String> {
    launch::partner_launch_local(app.node.clone(), app.work_dir.clone(), app.data_dir.clone(), req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn launch_cwd_candidates(app: State<'_, App>) -> Result<Vec<String>, String> {
    launch::launch_cwd_candidates(app.data_dir.clone()).await
}

/// 「瀏覽…」：在 Rust 端開「選擇資料夾」對話框；選好的資料夾寫進本機白名單並回傳，取消回 null。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn launch_cwd_browse(app: State<'_, App>, handle: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let start = identity::home_dir();
    let picked = tokio::task::spawn_blocking(move || {
        let mut b = handle.dialog().file().set_title("選擇工作資料夾");
        if start.is_dir() {
            b = b.set_directory(&start);
        }
        b.blocking_pick_folder().and_then(|f| f.into_path().ok())
    })
    .await
    .map_err(|e| format!("背景工作失敗：{e}"))?;
    match picked {
        Some(p) => Ok(Some(launch::launch_cwd_add(app.data_dir.clone(), p.to_string_lossy().into_owned()).await?)),
        None => Ok(None),
    }
}

/// 本機視窗的即時狀態（不經後台），給名單上「這台電腦」的夥伴蓋過後台的舊值。名單顯示開關打開且橋在跑時回橋這一輪算好的快照
/// （和名字對照表同一輪，#2498 H4c）；沒有快照或超過 5 秒沒換新就自己讀 ~/.claude/sessions 與外掛狀態檔。
/// 只回名字、狀態、說明、上下文百分比；讀不到就回錯誤（前端照舊用後台的名單，不把讀失敗當成視窗都關了）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn local_windows(m: State<'_, bridge::Manager>) -> Result<Value, String> {
    // 名字換成 ASN 用的名字：和名單上的名字同一個鍵，前端才比得上（#2498 H4a）。讀橋共用的那份對照表，不留副本
    let names = m.names();
    let home = identity::home_dir();
    let (view, note) = tokio::task::spawn_blocking(move || {
        bridge::name_map::local_windows_with(&names, heartbeat::now_ms(), || {
            // 和橋的快照同一支讀法；比 ASN 高權限（系統管理員身分開的）的視窗會標出來：名單上顯示「收不到信」
            bridge::roster::read_local_all(&home.join(".claude").join("sessions"), &home.join(".asn").join("status"), heartbeat::session_alive, &*launch::integrity::real_checker(), heartbeat::now_ms())
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    match note {
        Some(bridge::name_map::FallbackNote::Started) => elog!("本機視窗清單：橋的快照超過 5 秒沒換新，暫時改回直接讀"),
        Some(bridge::name_map::FallbackNote::Recovered) => elog!("本機視窗清單：橋的快照恢復換新，改回讀快照"),
        None => {}
    }
    // 讀不到要明說（回錯誤）：前端把「本機沒有這個視窗」當成已關閉，不能把讀失敗當成空清單
    view.ok_or_else(|| "讀不到本機視窗清單".to_string())
}

/// 訊息裡單獨的「#編號」要連到哪個 GitHub 倉庫（#1776）：給視窗名，回「擁有者/倉庫」；讀不到就回 null（前端當普通文字）。
/// 工作資料夾由本機視窗清單查，前端不能給路徑；只讀 .git 設定檔，不碰網路。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_repo(m: State<'_, bridge::Manager>, name: String) -> Result<Option<String>, String> {
    // 入口換成現名（H4b）：lookup 拿它比本機視窗清單（現名）
    let name = bridge::name_map::raw_name(&m.names(), &name);
    tokio::task::spawn_blocking(move || partner_repo::lookup(&name)).await.map_err(|e| e.to_string())
}

/// 工作管理員（0.2.21）：這台電腦上 ASN 管的程式清單。只讀，不結束任何程序；「停止」走既有的關閉流程
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn task_manager_list(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, m: State<'_, bridge::Manager>) -> Result<Value, String> {
    let (work_dir, data_dir, node) = (app.work_dir.clone(), app.data_dir.clone(), app.node.clone());
    // 視窗名換成 ASN 用的名字（和名單、認得的名字同一個鍵，#2498 H4a）：讀橋共用的對照表，不留副本
    let names = m.names();
    let asn_window = app.relay.as_ref().map(|r| r.window_name()).unwrap_or_default();
    let term_rows: Vec<launch::taskmgr::TermIn> = terms.list().into_iter().map(|t| launch::taskmgr::TermIn { id: t.id, profile: t.profile, pid: t.pid, started_ms: t.started_ms, cwd: t.cwd, adopted: t.adopted }).collect();
    // 對照表裡的夥伴視窗：只用來找「卡在接回中」的（判斷全在 taskmgr::build）
    let partners = terms.partner_rows();
    let mux_expected = terms.mux_expected();
    tokio::task::spawn_blocking(move || launch::taskmgr::collect(&work_dir, &data_dir, &node, &asn_window, term_rows, partners, mux_expected, &names)).await.map_err(|e| e.to_string())?
}

/// 工作管理員的「重啟 ASN」（#1860 F）：走共用的重新啟動（#2204）。成功回 Ok（本頁隨後會斷線，ASN 回來後重新載入）；
/// 失敗回白話字串，原始錯誤已由 relaunch_and_exit 寫進 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn task_manager_restart_asn(app: State<'_, App>, handle: AppHandle) -> Result<(), String> {
    // 和重啟終端服務共用一個記號：互斥，也防連點（第二次直接回「正在重啟」，不會 spawn 第二個新程序）
    let Some(mark) = launch::mux_restart::Restarting::begin_asn() else { return Err(launch::mux_restart::BUSY_TEXT.to_string()) };
    let res = relaunch::relaunch_and_exit(&handle, &app.work_dir, "工作管理員重啟 ASN", relaunch::EXIT_DELAY).await;
    if res.is_ok() {
        // 成功：程序稍後會結束。記號先扣住，到結束為止都不讓別的重啟插進來；萬一一直沒結束，過了寬限就放掉
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(launch::mux_restart::ASN_EXIT_GRACE).await;
            drop(mark);
        });
    }
    // 失敗（ASN 繼續跑）：mark 隨函式結束放掉
    res
}

/// 工作管理員的「重啟終端服務」（#1860 F）：停、起新的、把重啟前的夥伴接回（原因「重啟」、不計冷卻）。
/// 接回很慢，所以起好新服務就回，接回在背景做。失敗回白話字串，原文寫 ui.log 與 mux.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn task_manager_restart_mux(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, confirmed: Option<bool>) -> Result<Option<String>, String> {
    let confirmed = confirmed.unwrap_or(false);
    let Some(mark) = launch::mux_restart::Restarting::begin() else { return Err(launch::mux_restart::BUSY_TEXT.to_string()) };
    let (work_dir, data_dir, terms) = (app.work_dir.clone(), app.data_dir.clone(), terms.inner().clone());
    let res = tokio::task::spawn_blocking(move || {
        let _mark = mark; // 做完（成功、失敗、當掉）一定放掉
        let (wd, dd) = (work_dir.clone(), data_dir);
        let down_dir = work_dir.clone();
        terms.restart_mux(
            confirmed,
            move |names| {
                if !launch::mux_watch::dispatch("asn-mux-restart-resume", move || launch::auto_resume::after_mux_restart(&wd, &dd, &names)) {
                    ui_log::log_info(&work_dir, "重啟終端服務後，接回夥伴的背景工作開不了");
                }
            },
            // 起不來、代理斷線：排通知給本人（走現有的接回結果通知）
            move |names| launch::mux_restart::notify_down(&down_dir, names, heartbeat::now_ms()),
        )
    })
    .await
    .map_err(|e| {
        ui_log::log_info(&app.work_dir, &format!("重啟終端服務的背景工作失敗：{e}"));
        launch::mux_restart::FAIL_TEXT.to_string()
    })?;
    // 終端服務沒有回應、數不出裡面的視窗：什麼都沒動，回確認框的字（Ok(Some)），畫面問過本人再帶 confirmed=true 呼叫
    if let Err(launch::mux_restart::RestartError::NeedConfirm(why)) = &res {
        ui_log::log_info(&app.work_dir, &format!("重啟終端服務還沒進行：核對時終端服務沒有回應（{why}），等本人確認"));
        return Ok(Some(launch::mux_restart::NEED_CONFIRM_TEXT.to_string()));
    }
    res.map(|()| None).map_err(|e| {
        match &e {
            launch::mux_restart::RestartError::NeedConfirm(_) => {}
            launch::mux_restart::RestartError::Failed(why) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務失敗：{why}")),
            launch::mux_restart::RestartError::Down(why) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務沒有完成（舊的已停、新的起不來，代理斷線，名單已存）：{why}")),
            launch::mux_restart::RestartError::Unmanaged(n) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務沒有進行：終端服務裡有 {n} 個視窗不在 ASN 的記錄上")),
            launch::mux_restart::RestartError::Busy(why) => ui_log::log_info(&app.work_dir, &format!("重啟終端服務沒有進行：核對時終端服務忙碌（{why}），不確定就不結束服務")),
            launch::mux_restart::RestartError::NoMux => {}
        }
        e.text().to_string()
    })
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_console_query(m: State<'_, bridge::Manager>, req: launch::PartnerConsoleReq) -> Result<Value, String> {
    // 照夥伴代號到目錄找那一位的程序（#2479）；照名字找的只剩剛開、還沒有代號的，用換好的現名（H4b）
    let raw = bridge::name_map::raw_name(&m.names(), &req.name);
    let req = req.with_session_name(raw).addressed(m.partner_directory().as_ref(), &heartbeat::process_started_ms);
    launch::partner_console_query(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_console_set(m: State<'_, bridge::Manager>, req: launch::PartnerConsoleReq) -> Result<Value, String> {
    let raw = bridge::name_map::raw_name(&m.names(), &req.name);
    let req = req.with_session_name(raw).addressed(m.partner_directory().as_ref(), &heartbeat::process_started_ms);
    launch::partner_console_set(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn subagents_query(m: State<'_, bridge::Manager>, req: launch::SubagentsReq) -> Result<Value, String> {
    let req = launch::SubagentsReq { name: bridge::name_map::raw_name(&m.names(), &req.name) };
    launch::subagents_query(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn tasks_query(m: State<'_, bridge::Manager>, req: launch::TasksReq) -> Result<Value, String> {
    let req = launch::TasksReq { name: bridge::name_map::raw_name(&m.names(), &req.name) };
    launch::tasks_query(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn model_switch_query(m: State<'_, bridge::Manager>, req: launch::SwitchQueryReq) -> Result<Value, String> {
    let req = launch::SwitchQueryReq { name: bridge::name_map::raw_name(&m.names(), &req.name) };
    launch::model_switch_query(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn model_switch_run(m: State<'_, bridge::Manager>, req: launch::SwitchRunReq) -> Result<Value, String> {
    let req = launch::SwitchRunReq { name: bridge::name_map::raw_name(&m.names(), &req.name), ..req };
    launch::model_switch_run(req).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn launch_prefs_get(app: State<'_, App>) -> Result<Value, String> {
    launch::launch_prefs_get(app.data_dir.clone()).await
}

/// 讓使用者自己開的 pi 也能跟 ASN 互通（#240 方案 A）：查狀態、安裝、移除。安裝與移除要使用者在畫面上同意才會被呼叫
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn pi_setup_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(launch::pi_setup::status_real).await.map_err(|e| e.to_string())
}

/// 開新夥伴「經 pi」：pi 現在能列的模型（只含已設好憑證的提供者），以及各提供者有沒有登入（不讀憑證）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn pi_models(force: Option<bool>) -> Result<Vec<launch::pi_models::PiModel>, String> {
    let force = force == Some(true);
    tauri::async_runtime::spawn_blocking(move || launch::pi_models::models_real(force)).await.map_err(|e| e.to_string())
}

/// 本機各家 AI CLI 現在能選的型號（#2355 P2）。不帶 vendor＝四家；不帶 force＝只讀快取不等，帶 force＝真的重讀。
/// → `{ models: [{ vendor, status, code?, stale?, age_s?, models: [{ id, name }] }] }`（不含原因原文）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn agent_models(vendor: Option<String>, force: Option<bool>) -> Result<Value, String> {
    agent_tools::models::query::query(vendor.as_deref(), force == Some(true)).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn pi_providers(force: Option<bool>) -> Result<Value, String> {
    let force = force == Some(true);
    tauri::async_runtime::spawn_blocking(move || launch::pi_models::providers_real(force)).await.map_err(|e| e.to_string())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn pi_setup_install() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(launch::pi_setup::install_real).await.map_err(|e| e.to_string())?
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn pi_setup_remove() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(launch::pi_setup::remove_real).await.map_err(|e| e.to_string())?
}

/// 開一個 WezTerm 終端（只允許 agy 與 grok），回傳這次的編號。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_start(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermStartReq) -> Result<launch::term::TermStarted, String> {
    let terms = terms.inner().clone();
    let data_dir = app.data_dir.clone();
    launch::blocking_timeout(move || launch::term::start_live(&terms, &req.profile, &req.cwd, &data_dir)).await
}

/// 使用者在 UI 確認後才把文字送進自己開的終端。這個命令本身證明不了有按確認。
/// UI 的確認必須是唯一入口；後端其他路徑不得呼叫。只收編號、文字、是否換行。
/// 工作資料夾沒有授權記錄就拒絕，不送字。enter 為真時，文字送出後再另外送一次 Enter。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_send(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermSendReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::local_confirm_send(relay.as_ref(), &terms, &data_dir, &req).await
}

/// 讀自己開的終端。lines 對應 `--start-line=-lines`：從畫面頂端再往上（捲動紀錄）lines 行起，一直讀到畫面底部；超過上限會被拒絕。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_read(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermReadReq) -> Result<String, String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.read(&req.id, req.lines)).await
}

/// 本人簽章的權杖（看別台畫面的發起與回報要用）
#[cfg(feature = "gui")]
async fn pair_token(auth: &auth::AuthState) -> Result<String, String> {
    account::signing_token(auth).await.filter(|t| !t.is_empty()).ok_or_else(|| "尚未登入".to_string())
}

/// 看別台畫面（D）用的真實後端：本人簽章的權杖、設備金鑰、後台、認得的電腦。電腦與手機共用
#[cfg(feature = "gui")]
struct LiveBackend {
    app: AppHandle,
    relay: Arc<Relay>,
    data_dir: std::path::PathBuf,
}

/// 驗過 T 的簽章後記住那台（看的那台專用；守門測試只允許這裡與 start_remote_view、start_view_poller）
#[cfg(feature = "gui")]
fn view_backend_see(dir: &std::path::Path, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<device_id::Tofu, String> {
    device_id::live::see(dir, node, name, sign_pub, now_ms)
}

#[cfg(all(target_os = "android", feature = "gui"))]
impl LiveBackend {
    fn new(app: AppHandle, relay: Arc<Relay>, data_dir: std::path::PathBuf) -> Self {
        LiveBackend { app, relay, data_dir }
    }
}

#[cfg(feature = "gui")]
impl view_d::ViewBackend for LiveBackend {
    fn token(&self) -> impl std::future::Future<Output = Result<String, String>> + Send {
        let app = self.app.clone();
        async move { pair_token(app.state::<auth::AuthState>().inner()).await }
    }
    fn key(&self) -> impl std::future::Future<Output = Result<device_id::DeviceKey, String>> + Send {
        let dir = self.data_dir.clone();
        async move { device_id::live::key_async(&dir).await }
    }
    fn api(&self, action: &str, body: Value, token: &str) -> impl std::future::Future<Output = Result<Value, String>> + Send {
        let (relay, action, token) = (self.relay.clone(), action.to_string(), token.to_string());
        async move { relay.api_signed(&action, Some(body), Some(&token)).await }
    }
    fn known(&self) -> Result<device_id::KnownPeers, String> {
        device_id::live::known(&self.data_dir)
    }
    fn see(&self, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<device_id::Tofu, String> {
        view_backend_see(&self.data_dir, node, name, sign_pub, now_ms)
    }
    fn alert(&self, peer: &str, kind: &str, sign_pub: &str) -> impl std::future::Future<Output = ()> + Send {
        let (relay, peer, kind, sign_pub) = (self.relay.clone(), peer.to_string(), kind.to_string(), sign_pub.to_string());
        async move { device_id::live::alert(&relay, &peer, &kind, &sign_pub).await }
    }
    fn block(&self, node: &str, sign_pub: &str) {
        if let Err(e) = device_id::live::mark_blocked(&self.data_dir, node, sign_pub) {
            elog!("[ASN] 記不下被擋下的設備：{e}");
        }
    }
    fn log(&self, line: String) {
        // 電腦版寫進機器資料夾的 ui.log；手機沒有這份紀錄與時間函式（quota_core 只有電腦版編），照其他手機端的 log 寫標準錯誤
        #[cfg(desktop)]
        {
            let _ = ui_log::append(&self.app.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(auth::now_ms() as i64))]);
        }
        #[cfg(not(desktop))]
        {
            elog!("{line}");
        }
    }
}

/// 手機看畫面時，把畫面與結束送給發起的那個視窗
#[cfg(all(not(desktop), feature = "gui"))]
struct LiveSink {
    app: AppHandle,
    label: String,
}

#[cfg(all(target_os = "android", feature = "gui"))]
impl LiveSink {
    fn new(app: AppHandle, label: String) -> Self {
        LiveSink { app, label }
    }
}

#[cfg(all(not(desktop), feature = "gui"))]
impl view_d::ViewSink for LiveSink {
    fn emit(&self, event: &'static str, payload: Value) {
        let _ = self.app.emit_to(self.label.as_str(), event, payload);
    }
    fn log(&self, line: String) {
        elog!("{line}");
    }
}

/// 設定頁「認得的電腦」：名字、指紋、第一次記住的時間（只讀本機）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn device_known_list(app: State<'_, App>) -> Result<Value, String> {
    device_id::live::view(&app.data_dir)
}

/// 本人在這台的設定頁按「重新認這台」（被擋下的那台）或已移除設備的「忘記」：下次那台再連就當第一次（會再通知本人）。**只有這個本機命令能忘記**（守門測試）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn device_known_forget(app: State<'_, App>, node: String) -> Result<bool, String> {
    device_id::live::forget(&app.data_dir, &node)
}

/// 本人在這台的設定頁（或左上角的名字）替自己的任一台設備改名（#1388：每台設備只有一個名字，存在後台，所有設備同步）。
/// 送後台 device_rename（節點金鑰＋本人簽章，沒登入不送）；成功後把本機記住的名字一併換成新的，框與紅條立刻一致。
/// 回後台的 { ok, name, changed }。**只有這個本機命令和手機的 android_known_rename 能改名**（守門測試）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn device_rename(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, name: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    let v = r.device_rename(&node, &name, token.as_deref()).await?;
    if let Some(n) = v.get("name").and_then(Value::as_str) {
        let _ = device_id::live::rename_peer(&app.data_dir, &node, n);
    }
    // 名單上別台設備盡快看到新名；改的是這台自己時，本機視窗名跟著換（#1803）
    r.presence_wake.notify_one();
    Ok(follow_self_rename(&app, r.as_ref(), &node, v))
}

/// 本人在這台的設定頁勾「允許這支手機替這台登入」（#933）。**只有這個本機命令能改**（守門測試）；不送後台、不同步。
/// 打開前一定先跳確認框（名字＋指紋前 8 碼），本人按「允許」才寫入；取消回 false、什麼都不改。關掉不用問
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn device_known_login_ok(app: State<'_, App>, handle: AppHandle, node: String, on: bool) -> Result<bool, String> {
    if on {
        let peer = device_id::live::known(&app.data_dir)?.peer(&node).cloned().ok_or("不認得這台")?;
        if !input_consent::ask_login_ok(&handle, &peer.name, &peer.node, &peer.sign_pub).await {
            return Ok(false);
        }
        // 寫入時再比一次公鑰：框開著時這台被忘記、又用別把金鑰記住，就不寫
        return device_id::live::set_login_ok(&app.data_dir, &node, true, Some(&peer.sign_pub));
    }
    device_id::live::set_login_ok(&app.data_dir, &node, false, None)
}

/// 設定頁「認得的電腦」上方：這台自己的指紋前 8 碼，讓本人拿去和手機上顯示的比對（唯讀；還沒有設備金鑰時會先建）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn device_own_fingerprint(app: State<'_, App>) -> Result<String, String> {
    let k = device_id::live::key_async(&app.data_dir).await?;
    // 給手機核對用：完整 16 碼（畫面每 4 個一組顯示），不是只有前 8 碼
    Ok(device_id::fingerprint(&k.public_b64()))
}

/// 設定頁「認得的電腦」：把這台自己的節點與指紋排成 QR code 的格子（{ size, rows }，rows 每列一個字串、'1' 是深色），給手機用相機掃來核對（唯讀）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn device_own_fingerprint_qr(app: State<'_, App>) -> Result<Value, String> {
    let k = device_id::live::key_async(&app.data_dir).await?;
    fp_scan::qr_rows(&app.node, &device_id::fingerprint(&k.public_b64()))
}

/// 啟動時上傳這台的設備公鑰，別台才能看這台（別台第一次連就記住它）。失敗就隔 10 分鐘再試，成功就停
#[cfg(feature = "gui")]
fn start_device_key_publish(relay: std::sync::Arc<Relay>, data_dir: std::path::PathBuf) {
    tauri::async_runtime::spawn(async move {
        loop {
            match device_id::live::publish(relay.as_ref(), &data_dir).await {
                Ok(()) => break,
                Err(e) => elog!("上傳設備公鑰失敗：{e}"),
            }
            tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        }
    });
}

/// 別台正在看這台的觀看（#597）：編號 → （哪台、哪個夥伴、要不要停）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[derive(Default)]
struct BeingViewed {
    /// 觀看編號 → （誰、哪個視窗、本人按結束、是不是打字）
    open: std::sync::Mutex<std::collections::HashMap<String, (String, String, Arc<std::sync::atomic::AtomicBool>, bool)>>,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
impl BeingViewed {
    /// 通知畫面，並把視窗叫出來：「正在被看」不能被藏住
    fn publish(&self, app: &AppHandle) {
        let list: Vec<Value> = self.open.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|(id, (who, win, _, input))| serde_json::json!({ "id": id, "who": who, "window": win, "input": input })).collect();
        let _ = app.emit("term-being-viewed", &list);
        if !list.is_empty() {
            if let Some(w) = app.get_webview_window("list") {
                let _ = w.unminimize();
                let _ = w.show();
            }
        }
    }
}

/// T（被看／被打字的那台）的外部動作：讀窗格畫面、經即時頻道把加密的畫面送給 D、查控制面和本機「允許其他設備替這台開新視窗」、打字時把字交給窗格。
/// 沒有即時頻道（`out` 是 None）時畫面送不出去，T 超過時限會自己停
#[cfg(feature = "gui")]
#[cfg(desktop)]
struct LiveTPort {
    app: AppHandle,
    relay: Arc<Relay>,
    terms: Arc<launch::term::LiveTerms>,
    data_dir: std::path::PathBuf,
    id: String,
    who: String,
    window: String,
    stop: Arc<std::sync::atomic::AtomicBool>,
    /// 送畫面的頻道（要回條）。丟掉它頻道就收掉；沒有即時頻道時是 None，一律送不出去
    out: Option<tokio::sync::mpsc::Sender<bell::Outbound>>,
    /// 打字（0.2.10）：頻道收到的字先放這裡排好順序；看畫面時是 None
    input: Option<Arc<std::sync::Mutex<view_input::TInput>>>,
    /// 這次一共交給窗格幾個字（只記數量，內容不記）
    typed: u64,
    /// 看的那台是移動設備（後台登記的平台）：本機關掉「允許移動設備查看終端」時，進行中的也要結束
    mobile: bool,
    /// 上一段一般的字交給窗格的時間：緊接著的 Enter 要隔 ENTER_GAP_MS 再交（#1512 B）
    last_text_at: Option<u64>,
    /// 這次打字有幾批按鍵因為畫面需要人確認而被拿掉（跟著畫面幀告訴 D，#1512 B）
    keys_dropped: u64,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
impl view_stream::TPort for LiveTPort {
    fn window_ok(&mut self) -> bool {
        self.terms.partner_term_id(&self.window).and_then(|id| self.terms.view_meta(&id)).is_ok()
    }
    fn notify(&mut self) -> Result<(), String> {
        let v = tauri::async_runtime::block_on(self.relay.api("term_view_notice", Some(serde_json::json!({ "id": self.id }))))?;
        match v.get("notify").and_then(Value::as_str) {
            Some("sent") => Ok(()),
            _ => Err("通知沒有送出".into()),
        }
    }
    fn set_watching(&mut self, on: bool) {
        let views = self.app.state::<Arc<BeingViewed>>();
        {
            let mut open = views.open.lock().unwrap_or_else(|e| e.into_inner());
            if on {
                open.insert(self.id.clone(), (self.who.clone(), self.window.clone(), self.stop.clone(), self.input.is_some()));
            } else {
                open.remove(&self.id);
            }
        }
        views.publish(&self.app);
    }
    fn frame(&mut self) -> Result<view_stream::Frame, String> {
        let id = self.terms.partner_term_id(&self.window)?;
        let text = self.terms.view_text(&id)?;
        let m = self.terms.view_meta_cached(&id, launch::term::REMOTE_META_MAX_AGE)?;
        Ok(view_stream::Frame { text, cursor_x: m.cursor_x, cursor_y: m.cursor_y, cols: m.cols, rows: m.rows, ack: None, keys_dropped: None })
    }
    fn ctl(&mut self) -> Result<view_stream::Ctl, String> {
        let v = tauri::async_runtime::block_on(self.relay.api("term_view_pending", Some(serde_json::json!({}))))?;
        let active = v.get("active").and_then(Value::as_array).ok_or("後台回的資料不對")?;
        Ok(view_stream::ctl_from_active(active, &self.id))
    }
    fn send(&mut self, wire: &str) -> Result<(), String> {
        let Some(tx) = &self.out else { return view_stream::NoTransport.send(wire) };
        tauri::async_runtime::block_on(bell::send_via(tx, "frame", serde_json::json!({ "w": wire })))
    }
    fn send_end(&mut self, wire: &str) -> Result<(), String> {
        let Some(tx) = &self.out else { return view_stream::NoTransport.send(wire) };
        tauri::async_runtime::block_on(bell::send_via(tx, view_frame::END_NOTICE_EVENT, serde_json::json!({ "w": wire })))
    }
    fn stop_requested(&mut self) -> bool {
        self.stop.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn allowed(&mut self) -> bool {
        // 本人在這台關掉「允許其他設備替這台開新視窗」，或（看的是移動設備時）關掉「允許移動設備查看終端」：進行中的觀看也要結束。
        // 打字的工作階段另外看「允許遠端在這台打字」（#1745）：關掉就結束，看畫面的不受影響
        let st = bridge::read_settings(&self.data_dir);
        st.view_allowed(self.mobile) && (self.input.is_none() || st.input_allowed())
    }
    fn now_ms(&mut self) -> u64 {
        auth::now_ms()
    }
    fn sleep_ms(&mut self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
    fn log(&mut self, line: &str) {
        // 寫到機器資料夾的 ui.log（和其他紀錄、設定頁「開啟記錄」同一份），不寫 data_dir（#961）
        let _ = ui_log::append(&self.app.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(auth::now_ms() as i64))]);
    }
    fn keys_dropped(&mut self) -> Option<u64> {
        (self.keys_dropped > 0).then_some(self.keys_dropped)
    }
    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {
        let Some(inp) = self.input.clone() else { return Ok(None) };
        let taken = inp.lock().unwrap_or_else(|e| e.into_inner()).take(now_ms);
        let keys = match taken {
            Ok(k) => k,
            Err(e) => {
                let line = format!("view {}: input end {} typed={}", self.id, e.label(), self.typed);
                view_stream::TPort::log(self, &line);
                return Err(e.end());
            }
        };
        if !keys.is_empty() {
            // 本人在這台關掉「允許其他設備替這台開新視窗」或「允許遠端在這台打字」：字不再交給窗格，馬上結束（不等下一次查控制面）
            let st = bridge::read_settings(&self.data_dir);
            if !st.view_allowed(self.mobile) || !st.input_allowed() {
                let line = format!("view {}: input end not_allowed typed={}", self.id, self.typed);
                view_stream::TPort::log(self, &line);
                return Err(view_stream::End::NotAllowed);
            }
            // 和本機看畫面打字同一個入口：按鍵規則、貼上清理、接手的窗格不給、資料夾要有授權
            let pane = self.terms.partner_term_id(&self.window).map_err(|_| view_stream::End::Failed)?;
            // #1254：交之前重讀畫面。停在外來訊息的確認框就結束（一個字都不交）；Claude 停在認不出的選單只交文字
            let guard = self.terms.remote_input_guard(&pane);
            if guard == launch::term::RemoteGuard::HeldPrompt {
                let line = format!("view {}: input end held_prompt typed={}", self.id, self.typed);
                view_stream::TPort::log(self, &line);
                return Err(view_stream::End::HeldPrompt);
            }
            let mut stripped = false;
            for k in &keys {
                let only;
                let d = if guard == launch::term::RemoteGuard::TextOnly {
                    only = launch::term::text_only(&k.d);
                    stripped |= only != k.d;
                    if only.is_empty() {
                        continue;
                    }
                    only.as_str()
                } else {
                    k.d.as_str()
                };
                // 手機遠端打字的貼上：結尾的換行拿掉（#1512 B）。放在貼上模式裡不會送出，只會留在輸入欄；要送出另外按 Enter。
                // 只動手機這條路（#1561 asn真 審查必修②）：電腦看別台、電腦本機看終端的貼上照原樣
                let tail_trimmed;
                let d = if k.p && self.mobile {
                    tail_trimmed = launch::term_view::trim_paste_tail(d);
                    if tail_trimmed.is_empty() {
                        continue;
                    }
                    tail_trimmed
                } else {
                    d
                };
                // 一段字和緊接著的 Enter 分開交：同一輪收進來的字會一口氣交出去，間隔由這頭補（#1512 B）
                if !k.p && launch::term_view::is_enter_key(d) {
                    let wait = launch::term_view::enter_wait_ms(self.last_text_at, auth::now_ms());
                    if wait > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(wait));
                    }
                }
                if self.terms.view_input(&pane, d, k.p).is_err() {
                    let line = format!("view {}: input refused typed={}", self.id, self.typed);
                    view_stream::TPort::log(self, &line);
                    return Err(view_stream::End::InputStopped);
                }
                self.typed += d.chars().count() as u64;
                if k.p || launch::term_view::is_text_key(d) {
                    self.last_text_at = Some(auth::now_ms());
                }
            }
            if stripped {
                self.keys_dropped += 1;
                let line = format!("view {}: input text_only (認不出的選單：只交文字，不交 Enter 和方向鍵)", self.id);
                view_stream::TPort::log(self, &line);
            }
        }
        let applied = inp.lock().unwrap_or_else(|e| e.into_inner()).applied();
        Ok(Some(applied))
    }
}

/// 別台要看這台：有人可以看這台才查。全部驗過才接受，否則拒絕。Hello 接上之前一律拒絕
#[cfg(all(desktop, feature = "gui"))]
fn start_view_poller(app: AppHandle, relay: Arc<Relay>, terms: Arc<launch::term::LiveTerms>, data_dir: std::path::PathBuf, me_node: String, wake: Arc<tokio::sync::Notify>) {
    // 這台還不能被看（Linux：設備私鑰還沒有系統金鑰庫保護）就不查別台的觀看請求
    if !device_id::can_be_viewed_here(&data_dir) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            // 門鈴一響（後台建了看畫面／打字的要求會敲這台的門鈴）就馬上查；門鈴斷了或沒響，每 30 秒照常查（#1762、#2161 3b）
            let _ = view_wake::wait_next(std::time::Duration::from_secs(view_wake::POLL_INTERVAL_SECS), &wake).await;
            // 放行條件：本機的「允許其他設備替這台開新視窗」開著（兩台是同一個本人，由後台擋）
            let settings = bridge::read_settings(&data_dir);
            if !settings.allow_remote_launch {
                continue;
            }
            // 移動設備另外看「允許移動設備查看終端」（每一輪都重讀，不用快取）
            let allow_mobile = !settings.mobile_view_off;
            // 「允許遠端在這台打字」（每一輪都重讀）：關著時，要打字的請求驗章通過後馬上拒絕，不等、不跳框（#1745）
            let allow_input = settings.input_allowed();
            let Ok(known) = device_id::live::known(&data_dir) else { continue };
            let Ok(v) = relay.api("term_view_pending", Some(serde_json::json!({}))).await else { continue };
            let Ok(key) = device_id::live::key_async(&data_dir).await else { continue };
            for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
                let Some(id) = row.get("id").and_then(Value::as_str).map(str::to_string) else { continue };
                let now_s = (auth::now_ms() / 1000) as i64;
                // 握手紀錄（#1700）：被看的一端每筆請求記一行結果（誰、TOFU、範圍、接受或拒絕與原因代號；只有雜湊前 6 碼，不記公鑰與內容）
                let peer_pub = row.get("from_pub").and_then(Value::as_str).unwrap_or("").to_string();
                let row_scope = row.get("scope").and_then(Value::as_str).and_then(view_handshake::Scope::parse).unwrap_or(view_handshake::Scope::View);
                let row_tofu = row.get("from_node").and_then(Value::as_str).filter(|_| !peer_pub.is_empty()).map(|n| known.check(n, &peer_pub));
                let own_pub = key.public_b64();
                let hs = |tofu: Option<device_id::Tofu>, result: &str, reason: &str| {
                    let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), view_log::line(view_log::Side::Target, &id, row_scope, &own_pub, &peer_pub, tofu, result, reason))]);
                };
                let mut rej: &str = "rejected_other";
                // 同一筆只能接受一次：驗章前先查，驗過、回覆接受前先記下；記不下來就拒絕（見 view_seen）
                // D 的設備公鑰先和本機記住的比（TOFU）：換了就拒絕並通知本人；第一次看到的驗章通過才記住，並通知本人（只有 T 寄）
                let verified = match view_seen::check_unseen(&data_dir, &id, now_s) {
                    Err(e) => {
                        rej = "replay_or_seen";
                        Err(e)
                    }
                    Ok(()) => match view_stream::accept_request_with(&row, &me_node, &known, &key, now_s, allow_mobile, allow_input) {
                        Err(view_stream::Refused::KeyChanged { node, sign_pub }) => {
                            rej = "key_changed";
                            if let Err(e) = device_id::live::mark_blocked(&data_dir, &node, &sign_pub) {
                                elog!("[ASN] 記不下被擋下的設備：{e}");
                            }
                            device_id::live::alert(&relay, &node, "changed", &sign_pub).await;
                            Err(device_id::KEY_CHANGED.to_string())
                        }
                        Err(view_stream::Refused::Bad(e)) => {
                            // 後台回的資料格式不對，或簽章／握手驗不過：兩種分開記（訊息是自己的固定句子，不進 log）
                            rej = if e == "後台回的資料不對" { "bad_row" } else { "verify_failed" };
                            Err(e)
                        }
                        Err(view_stream::Refused::MobileOff) => {
                            rej = "mobile_off";
                            Err(view_stream::MOBILE_OFF.to_string())
                        }
                        Err(view_stream::Refused::InputOff) => {
                            rej = "input_off";
                            Err(view_stream::INPUT_OFF.to_string())
                        }
                        Ok(a) => match view_seen::record(&data_dir, &id, a.session.expires_s, now_s) {
                            Ok(()) => Ok(a),
                            Err(e) => {
                                rej = "record_failed";
                                Err(e)
                            }
                        },
                    },
                };
                match verified {
                    Err(e) => {
                        hs(row_tofu, "rejected", rej);
                        // 這台不允許移動設備查看：回報固定原因，手機那邊看到一句清楚的話；沒開始看，不跳紅條、不寄通知信
                        let reason = if e == view_stream::MOBILE_OFF { view_stream::MOBILE_OFF } else if e == view_stream::INPUT_OFF { view_stream::INPUT_OFF } else { "rejected" };
                        let r = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))).await;
                        // 舊後台還不認得 input_off：改用 rejected 結束，不能讓這次掛著
                        if reason == view_stream::INPUT_OFF && view_stream::stop_refused(&r) {
                            let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                        }
                    }
                    Ok(a) => {
                        if a.tofu == device_id::Tofu::New {
                            if device_id::live::see(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms()).is_err() {
                                hs(Some(a.tofu), "rejected", "see_failed");
                                let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "rejected" }))).await;
                                continue;
                            }
                            device_id::live::alert(&relay, &a.session.d_node, "first", &a.from_pub).await;
                        } else if a.tofu == device_id::Tofu::Same && !a.from_name.trim().is_empty() {
                            // #1388：記下後台現在的設備名（本人在任一台改名後，這台的設定頁跟著換）；只換名字，失敗不影響這次
                            let _ = device_id::live::see(&data_dir, &a.session.d_node, &a.from_name, &a.from_pub, auth::now_ms());
                        }
                        // 框上和紅條上的「誰」：後台的設備名（#1388，每台只有一個名字）＋指紋前 8 碼；名字不可信，像指紋的當未命名；第一次連線標示
                        let asker = input_consent::who_of(&known, &a.session.d_node, &a.from_name, &a.from_pub, a.tofu);
                        let who = input_consent::bar_label(&asker);
                        // 打字（#1745）：同一個帳號底下的設備，本機「允許遠端在這台打字」開著（預設）就直接可以打，不問、不等；
                        // 關著的在 accept_request_with 驗章之後就拒絕了。握手的驗章、公鑰比對（TOFU）、金鑰變了的處理都照舊。紅條照樣顯示誰在打字、有「結束」
                        let mobile = a.mobile;
                        let tofu_a = a.tofu;
                        let view_stream::Accepted { session, t_eph, t_sig, key: session_key, .. } = a;
                        let input = match session.scope {
                            view_handshake::Scope::View => None,
                            view_handshake::Scope::Input => match view_input::input_key(&session_key) {
                                Ok(k) => Some(Arc::new(std::sync::Mutex::new(view_input::TInput::new(k, &id, auth::now_ms())))),
                                Err(_) => {
                                    hs(Some(tofu_a), "rejected", "input_key_failed");
                                    let _ = relay.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "failed" }))).await;
                                    continue;
                                }
                            },
                        };
                        if relay.api("term_view_accept", Some(serde_json::json!({ "id": id, "t_eph_pub": t_eph, "t_sig": t_sig }))).await.is_err() {
                            hs(Some(tofu_a), "rejected", "accept_api_failed");
                            continue;
                        }
                        hs(Some(tofu_a), "accepted", "-");
                        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
                        // 送畫面的頻道，每幅等伺服器回條；這次觀看結束、port 丟掉時一起收掉。
                        // 看畫面：只送不收（收到的一律丟掉）。打字：另外只收 event=input 的字，排進 TInput（解密、排序、上限都在那裡）
                        let out = match (app.state::<ViewNet>().0.clone(), row.get("topic").and_then(Value::as_str)) {
                            (Some(url), Some(topic)) => {
                                let (tx, rx) = tokio::sync::mpsc::channel(4);
                                let inbox = input.clone();
                                tauri::async_runtime::spawn(bell::run_channel(url, topic.to_string(), true, Some(rx), std::future::pending::<()>(), move |e| {
                                    let (Some(inbox), bell::Event::Broadcast { event, payload }) = (&inbox, e) else { return };
                                    if let Some(w) = view_input::wire_of(event, payload) {
                                        inbox.lock().unwrap_or_else(|e| e.into_inner()).push(&w, auth::now_ms());
                                    }
                                }));
                                Some(tx)
                            }
                            _ => None,
                        };
                        let mut port = LiveTPort { app: app.clone(), relay: relay.clone(), terms: terms.clone(), data_dir: data_dir.clone(), id: id.clone(), who, window: session.window.clone(), stop, out, input, typed: 0, mobile, last_text_at: None, keys_dropped: 0 };
                        let relay2 = relay.clone();
                        std::thread::spawn(move || {
                            let end = view_stream::run_t(&session, session_key, &mut port);
                            if let Some(reason) = end.reason() {
                                let r = tauri::async_runtime::block_on(relay2.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": reason }))));
                                // 舊後台不認得 held_prompt：改用 failed 結束，不能讓這次觀看掛著
                                if reason == view_stream::HELD_PROMPT && view_stream::stop_refused(&r) {
                                    let _ = tauri::async_runtime::block_on(relay2.api("term_view_stop", Some(serde_json::json!({ "id": id, "reason": "failed" }))));
                                }
                            }
                        });
                    }
                }
            }
        }
    });
}

/// 本人在被看的這台按「結束」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_viewed_stop(views: State<'_, Arc<BeingViewed>>, id: String) {
    if let Some((_, _, stop, _)) = views.open.lock().unwrap_or_else(|e| e.into_inner()).get(&id) {
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 別台看畫面用的即時頻道網址（含 anon 金鑰，只在 Rust）。沒有 anon 金鑰就沒有，看畫面也不能用
#[cfg(feature = "gui")]
struct ViewNet(Option<String>);

/// 這台能不能看那台的畫面：已配對而且我可以看對方、有即時頻道。不跳提示
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_view_remote_available(app: State<'_, App>, net: State<'_, ViewNet>, node: String) -> Result<bool, String> {
    // 這台能不能發起：連得上即時頻道、不是這台、這台的設備金鑰有系統保護。兩台是不是同一個本人由後台擋，那台允不允許由那台決定
    Ok(net.0.is_some() && node != app.node && device_id::can_be_viewed_here(&app.data_dir))
}

/// 本人按「終端」：直接用設備金鑰簽、向後台發起。**不跳本人確認**（11-08 擁有者決定拿掉 Windows Hello 與確認框，守門測試在 presence）；
/// 被看的那台照舊：打字要那邊的人允許，有紅條、通知信。
/// 後台回那台的設備公鑰：和本機記住的不同就不開始並通知本人。回（觀看編號, 到期時間秒）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn term_view_remote_start(window: tauri::WebviewWindow, app: State<'_, App>, views: State<'_, Arc<view_remote::RemoteViews>>, inputs: State<'_, Arc<RemoteInputs>>, net: State<'_, ViewNet>, to_node: String, partner: String, machine: Option<String>, scope: Option<String>) -> Result<Value, String> {
    let url = net.0.clone().ok_or("這台現在連不上即時頻道，不能看畫面")?;
    if !device_id::can_be_viewed_here(&app.data_dir) {
        return Err(device_id::NOT_VIEWABLE_HERE.into());
    }
    let machine = view_d::clean_machine(machine);
    // 看畫面或打字（0.2.10）。沒帶是看畫面；其他字一律不收
    // 打字同時只能一個：view_d 發起時占位（滿了就不發起），失敗會放掉
    let scope = view_d::parse_scope(scope.as_deref())?;
    let relay = relay_of(&app)?;
    let backend = LiveBackend { app: window.app_handle().clone(), relay: relay.clone(), data_dir: app.data_dir.clone() };
    let view_d::Begun { id, session: s, eph, topic, target } = view_d::begin(&backend, views.inner(), inputs.inner(), &app.node, to_node, partner, machine, scope, auth::now_ms()).await?;
    start_remote_view(window.app_handle().clone(), window.label().to_string(), relay, app.data_dir.clone(), views.inner().clone(), inputs.inner().clone(), url, topic, s.clone(), eph, target);
    Ok(view_d::started_json(&id, s.expires_s, scope))
}

/// 本人在打字的畫面上打的字（0.2.10）：只有這個入口。字先過按鍵規則，編序號、加密，送到那台；那台確認之前會補送。
/// 視窗要在前景、要是開著的打字工作階段；太快、太多回錯（字沒有收，畫面要告訴本人）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_view_remote_input(window: tauri::WebviewWindow, inputs: State<'_, Arc<RemoteInputs>>, id: String, data: String, paste: Option<bool>) -> Result<(), String> {
    if !window.is_focused().unwrap_or(false) {
        return Err("視窗不在前景，不送".into());
    }
    view_d_input::send(inputs.inner(), &id, &data, paste.unwrap_or(false), auth::now_ms()).await
}

/// 進行中的打字（看的那台）：電腦與手機共用（view_d_input）
#[cfg(all(desktop, feature = "gui"))]
type RemoteInputs = view_d_input::RemoteInputs;

/// 打字的補送：每 300 毫秒看一次，那台沒確認的再送；最舊的一幅 5 秒還沒確認就停下（不跳過缺的字），結束這次打字
#[cfg(all(desktop, feature = "gui"))]
fn spawn_input_resend(app: AppHandle, label: String, views: Arc<view_remote::RemoteViews>, inputs: Arc<RemoteInputs>, id: String) {
    let id2 = id.clone();
    tauri::async_runtime::spawn(view_d_input::resend_loop(views, inputs, id, move || {
        let _ = app.emit_to(label.as_str(), view_d_input::STALLED_EVENT, serde_json::json!({ "id": id2 }));
    }));
}

/// 看的那台要看的那台：節點、名字、設備公鑰，和本機記住的比過的結果
#[cfg(all(desktop, feature = "gui"))]
type RemoteTarget = view_d::Target;

/// 本人把觀看畫面藏起來（暫停）或叫出來（繼續）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_remote_set(views: State<'_, Arc<view_remote::RemoteViews>>, id: String, paused: bool) {
    views.set(&id, if paused { view_remote::Want::Paused } else { view_remote::Want::Watching });
}

/// 本人按「結束」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_remote_stop(views: State<'_, Arc<view_remote::RemoteViews>>, id: String) {
    views.set(&id, view_remote::Want::Ended);
}

/// 看的那台的背景：每 15 秒回報一次（不簽章、不確認本人）；拿到對方的公鑰就導出金鑰、開接收頻道；結束就收掉、告訴畫面。
/// 接收頻道只收不送，收到的畫面經 view_remote::receive（解密、擋重放、再過濾）才交給畫面
#[cfg(all(desktop, feature = "gui"))]
#[allow(clippy::too_many_arguments)]
fn start_remote_view(app: AppHandle, label: String, relay: Arc<Relay>, data_dir: std::path::PathBuf, views: Arc<view_remote::RemoteViews>, inputs: Arc<RemoteInputs>, url: String, topic: String, s: view_handshake::Session, eph: view_handshake::Eph, target: RemoteTarget) {
    tauri::async_runtime::spawn(async move {
        let id = s.id.clone();
        let mut eph = Some(eph);
        let mut stop_rx: Option<tokio::sync::oneshot::Sender<()>> = None;
        let frames_seen = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mut failed_since: Option<u64> = None;
        let mut shaken = false;   // 握手走完（驗章過、記得住）：握手紀錄用（#1700）
        let mut why: &str = "";   // 握手停在哪一步的原因代號
        let began_ms = auth::now_ms();
        let reason = loop {
            let want = views.want(&id);
            let token = pair_token(app.state::<auth::AuthState>().inner()).await;
            let rep = match &token {
                Ok(t) => relay.api_signed("term_view_report", Some(serde_json::json!({ "id": id, "state": want.report_state() })), Some(t)).await,
                Err(e) => Err(e.clone()),
            };
            if want == view_remote::Want::Ended {
                break "viewer_ended".to_string();
            }
            let now_ms = auth::now_ms();
            match rep {
                Ok(v) => {
                    failed_since = None;
                    match view_remote::step_of(&v) {
                        view_remote::Step::Ended(r) => break r,
                        view_remote::Step::Accepted { t_eph, t_sig } if eph.is_some() => {
                            let Some(e) = eph.take() else { break "failed".to_string() };
                            // 打字：同一次握手另外導出送字的金鑰（只有打字的工作階段才有送出端）
                            let (mut rx, outbox) = match s.scope {
                                view_handshake::Scope::View => match view_remote::finish(&target.sign_pub, e, &s, &t_eph, &t_sig, (now_ms / 1000) as i64) {
                                    Ok(rx) => (rx, None),
                                    Err(_) => {
                                        why = "t_sig_invalid";
                                        break "rejected".to_string();
                                    }
                                },
                                view_handshake::Scope::Input => match view_input::d_finish(&target.sign_pub, e, &s, &t_eph, &t_sig, (now_ms / 1000) as i64) {
                                    Ok((rx, ob)) => (rx, Some(Arc::new(std::sync::Mutex::new(ob)))),
                                    Err(_) => {
                                        why = "t_sig_invalid";
                                        break "rejected".to_string();
                                    }
                                },
                            };
                            // 第一次看到這台：T 的簽章驗過才記住（first 通知只有 T 寄）；記不住就不看
                            if target.tofu == device_id::Tofu::New && !matches!(device_id::live::see(&data_dir, &target.node, &target.name, &target.sign_pub, now_ms), Ok(device_id::Tofu::New | device_id::Tofu::Same)) {
                                why = "see_failed";
                                break "failed".to_string();
                            }
                            shaken = true;
                            let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), view_log::line_with_me(view_log::Side::Viewer, &id, s.scope, &target.own, &target.sign_pub, Some(target.tofu), "accepted", "-"))]);
                            let (tx, stop) = tokio::sync::oneshot::channel::<()>();
                            stop_rx = Some(tx);
                            // 打字才有送出端（要回條）；看畫面只收不送
                            let send = outbox.as_ref().map(|ob| {
                                let (otx, orx) = tokio::sync::mpsc::channel::<bell::Outbound>(16);
                                inputs.add(&id, ob.clone(), otx);
                                spawn_input_resend(app.clone(), label.clone(), views.clone(), inputs.clone(), id.clone());
                                orx
                            });
                            let ack_to = outbox.clone();
                            let (app2, label2, views2, id2, seen) = (app.clone(), label.clone(), views.clone(), id.clone(), frames_seen.clone());
                            tauri::async_runtime::spawn(bell::run_channel(url.clone(), topic.clone(), send.is_some(), send, async move { let _ = stop.await; }, move |e| {
                                let bell::Event::Broadcast { event, payload } = e else { return };
                                // 那台先說它結束了（#2518）：記下原因讓回報迴圈馬上收，畫面講白話
                                if let Some(code) = view_remote::receive_end(&mut rx, event, payload) {
                                    views2.set_end(&id2, &code);
                                    return;
                                }
                                let Some(w) = view_remote::frame_wire(event, payload) else { return };
                                match view_remote::receive(&mut rx, &w) {
                                    view_remote::Show::Frame(f) => {
                                        seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                                        // 打字：那台已經交給窗格到第幾號，之前的不用再補送
                                        if let (Some(ob), Some(a)) = (&ack_to, f.ack) {
                                            ob.lock().unwrap_or_else(|e| e.into_inner()).ack(a);
                                        }
                                        if views2.want(&id2) == view_remote::Want::Watching {
                                            let _ = app2.emit_to(label2.as_str(), "term-view-remote-frame", serde_json::json!({ "id": id2, "text": f.text, "meta": { "cursor_x": f.cursor_x, "cursor_y": f.cursor_y, "cols": f.cols, "rows": f.rows, "keys_dropped": f.keys_dropped } }));
                                        }
                                    }
                                    view_remote::Show::Skip => {}
                                    view_remote::Show::End => views2.set(&id2, view_remote::Want::Ended),
                                }
                            }));
                        }
                        _ => {}
                    }
                }
                Err(_) => {
                    let since = *failed_since.get_or_insert(now_ms);
                    if now_ms.saturating_sub(since) > view_stream::LOST_AFTER_MS {
                        break "failed".to_string();
                    }
                }
            }
            if (now_ms / 1000) as i64 >= s.expires_s {
                break "expired".to_string();
            }
            // 等下一次回報；本人按結束或藏起來時早一點回報
            let before = views.want(&id);
            // 對方還沒接受時每秒回報一次：越早拿到公鑰、開始收，越不會漏掉對方先送的畫面
            let wait_s = view_remote::report_wait_s(eph.is_none(), auth::now_ms().saturating_sub(began_ms) / 1000);
            for _ in 0..wait_s {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                if views.want(&id) != before {
                    break;
                }
            }
        };
        if reason != "viewer_ended" {
            // 對方先結束、到期或出錯：照樣告訴後台這邊結束了（失敗也沒關係，後台到期會清）
            if let Ok(t) = pair_token(app.state::<auth::AuthState>().inner()).await {
                let _ = relay.api_signed("term_view_report", Some(serde_json::json!({ "id": id, "state": "ended" })), Some(&t)).await;
            }
        }
        drop(stop_rx.take());
        let frames = frames_seen.load(std::sync::atomic::Ordering::Relaxed);
        let peer_end = views.take_end(&id);
        views.remove(&id);
        // 打字的送出端停掉時是網路不穩：最後幾個字可能沒送到，要說清楚；否則那台自己說的結束原因比後台籠統的原因準（#2518）
        let reason = if inputs.remove(&id) { "input_stalled".to_string() } else { peer_end.unwrap_or(reason) };
        let _ = app.emit_to(label.as_str(), "term-view-remote-end", serde_json::json!({ "id": id, "text": view_remote::end_text(&reason) }));
        let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] remote-view end reason={reason} frames={frames}", quota_core::iso_secs(auth::now_ms() as i64))]);
        // 握手沒走完就結束：兩端的原因都在這一行（被拒絕、到期、本人取消、失敗）（#1700）
        if !shaken {
            let result = if reason == "viewer_ended" { "cancelled" } else { "rejected" };
            let end_reason = if why.is_empty() { reason.as_str() } else { why };
            let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {}", quota_core::iso_secs(auth::now_ms() as i64), view_log::line_with_me(view_log::Side::Viewer, &id, s.scope, &target.own, &target.sign_pub, Some(target.tofu), result, end_reason))]);
        }
    });
}

/// 開著的觀看（#597）：編號 → 狀態。全部只在本機
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[derive(Default)]
struct TermViews {
    next: std::sync::atomic::AtomicU64,
    open: std::sync::Mutex<std::collections::HashMap<u64, (String, String, Arc<launch::term_view::ViewState>)>>,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
struct WindowViewPort {
    app: AppHandle,
    label: String,
    id: String,
    terms: Arc<launch::term::LiveTerms>,
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
impl launch::term_view::ViewPort for WindowViewPort {
    fn text(&mut self) -> Result<String, String> {
        self.terms.view_text(&self.id)
    }
    fn meta(&mut self) -> Result<launch::term_view::ViewMeta, String> {
        self.terms.view_meta_cached(&self.id, launch::term::LOCAL_META_MAX_AGE)
    }
    fn visible(&mut self) -> Option<bool> {
        let w = self.app.get_webview_window(&self.label)?;
        Some(w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
    }
    fn emit(&mut self, frame: launch::term_view::ViewFrame) -> bool {
        self.app.emit_to(self.label.as_str(), "term-view-frame", frame).is_ok()
    }
    fn now_ms(&mut self) -> u64 {
        auth::now_ms()
    }
    fn sleep(&mut self, d: std::time::Duration) {
        std::thread::sleep(d);
    }
}

/// 開始看一個窗格（#597）：畫面送到開它的視窗，不經過後台。同一個視窗同一個窗格只留一個。回觀看編號
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_view_open(window: tauri::WebviewWindow, views: State<'_, Arc<TermViews>>, terms: State<'_, Arc<launch::term::LiveTerms>>, id: Option<String>, partner_id: Option<partner::id::PartnerId>) -> Result<u64, String> {
    use std::sync::atomic::Ordering;
    let label = window.label().to_string();
    // 給編號（自己開的終端）或夥伴代號（夥伴視窗）；沒有編號也沒有代號照「看不到畫面」回。開之前先確認窗格認得，錯誤馬上回給畫面
    let id = {
        let terms = terms.inner().clone();
        launch::blocking_timeout(move || {
            let id = match (id, partner_id) {
                (Some(id), None) => id,
                (None, partner) => terms.term_id_of_partner(partner.as_ref())?,
                _ => return Err("要指定一個窗格".to_string()),
            };
            terms.view_meta(&id)?;
            Ok(id)
        })
        .await?
    };
    let state = Arc::new(launch::term_view::ViewState::default());
    let view_id = views.next.fetch_add(1, Ordering::SeqCst) + 1;
    {
        let mut open = views.open.lock().unwrap_or_else(|e| e.into_inner());
        open.retain(|_, (l, i, st)| {
            let same = *l == label && *i == id;
            if same {
                st.stop.store(true, Ordering::SeqCst);
            }
            !same
        });
        open.insert(view_id, (label.clone(), id.clone(), state.clone()));
    }
    let app = window.app_handle().clone();
    let (terms, views) = (terms.inner().clone(), views.inner().clone());
    // 打字（#597 D）：一支專門送字的執行緒，一次一支、積壓合併。送不出去（窗格換了、授權沒了）就停下，並告訴畫面沒送出幾位元組
    {
        let (st, terms, app, label, id) = (state.clone(), terms.clone(), app.clone(), label.clone(), id.clone());
        std::thread::Builder::new()
            .name("asn-term-input".into())
            .spawn(move || {
                while !st.stop.load(Ordering::SeqCst) {
                    let Some((paste, text)) = st.input.next_batch(launch::term_view::INPUT_CHUNK_BYTES, std::time::Duration::from_millis(200)) else { continue };
                    // #1254：窗格停在外來訊息的確認框時，這一批字不交（只能用提示框的兩顆按鈕回答）；不結束打字，框收掉後照常
                    if terms.remote_input_guard(&id) == launch::term::RemoteGuard::HeldPrompt {
                        let _ = app.emit_to(label.as_str(), "term-view-input-error", serde_json::json!({ "view_id": view_id, "message": launch::term::HELD_LOCAL_REFUSED, "lost_bytes": text.len() }));
                        continue;
                    }
                    match terms.view_input(&id, &text, paste) {
                        Ok(()) => {
                            st.sent_chars.fetch_add(text.chars().count() as u64, Ordering::SeqCst);
                        }
                        Err(e) => {
                            let lost = st.input.close() + text.len();
                            let _ = app.emit_to(label.as_str(), "term-view-input-error", serde_json::json!({ "view_id": view_id, "message": e, "lost_bytes": lost }));
                            break;
                        }
                    }
                }
                let n = st.sent_chars.load(Ordering::SeqCst);
                if n > 0 {
                    elog!("終端畫面輸入結束：共 {n} 字（內容不記）");
                }
                // 打字紀錄（#956）：結束時把還沒寫的寫出
                let now = auth::now_ms();
                if let Some(line) = st.tally.lock().unwrap_or_else(|e| e.into_inner()).take(now) {
                    let _ = ui_log::append(&app.state::<App>().work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(now as i64))]);
                }
            })
            .map_err(|e| e.to_string())?;
    }
    std::thread::Builder::new()
        .name("asn-term-view".into())
        .spawn(move || {
            let mut port = WindowViewPort { app: app.clone(), label: label.clone(), id, terms };
            let reason = launch::term_view::run_view(view_id, &state, &mut port);
            state.input.close();
            state.stop.store(true, Ordering::SeqCst);
            views.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&view_id);
            if let Some(r) = reason {
                let _ = app.emit_to(label.as_str(), "term-view-closed", serde_json::json!({ "view_id": view_id, "reason": r }));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(view_id)
}

/// 這位夥伴的終端畫面是不是開著、而且看得到（視窗沒有隱藏或縮小）。開著時本機的同意框先不跳，
/// 本人直接在畫面按鍵回答，兩邊不搶按鍵。查不到一律回 false，照原本的方式跳框
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_view_active(app: AppHandle, views: State<'_, Arc<TermViews>>, terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: Option<partner::id::PartnerId>) -> Result<bool, String> {
    let terms = terms.inner().clone();
    let Ok(id) = launch::blocking_timeout(move || terms.term_id_of_partner(partner_id.as_ref())).await else { return Ok(false) };
    let labels: Vec<String> = views.open.lock().unwrap_or_else(|e| e.into_inner()).values().filter(|(_, i, _)| *i == id).map(|(l, _, _)| l.clone()).collect();
    Ok(labels.iter().any(|l| app.get_webview_window(l).is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))))
}

/// 這位夥伴在不在共用終端服務裡（#900）：在才能在 ASN 裡看它的終端（聊天頁第 2 格放「終端」）；
/// 更新前開的夥伴回 false（畫面改放前台／後台並請本人重新開一次）。只讀對照表，不讀畫面
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_available(terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: Option<partner::id::PartnerId>) -> bool {
    terms.in_service_of_partner(partner_id.as_ref())
}

/// 這位夥伴的終端狀態（#2424 C）：已登記（ok）／暫時接不回（waiting，重試中，不用重開）／確定不在（gone，才提示重開）。
/// 前台／後台鈕、詳情共用這一份；只讀記憶體裡的對照表，不讀畫面。reason 只給 console，不直接顯示
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_state(terms: State<'_, Arc<launch::term::LiveTerms>>, partner_id: Option<partner::id::PartnerId>) -> launch::term::TermStateInfo {
    terms.partner_term_state(partner_id.as_ref())
}

/// 停止看
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_close(views: State<'_, Arc<TermViews>>, view_id: u64) {
    if let Some((_, _, st)) = views.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&view_id) {
        st.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        st.input.close();
    }
}

/// 分頁不在畫面上就暫停讀取窗格（連線和畫面留著），切回來再恢復；恢復後會補推最新的一幅。找不到這個觀看就什麼都不做
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_set(views: State<'_, Arc<TermViews>>, view_id: u64, paused: bool) {
    if let Some((_, _, st)) = views
        .open
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&view_id)
    {
        st.paused.store(paused, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 在畫面裡打字（#597 D）：只有開著的畫面、而且是開它的那個視窗、而且視窗在前景才收；字先過 `check_input`，
/// 排進佇列由送字的執行緒一次一支送出（積壓太多回錯，不丟字）。`paste` 為真＝貼上（讓終端依程式的模式處理）。
/// 只有這個 Tauri 命令一個入口：不接後台、不接 CLI，沒有任何 relay 動作碰得到（守門測試）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_view_input(window: tauri::WebviewWindow, app: State<'_, App>, views: State<'_, Arc<TermViews>>, view_id: u64, data: String, paste: Option<bool>, ime: Option<bool>) -> Result<(), String> {
    let label = window.label().to_string();
    let state = {
        let open = views.open.lock().unwrap_or_else(|e| e.into_inner());
        match open.get(&view_id) {
            Some((l, _, st)) if *l == label => st.clone(),
            _ => return Err("這個畫面沒有開著，不送".into()),
        }
    };
    if !window.is_focused().unwrap_or(false) {
        return Err("視窗不在前景，不送".into());
    }
    launch::term_view::check_input(&data)?;
    state.input.push(&data, paste.unwrap_or(false))?;
    let now = auth::now_ms();
    state.last_input_ms.store(now, std::sync::atomic::Ordering::SeqCst);
    // 打字紀錄（#956）：只記數量，不記內容
    let line = state.tally.lock().unwrap_or_else(|e| e.into_inner()).add(now, data.chars().count(), paste.unwrap_or(false), ime.unwrap_or(false));
    if let Some(line) = line {
        let _ = ui_log::append(&app.work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(now as i64))]);
    }
    Ok(())
}

/// 讀一次歷史（B3）：人往上捲時，畫面才向後端要一次往上 `lines`（預設 200，夾在 1..=500）行的捲動紀錄，
/// 連同同一時刻的游標與大小。只有開著的畫面、而且是開它的那個視窗才行；文字過 `filter_frame`、超過 1 MiB 只留最後的整行。
/// 一次性呼叫，不碰每幅輪詢的狀態；只讀，不送任何字到窗格
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_view_history(window: tauri::WebviewWindow, views: State<'_, Arc<TermViews>>, terms: State<'_, Arc<launch::term::LiveTerms>>, view_id: u64, lines: Option<u32>) -> Result<launch::term_view::ViewHistory, String> {
    let label = window.label().to_string();
    let id = {
        let open = views.open.lock().unwrap_or_else(|e| e.into_inner());
        launch::term_view::view_pane_for_window(&open, view_id, &label)?
    };
    let lines = launch::term_view::clamp_history_lines(lines);
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || {
        let (raw, meta) = terms.view_history(&id, lines)?;
        Ok(launch::term_view::finish_history(&raw, lines, meta))
    })
    .await
}

/// 重開自動接回的結果（#767）：已接回幾位、接不回來的名字與原因，不含對話內容，只給本機畫面
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn auto_resume_status(app: State<'_, App>) -> serde_json::Value {
    launch::auto_resume::read_status(&app.data_dir)
}

/// 夥伴卡住的本機提醒：只有視窗名與固定代號（todo-next-162），只給本機畫面
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn partner_notices() -> Vec<launch::term::PartnerNotice> {
    launch::term::partner_notices()
}

/// 讀畫面這次實際有沒有在跑（給逾時後決定要不要切前台）；非 Windows 沒設環境變數就是沒跑
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn partner_notices_active() -> bool {
    launch::term::screen_watch_active()
}

/// 權限詢問的文字，給本機畫面確認（只有權限詢問才有）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_permission_prompt(terms: State<'_, Arc<launch::term::LiveTerms>>, name: String) -> Result<launch::term::PermissionPrompt, String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || launch::term::partner_permission_prompt(&terms, &name)).await
}

/// 本人在本機畫面按了允許或拒絕；送之前全部重查，文字要和顯示的相同
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_permission_answer(terms: State<'_, Arc<launch::term::LiveTerms>>, name: String, hash: String, allow: bool) -> Result<(), String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || launch::term::partner_permission_answer(&terms, &name, &hash, allow)).await
}

/// 本人在本機畫面按了框裡的某個選項（照原本的選項顯示）；送之前全部重查
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn partner_permission_choose(terms: State<'_, Arc<launch::term::LiveTerms>>, name: String, hash: String, n: u32) -> Result<(), String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || launch::term::partner_permission_choose(&terms, &name, &hash, n)).await
}

/// 目前自己開著的終端：編號、profile、程序編號、啟動時記下的建立時間。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_list(terms: State<'_, Arc<launch::term::LiveTerms>>) -> Vec<launch::term::TermListed> {
    terms.list()
}

/// 夥伴清單上的提醒：共用終端服務（mux）開著、而且使用者環境變數裡有看起來像金鑰的變數時回一句話，否則回空。只讀變數名字。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_env_notice() -> Option<String> {
    launch::term::mux_env_notice()
}

/// 結束自己開的終端。只收編號；後端用對照表裡的視窗核對建立時間後才結束。成功後編號失效。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_stop(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermStopReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    // 工作管理員停「卡在接回中」的夥伴視窗：帶了對話編號才走這條窄路，後端先把四個條件再驗一次（見 launch::stuck_resume），
    // 成立才呼叫既有的 stop_partner／stop_gui；其他一律照舊
    if let Some(sid) = req.resuming_sid.clone() {
        return launch::blocking_timeout(move || launch::stuck_resume::stop_real(&terms, &req.id, &sid)).await;
    }
    // 工作管理員停「視窗開著、在等你按確認」的視窗：帶了夥伴名才走這條窄路，同樣先把條件再驗一次（見 launch::awaiting）
    if let Some(name) = req.awaiting_name.clone() {
        return launch::blocking_timeout(move || launch::awaiting::stop_real(&terms, &req.id, &name)).await;
    }
    launch::blocking_timeout(move || terms.stop(&req.id)).await
}

/// 自己開的終端現在忙還是閒。只有 grok 有規則；判斷不了回 unknown，不猜。等人回答時是 waiting_user，並附上 prompt，不代答。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_status(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermStatusReq) -> Result<launch::term::TermStatus, String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.status(&req.id)).await
}

/// 改自己開的終端分頁標題。只收編號與標題，長度與字元由後端檢查。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_rename(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermRenameReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.rename(&req.id, &req.title)).await
}

/// 使用者在 UI 提示框按了第 n 個選項後，前端才呼叫。這個命令本身證明不了有按確認。
/// UI 的提示框必須是唯一入口；後端其他路徑不得呼叫。只收編號、提示種類與選項編號。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_answer(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAnswerReq) -> Result<launch::term::TermAnswered, String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    let pt = req.prompt_text.clone();
    let opts = req.options.clone();
    term_remote::local_confirm_answer(relay.as_ref(), &terms, &data_dir, &req, &pt, &opts).await
}

/// #312 接點：使用者在本機按「確認送字」前先呼叫，建立手機遠端確認請求（與本機確認互斥，誰先誰算）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_remote_offer_send(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermSendReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::offer_send(relay.as_ref(), &terms, &data_dir, &req.id, &req.text, req.enter).await.map(|_| ())
}

/// 使用者在本機按「返回」、關掉送字框或換終端時呼叫：撤回該終端等手機確認的請求（#329）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_remote_withdraw(app: State<'_, App>, id: String) -> Result<(), String> {
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::withdraw(relay.as_ref(), &data_dir, &id).await;
    Ok(())
}

/// 畫面上出現 waiting_user 提示時呼叫一次，建立代答的遠端確認請求。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_remote_offer_answer(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAnswerReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    let relay = relay_of(&app)?.clone();
    let data_dir = app.data_dir.clone();
    term_remote::offer_answer(
        relay.as_ref(),
        &terms,
        &data_dir,
        &req.id,
        &req.prompt_kind,
        &req.prompt_text,
        &req.options,
    )
    .await
    .map(|_| ())
}

/// 本機進行中的遠端確認（給桌面 UI 顯示倒數；不含內容）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn term_remote_pending() -> Vec<term_remote::PendingView> {
    term_remote::pending_views()
}

/// 手機回答權限框（#853）的背景工作
#[cfg(all(desktop, feature = "gui"))]
fn start_perm_remote_poller(
    app: tauri::AppHandle,
    relay: std::sync::Arc<Relay>,
    terms: std::sync::Arc<launch::term::LiveTerms>,
    data_dir: std::path::PathBuf,
    perm_wake: std::sync::Arc<tokio::sync::Notify>,
) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        let mut tracker = perm_remote::Tracker::default();
        // 掃描與建立／撤回維持每 TICK_SECS 一輪；領取手機決定（perm_req_take）有進行中的請求才發：
        // 保底每 TAKE_FALLBACK_SECS 一次，後台敲門鈴（perm_wake）就立刻發一次。叫醒只領取，不多跑掃描（寬限以輪計）
        // 注意：保底是在每 TICK_SECS（3 秒）一輪的 tick 上檢查，所以門鈴漏接時最壞約 12 秒（保底 10 秒，落在 3 秒一輪的下一個檢查點）才領到
        let tick_every = std::time::Duration::from_secs(perm_remote::TICK_SECS);
        let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + tick_every, tick_every);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_take = std::time::Instant::now();
        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    if app.state::<auth::AuthState>().status().signed_in {
                        let take_due = perm_remote::should_take(true, last_take.elapsed().as_secs(), false);
                        if perm_remote::tick(relay.as_ref(), &terms, &data_dir, &mut tracker, take_due).await {
                            last_take = std::time::Instant::now();
                        }
                    }
                }
                _ = perm_wake.notified() => {
                    if app.state::<auth::AuthState>().status().signed_in && perm_remote::should_take(tracker.has_active(), last_take.elapsed().as_secs(), true) {
                        // 成功才更新 last_take（失敗就不把保底往後推；和上面一般輪的做法一致）
                        elog!("權限框：門鈴叫醒，立刻領取手機的決定");
                        if perm_remote::take_step(relay.as_ref(), &terms, &data_dir, &mut tracker).await {
                            last_take = std::time::Instant::now();
                        } else {
                            elog!("權限框：領取手機的決定失敗，等保底再試");
                        }
                    }
                }
            }
        }
    });
}

#[cfg(all(desktop, feature = "gui"))]
fn start_term_remote_poller(
    app: tauri::AppHandle,
    relay: std::sync::Arc<Relay>,
    terms: std::sync::Arc<launch::term::LiveTerms>,
    data_dir: std::path::PathBuf,
    wake: std::sync::Arc<tokio::sync::Notify>,
) {
    use tauri::{Emitter, Manager};
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        loop {
            if app.state::<auth::AuthState>().status().signed_in {
                term_remote::poll_once(relay.as_ref(), terms.as_ref(), &data_dir).await;
                let _ = app.emit("term-req-update", term_remote::pending_views());
            }
            // 有待處理請求才 2 秒輪詢，閒置 60 秒；新請求註冊時立刻叫醒（#2161 3c）
            let gap = term_remote::next_poll_gap(term_remote::has_pending());
            tokio::select! {
                _ = tokio::time::sleep(gap) => {}
                _ = wake.notified() => {}
                _ = term_remote::new_req_notify().notified() => {}
            }
        }
    });
}

/// 可接手的 WezTerm 窗格（只列前景為已知 CLI 者；不在白名單的標示為未授權）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_adopt_candidates(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>) -> Result<Vec<launch::term::TermAdoptCandidate>, String> {
    let terms = terms.inner().clone();
    let data_dir = app.data_dir.clone();
    launch::blocking_timeout(move || launch::term::adopt_candidates_live(&terms, &data_dir)).await
}

/// 使用者在桌面按「接手」後呼叫。接手紀錄只存記憶體，ASN 重啟後清空。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_adopt(app: State<'_, App>, terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAdoptReq) -> Result<launch::term::TermStarted, String> {
    let terms = terms.inner().clone();
    let data_dir = app.data_dir.clone();
    launch::blocking_timeout(move || launch::term::adopt_live(&terms, req, &data_dir)).await
}

/// 在本機桌面解鎖接手窗格的代答／代送（預設關；遠端指令不能呼叫這條）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn term_adopt_unlock(terms: State<'_, Arc<launch::term::LiveTerms>>, req: launch::term::TermAdoptUnlockReq) -> Result<(), String> {
    let terms = terms.inner().clone();
    launch::blocking_timeout(move || terms.unlock_adopted(&req.id, req.allow_answer, req.allow_send)).await
}

/// 設定頁「移除」：從本機白名單拿掉一筆，回傳移除後的清單。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn launch_cwd_remove(app: State<'_, App>, cwd: String) -> Result<Vec<String>, String> {
    launch::launch_cwd_remove(app.data_dir.clone(), cwd).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn launch_prefs_set(app: State<'_, App>, prefs: Value) -> Result<(), String> {
    launch::launch_prefs_set(app.data_dir.clone(), prefs).await
}

#[cfg(desktop)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RelayLogPaths {
    bridge_log: String,
    machine_dir: String,
}

/// 主視窗的 [ASN] 記錄整批附加到機器資料夾的 ui.log（#339）。寫不進去回錯誤，畫面不必理會
#[cfg(feature = "gui")]
#[tauri::command(async)]   // 寫檔：在背景執行緒跑（todo-next-191）；同時寫由 ui_log::append 自己的鎖排隊
fn ui_log(app: State<'_, App>, lines: Vec<String>) -> Result<usize, String> {
    ui_log::append(&app.work_dir, &lines)
}

/// 送記錄給開發者：預覽（#2129 ②）。範圍 "1h"、"24h"、"7d"，沒給＝24 小時。回遮罩後的全文、行數、位元組數、各種遮了幾處
#[cfg(feature = "gui")]
#[tauri::command(async)]
fn log_report_preview(app: State<'_, App>, range: Option<String>) -> Result<Value, String> {
    let r = log_report::Range::parse(range.as_deref())?;
    Ok(log_report::collect(&app.work_dir, r, auth::now_ms() as i64, &identity::home_dir().to_string_lossy()).to_json())
}

/// 送記錄給開發者：寄出（#2129 ②）。收件處（log_report::RECIPIENT_ROOM）沒設定就直接回錯、完全不碰網路；有設定才以群組附件寄出（要本人簽章）
#[cfg(feature = "gui")]
#[tauri::command]
async fn log_report_send(app: State<'_, App>, auth: State<'_, auth::AuthState>, range: Option<String>) -> Result<Value, String> {
    // 先擋收件處，再取登入憑證與連線：沒設定時不做任何網路相關的事
    log_report::check_recipient(log_report::RECIPIENT_ROOM)?;
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    let http = reqwest::Client::new();
    let home = identity::home_dir().to_string_lossy().to_string();
    log_report::send_with(log_report::RECIPIENT_ROOM, &app.work_dir, range.as_deref(), auth::now_ms() as i64, &home, |payload| async move {
        attach::send_attachment_signed(&r, &http, &payload, token.as_deref()).await.map(|_| Value::Null)
    })
    .await
}

/// 收發橋與夥伴啟動相關紀錄的路徑（不含金鑰）。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn relay_log_paths(app: State<'_, App>) -> RelayLogPaths {
    let machine_dir = app.work_dir.clone();
    RelayLogPaths {
        bridge_log: machine_dir.join("bridge.log").display().to_string(),
        machine_dir: machine_dir.display().to_string(),
    }
}

#[cfg(desktop)]
fn open_in_file_manager(path: &Path) -> Result<(), String> {
    if !path.is_dir() {
        return Err("路徑不是資料夾".into());
    }
    open_with_system(path)
}

/// 交給系統開：資料夾開檔案管理員，檔案用預設程式開（Windows 的 explorer、其他的 xdg-open 都是這樣）。
/// 不經 shell，路徑當成單一參數傳；呼叫的地方負責確認路徑是自己決定的
#[cfg(desktop)]
fn open_with_system(path: &Path) -> Result<(), String> {
    // 兩段分開、程式名寫成字面：nowin.rs 的守門白名單比對的是 explorer／xdg-open 這兩行的確切寫法
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

/// 唯一允許用檔案管理員開啟的 machine 記錄目錄；路徑只來自 Rust 端 work_dir，不接受前端傳入。
#[cfg(desktop)]
pub fn machine_log_dir_for(work_dir: &Path, relay_home: &Path) -> Result<PathBuf, String> {
    if !work_dir.starts_with(relay_home) {
        return Err("記錄資料夾路徑異常".into());
    }
    let leaf = work_dir
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "記錄資料夾路徑異常".to_string())?;
    let node = leaf
        .strip_prefix("machine-")
        .ok_or_else(|| "記錄資料夾路徑異常".to_string())?;
    if !identity::valid_id(node) {
        return Err("節點格式不對".into());
    }
    Ok(work_dir.to_path_buf())
}

#[cfg(desktop)]
pub fn machine_log_dir(work_dir: &Path) -> Result<PathBuf, String> {
    machine_log_dir_for(work_dir, &identity::relay_home())
}

/// 用檔案管理員開啟本機 machine 資料夾（內含 bridge.log）；不接受任何路徑參數。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn open_machine_log_dir(app: State<'_, App>) -> Result<(), String> {
    let dir = machine_log_dir(&app.work_dir)?;
    open_in_file_manager(&dir)
}

/// 設定頁「檢視記錄」：用系統預設程式開機器資料夾的 ui.log（#339）。不接受任何路徑參數；
/// 檔案還不存在就回錯誤，畫面退回呼叫 open_machine_log_dir 開資料夾
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn open_ui_log(app: State<'_, App>) -> Result<(), String> {
    let dir = machine_log_dir(&app.work_dir)?;
    let file = ui_log::existing(&dir)?;
    open_with_system(&file)
}

/// `--shot` 模式：前端標記「這一刻可以截」（例如對話框已掛上 DOM）。
#[cfg(feature = "gui")]
#[tauri::command]
fn capture_ui_ready(app: State<'_, App>, tag: String) -> Result<(), String> {
    let dir = app.shot.clone().ok_or("不在 --shot 模式")?;
    let safe: String = tag.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    if safe.is_empty() {
        return Err("標記名稱不合格".into());
    }
    settings::atomic::write(&dir.join(format!("{safe}.ok")), b"1", settings::atomic::STATE).map_err(|e| e.to_string())
}

/// `--shot` 模式：前端錯誤印到 stderr，方便 shot.mjs 除錯。
#[cfg(feature = "gui")]
#[tauri::command]
fn shot_frontend_log(app: State<'_, App>, level: String, message: String) {
    if app.shot.is_some() {
        elog!("[asn-ui {level}] {message}");
    }
}

/// 底部廣告可以開的網址：只准 https、沒有帳密、主機在網域允許清單內（見 ads.rs 的 ALLOWED_HOSTS）
/// 用系統預設瀏覽器開（網址已比對白名單，不經 shell）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !ads::url_allowed(&url) {
        return Err("這個網址不在允許清單內".into());
    }
    spawn_browser(&url)
}

/// 訊息內文裡的連結（Markdown）：只准 http(s)、沒有帳密、沒有空白或控制字元、長度有限；不比對網域（內容是對方寫的，使用者自己點才開）。
/// 電腦版用系統預設瀏覽器，手機版走「開網址」外掛的 Intent；都不在 WebView 裡導覽。
pub(crate) fn link_allowed(url: &str) -> bool {
    if url.is_empty() || url.len() > 2000 || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let Ok(u) = reqwest::Url::parse(url) else { return false };
    matches!(u.scheme(), "http" | "https") && u.host_str().is_some() && u.username().is_empty() && u.password().is_none()
}

#[cfg(feature = "gui")]
#[tauri::command]
fn open_link(handle: AppHandle, url: String) -> Result<(), String> {
    if !link_allowed(&url) {
        return Err("這個網址不能開".into());
    }
    open_in_browser(&handle, &url)
}

/// 用預設瀏覽器開網址：ShellExecuteW("open", url)。不用 explorer.exe——長網址或帶 & 的網址（例如登入的 OAuth 網址）
/// 會被 explorer 當成路徑，結果開成「檔案總管」。只接受 http(s)，其他一律拒絕。
#[cfg(windows)]
pub(crate) fn spawn_browser(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("只能開 http(s) 網址".into());
    }
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (verb, file) = (wide("open"), wide(url));
    // 回傳值大於 32 表示成功（Win32 規定）
    let r = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
    if r as isize > 32 { Ok(()) } else { Err(format!("無法開啟瀏覽器（代碼 {}）", r as isize)) }
}

#[cfg(all(not(windows), desktop))]
pub(crate) fn spawn_browser(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 登入用：開系統瀏覽器。電腦版直接叫系統開；安卓版經「開網址」外掛（走系統的 Intent，不能呼叫外部程式）
#[cfg(feature = "gui")]
pub(crate) fn open_in_browser(handle: &AppHandle, url: &str) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        android::open_url(handle, url)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = handle;
        spawn_browser(url)
    }
}

/// 某台設備上傳的大頭貼（名單只帶更新時間，圖按需取）。節點代號先驗格式才組網址
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_avatar(app: State<'_, App>, node: String) -> Result<Value, String> {
    if !identity::valid_id(&node) {
        return Err(format!("節點格式不對：{node}"));
    }
    relay_of(&app)?.api(&format!("avatar&node={}", relay::encode_component(&node)), None).await
}

/// 某位夥伴自己換的頭像（#446；名單的夥伴條目帶 avatar_updated_at 才會來取）。夥伴編號先驗格式（p_ 加 20 個十六進位字元）才組網址
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_partner_avatar(app: State<'_, App>, partner: String) -> Result<Value, String> {
    let ok = partner.len() == 22 && partner.starts_with("p_") && partner[2..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if !ok {
        return Err(format!("夥伴編號格式不對：{partner}"));
    }
    relay_of(&app)?.api(&format!("partner_avatar&partner={partner}"), None).await
}

/// 上傳（或 null＝移除）自己這台設備的大頭貼：格式與大小在這裡檢查，通過才送出；只能改自己的節點（後端由金鑰決定是誰）
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_set_avatar(app: State<'_, App>, avatar: Option<String>) -> Result<Value, String> {
    if let Some(a) = &avatar {
        avatar::validate(a)?;
    }
    relay_of(&app)?.api("set_avatar", Some(serde_json::json!({ "avatar": avatar }))).await
}

#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_send(app: State<'_, App>, auth: State<'_, auth::AuthState>, payload: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    // 人在視窗裡打的字：盡力帶登入憑證讓後台標成本人（取不到就照舊寄，不擋）
    let token = account::signing_token(&auth).await;
    r.send_signed(&payload, token.as_deref()).await
}
/// 「我和某夥伴」90 天內的往來（以後台為準，本機只當快取）。要登入憑證；沒登入或後台還沒支援就回錯，前端靜默沿用本機快取
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_chat_history(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, agent: Option<String>, partner_id: Option<String>, before: Option<String>, limit: Option<u64>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.chat_history(&node, agent.as_deref().unwrap_or(""), partner_id.as_deref(), before.as_deref(), limit, token.as_deref()).await
}
/// 已讀多端同步（設計見 docs/design/READ-SYNC.md）：送出這台的已讀位置、取回整個帳號的。電腦與手機共用；要本人簽章，沒登入回錯（不打後台），舊後台回 404，前端都靜默
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_read_sync(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.read_sync_signed(&body, token.as_deref()).await
}
/// 可被接班的夥伴清單（#153，要登入）。沒登入或後台還沒支援就回錯，前端不顯示「接班」選項
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_partner_list(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_list(token.as_deref()).await
}
/// 新設備第一次連上時「是不是取代舊的」的卡片（#1860 H，要本人簽章；電腦與手機共用）
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_device_replace_candidates(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_replace_candidates(token.as_deref()).await
}
/// 取代舊設備（#1860 H）：舊的移到「已移除的設備」、新的沿用舊名字
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_device_replace(app: State<'_, App>, auth: State<'_, auth::AuthState>, new: String, old: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    let v = r.device_replace(&new, &old, token.as_deref()).await?;
    // 名單上別台設備盡快看到新名字
    r.presence_wake.notify_one();
    Ok(v)
}
/// 不取代、兩台都留（#1860 H）
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_device_replace_dismiss(app: State<'_, App>, auth: State<'_, auth::AuthState>, new: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_replace_dismiss(&new, token.as_deref()).await
}
/// 指定「新視窗是某某的接班」（#153，要本人簽章）：夥伴 ID 沿用前任
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_partner_succeed(app: State<'_, App>, auth: State<'_, auth::AuthState>, predecessor: String, node: String, name: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_succeed(&predecessor, &node, &name, token.as_deref()).await
}
/// 電腦版名單右鍵管理夥伴視窗（詳情、改名、關閉、換班接手、喚醒）：和手機同一個後台動作，要本人簽章；沒登入回錯，不打後台。回 { id }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn relay_partner_op(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_op_signed(&body, token.as_deref()).await
}
/// 電腦版名單右鍵「封存」「取消封存」：記在帳號層（同租戶所有設備同步），要本人簽章；沒登入回錯，不打後台。回 { ok, archived }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn relay_partner_archive(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    let res = r.partner_archive_signed(&body, token.as_deref()).await;
    if res.is_ok() {
        // 封存狀態在後台：請這台的收發室馬上重查，把剛封存的夥伴從「重開機後接回」的存檔拿掉（取消封存也一樣重查）
        bridge::known::request_archive_refresh();
    }
    res
}
/// 查管理操作的進度（最多 20 筆）。要本人簽章；沒登入回錯，不打後台。回 { ops: [...] }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn relay_partner_ops(app: State<'_, App>, auth: State<'_, auth::AuthState>, ids: Vec<String>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_ops_signed(&ids, token.as_deref()).await
}
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_sent_status(app: State<'_, App>, ids: Vec<String>) -> Result<Value, String> {
    let rows = relay_of(&app)?.sent_status(&ids).await?;
    Ok(serde_json::json!({ "status": rows }))
}

/// 寄照片：前端已壓縮成 webp；格式與大小在 attach.rs 檢查，通過才依序要上傳網址、上傳、確認、寄信（金鑰只在這裡）
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_send_attachment(app: State<'_, App>, auth: State<'_, auth::AuthState>, payload: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    attach::send_attachment_signed(&r, &reqwest::Client::new(), &payload, token.as_deref()).await
}

/// 附件快取清空了：通知所有視窗把記在記憶體裡的圖丟掉（ui/lib/photo.mjs 的 shownPhotos）
#[cfg(feature = "gui")]
pub(crate) const ATTACH_CACHE_CLEARED: &str = "attach-cache-cleared";

/// 這台、這個節點的附件快取（#1493）：放在系統的 App 快取資料夾底下（電腦＝%LOCALAPPDATA%\tw.yooliang.asn，手機＝App 的 cache）。
/// 用之前先對帳號（.owner）：跟上次不同就整個清空，任何換帳號的路（含登入過期被登出）都涵蓋。
/// 找不到快取資料夾、或對帳號失敗就不用快取（照舊每次下載）
#[cfg(feature = "gui")]
pub(crate) fn attach_cache_of(handle: &AppHandle, app: &App, auth: &auth::AuthState) -> Option<attach_cache::AttachCache> {
    let root = handle.path().app_cache_dir().ok()?;
    let st = auth.status();
    let key = attach_cache::owner_key(st.email.as_deref().filter(|_| st.signed_in));
    match attach_cache::ensure_owner(&root, &key) {
        Ok(cleared) => {
            if cleared {
                let _ = handle.emit(ATTACH_CACHE_CLEARED, ());
            }
        }
        Err(e) => {
            elog!("{e}");
            return None;
        }
    }
    Some(attach_cache::AttachCache::new(attach_cache::dir_for(&root, &app.node)).with_owner(&root, &key))
}

/// 登出、登入時清空整個附件快取：換人登入看不到上一個帳號的圖。清不掉只記 log，不擋登入登出
#[cfg(feature = "gui")]
pub(crate) fn clear_attach_cache(handle: &AppHandle) {
    // 每個視窗的畫面都記著最近看過的圖：一起通知丟掉（電腦版有好幾個視窗）
    let _ = handle.emit(ATTACH_CACHE_CLEARED, ());
    let Ok(root) = handle.path().app_cache_dir() else { return };
    if let Err(e) = attach_cache::clear_all(&root) {
        elog!("{e}");
    }
}

/// 放大看：先讀附件快取；沒有才換短效下載網址、下載、檢查，回前端 <img> 能直接用的 data URL（只有寄件人與收件人換得到網址）
#[cfg(feature = "gui")]
#[tauri::command]
async fn relay_attachment_fetch(app: State<'_, App>, auth: State<'_, auth::AuthState>, handle: AppHandle, id: String, expires_at: Option<u64>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let cache = attach_cache_of(&handle, &app, &auth);
    let d = attach_cache::fetch(cache.as_ref(), &r, &reqwest::Client::new(), &id, expires_at).await?;
    if d.mime != "image/webp" {
        return Err("這不是圖片，請改用「另存」".into());
    }
    Ok(serde_json::json!({ "name": d.name, "mime": d.mime, "data_url": attach::data_url(&d.bytes) }))
}

/// 另存新檔的記憶：上次存的資料夾（下次對話框的預設位置）。只在 Rust 端，前端拿不到、也不能設定。
#[cfg(desktop)]
#[derive(Default)]
struct SaveDir(std::sync::Mutex<Option<PathBuf>>);

/// 另存：跳出系統「另存新檔」對話框（預設＝上次存的資料夾，第一次是「下載\ASN」；預設檔名＝附件原檔名），
/// 使用者選好才下載、存到他選的那個路徑；按取消就不下載。回存檔路徑，取消回 null。
/// `name` 只是預設檔名的建議（外部資料，Rust 端清理過）；寫檔位置只來自對話框。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
async fn relay_attachment_save(
    app: State<'_, App>,
    auth: State<'_, auth::AuthState>,
    dir_state: State<'_, SaveDir>,
    handle: AppHandle,
    id: String,
    name: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let r = relay_of(&app)?;
    let start = dir_state.0.lock().ok().and_then(|g| g.clone()).filter(|d| d.is_dir()).unwrap_or_else(|| {
        let d = identity::home_dir().join("Downloads").join("ASN");
        let _ = std::fs::create_dir_all(&d);
        d
    });
    let pick = |fname: &str, ext: Option<&'static str>| {
        let mut b = handle.dialog().file().set_title("另存新檔").set_directory(&start).set_file_name(fname);
        if let Some(e) = ext {
            b = b.add_filter(e.to_uppercase(), &[e]);
        }
        b = b.add_filter("所有檔案", &["*"]);
        b.blocking_save_file().and_then(|f| f.into_path().ok())
    };
    let cache = attach_cache_of(&handle, &app, &auth);
    let saved = attach::save_as(cache.as_ref(), &r, &reqwest::Client::new(), &id, name.as_deref().unwrap_or(""), pick).await?;
    Ok(saved.map(|p| {
        if let (Some(parent), Ok(mut g)) = (p.parent(), dir_state.0.lock()) {
            *g = Some(parent.to_path_buf());
        }
        p.display().to_string()
    }))
}

/// 開啟資料夾：只開「上次存檔的那個資料夾」，路徑由 Rust 記著、前端不能帶參數
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn relay_attachment_reveal(dir_state: State<'_, SaveDir>) -> Result<(), String> {
    let dir = dir_state.0.lock().ok().and_then(|g| g.clone()).ok_or("還沒有存過檔案")?;
    open_in_file_manager(&dir)
}

/// 前端的狀態下拉與個人訊息：記在 Rust 端，由回報迴圈每 60 秒送出；改了就立刻回報一次
/// 「顯示正在聽的歌」開關（預設關）。關著不讀系統媒體、不送；開了才讀。回傳目前的歌（沒在聽＝空字串）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn set_now_playing(app: State<'_, App>, on: bool) -> Result<String, String> {
    let r = relay_of(&app)?;
    let changed = r.now_playing.set_enabled(on);
    let _ = app.now_wake.send(());
    if changed {
        r.presence_wake.notify_one();
    }
    Ok(r.now_playing.current())
}

#[cfg(feature = "gui")]
#[tauri::command]
fn set_presence(app: State<'_, App>, status: String, psm: String) -> Result<(), String> {
    relay_of(&app)?.set_presence(&status, &psm);
    Ok(())
}

/// 手機版：App 進前景／進背景（外殼與網頁告知）。狀態有變就立刻回報一次在線（#1281：推播只看前景）
#[cfg(feature = "gui")]
#[tauri::command]
fn set_foreground(app: State<'_, App>, foreground: bool) -> Result<(), String> {
    relay_of(&app)?.set_foreground(foreground);
    Ok(())
}

/// 後台改名成功後（電腦的 device_rename、手機的 android_known_rename 共用）：改的是這台自己，本機視窗名跟著換成後台那一份（#1803）。
/// 設備名稱只有一份（後台的 nodes.name），本機視窗名只是它的影子；沒有別的入口能改。
/// 回的 JSON 多帶 self_renamed（本機視窗名有換）與 window_name，畫面據此就地更新；視窗名規則擋下時只記 log（後台那份已經改好）
pub(crate) fn follow_self_rename(app: &App, relay: &Relay, node: &str, mut v: Value) -> Value {
    let Some(n) = v.get("name").and_then(Value::as_str).map(String::from) else { return v };
    match names::follow_device_rename(relay, &app.data_dir, &app.work_dir, node, &n, heartbeat::now_ms()) {
        Ok(Some(w)) => {
            v["self_renamed"] = Value::Bool(true);
            v["window_name"] = Value::String(w);
        }
        Ok(None) => {}
        Err(e) => {
            // 後台那份已經改好、本機視窗名被規則擋下（例如系統保留字）：寫進 log，並讓畫面看得到原因（window_rename_failed），不能靜默
            elog!("設備改名後本機視窗名沒換：{e}");
            v["window_rename_failed"] = Value::String(e);
        }
    }
    v
}

/// 啟動時把這台的視窗名和後台的設備名對齊一次（#1803，以後台為準；規則見 names::align_with_backend）。
/// 回 { state: "ok" | "adopted" | "failed" | "pushed" | "later", name?, reason? }：failed＝想換成後台的名字但本機規則擋下（reason 是給人看的原因）；adopted＝本機換成後台的名字（畫面要就地更新並說一句話）；
/// pushed＝後台名字不能用，用本機本人取過的名字送了一次改名；later＝要送但沒登入簽章或送不出去，下次啟動再試。失敗不影響其他功能
#[cfg(feature = "gui")]
#[tauri::command]
async fn device_name_align(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let list = r.list().await?;
    let backend = list
        .get("members")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|m| m.get("id").and_then(Value::as_str) == Some(r.node.as_str())))
        .and_then(|m| m.get("name").and_then(Value::as_str).map(String::from));
    let Some(backend) = backend else { return Ok(serde_json::json!({ "state": "ok" })) };   // 名單裡還沒有這台：不動
    let custom = read_settings_name(&app.data_dir).is_some();
    let ok = device_id::display_name_ok(&backend);
    match names::align_with_backend(&r.window_name(), custom, &backend, ok) {
        names::Align::Keep => Ok(serde_json::json!({ "state": "ok" })),
        names::Align::UseBackend(n) => match names::rename(r.as_ref(), &app.data_dir, &app.work_dir, &n, heartbeat::now_ms()) {
            Ok(w) => Ok(serde_json::json!({ "state": "adopted", "name": w })),
            Err(e) => {
                // 本機視窗名被規則擋下、換不成後台的名字：回 failed 與原因，畫面要說出來（不能靜默）
                elog!("對齊後台設備名沒成功：{e}");
                Ok(serde_json::json!({ "state": "failed", "name": n, "reason": e }))
            }
        },
        names::Align::PushLocal(n) => {
            let token = account::signing_token(&auth).await;
            match r.device_rename(&r.node, &n, token.as_deref()).await {
                Ok(_) => Ok(serde_json::json!({ "state": "pushed" })),
                Err(e) => {
                    elog!("用本機名字補送設備改名沒成功：{e}");
                    Ok(serde_json::json!({ "state": "later" }))
                }
            }
        }
    }
}

// 存檔讀寫在背景執行緒跑，不佔畫面那條執行緒（todo-next-191）。存檔名稱白名單、8,000,000 位元組上限、每個檔一把鎖、
// 原子寫入與壞檔處理都在共用設定層（settings::raw，#2162 ⑥）；同一個存檔「後送的後落地」靠前端 store().save 一支寫完才送下一支。
#[cfg(feature = "gui")]
#[tauri::command(async)]
fn store_load(app: State<'_, App>, name: String) -> Result<Option<String>, String> {
    Ok(settings::load_text(&app.data_dir, settings::RawName::parse(&name).map_err(|e| e.0)?))
}
#[cfg(feature = "gui")]
#[tauri::command(async)]
fn store_save(app: State<'_, App>, name: String, text: String) -> Result<(), String> {
    settings::save_text(&app.data_dir, settings::RawName::parse(&name).map_err(|e| e.0)?, &text)
}
/// 欄位級合併：對頂層欄位逐一覆蓋，`null` 刪該欄，其餘保留（前端出口在 #2162 ⑦）
#[cfg(feature = "gui")]
#[tauri::command(async)]
fn settings_patch(app: State<'_, App>, name: String, patch: serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
    settings::patch_json(&app.data_dir, settings::RawName::parse(&name).map_err(|e| e.0)?, patch)
}

/// 回報匯流排（#2161）的統一送出口：去重、保活、節流、退避都在 report.rs；錯誤文字固定白話，不含 payload。
/// 這個指令會等送出完成（最久約 20 秒），呼叫端不要 await，用 fire-and-forget
#[cfg(feature = "gui")]
#[tauri::command]
async fn report_send(app: State<'_, App>, kind: String, data: serde_json::Value) -> Result<(), String> {
    let relay = relay_of(&app).map_err(|_| report::not_ready())?;
    let dir = app.work_dir.clone();
    report::global(relay, Arc::new(move |line| ui_log::log_info(&dir, line))).report(&kind, data).await
}
/// 讀別台的回報：kind 與節點數量先在這裡預檢（與後台規則一致）
#[cfg(feature = "gui")]
#[tauri::command]
async fn report_get(app: State<'_, App>, kind: String, nodes: Vec<String>) -> Result<serde_json::Value, String> {
    let relay = relay_of(&app).map_err(|_| report::not_ready())?;
    let dir = app.work_dir.clone();
    report::global(relay, Arc::new(move |line| ui_log::log_info(&dir, line))).get(&kind, &nodes).await
}

/// 語音設定（念出訊息的聲音與自動念、語音輸入的語言與模型）；存在資料夾的 voice.json
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn voice_cfg_get(app: State<'_, App>) -> voicecfg::VoiceCfg {
    voicecfg::load(&app.data_dir)
}
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn voice_cfg_set(app: State<'_, App>, cfg: voicecfg::VoiceCfg) -> Result<(), String> {
    voicecfg::save(&app.data_dir, &cfg)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn quit_app(app: AppHandle) {
    #[cfg(desktop)] // 自動接回只有電腦版有；launch 模組手機版沒編進去
    launch::auto_resume::note_user_quit(&app.state::<App>().work_dir);
    #[cfg(desktop)] // 同上：只有電腦版有 launch
    {
        // 監看狀態檔：先封存共用紀錄再刪檔，進行中那一輪的寫入不會把它寫回來（#2578 P1a-2）
        let ledger = app.try_state::<Arc<launch::term::LiveTerms>>().map(|t| t.watch_ledger());
        launch::mux_watch::note_user_quit(&app.state::<App>().work_dir, ledger.as_deref());
    }
    cleanup(&app);
    app.exit(0);
}

/// 命令列（asn-cli）的完整路徑與寄信範例（設定頁「寄信指令」用）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn cli_info() -> serde_json::Value {
    cli::info()
}
/// 內建收發室橋的狀態（設定頁用）。預設關閉
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_status(m: State<'_, bridge::Manager>) -> bridge::Status {
    m.status()
}
/// 打開／關閉「讓 ASN 負責這台的收發室」
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_enabled(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_enabled(on)
}
/// 打開／關閉「允許我的其他設備替這台開新視窗」（預設關）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_remote_launch(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_remote_launch(on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_term_server(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    // 只存檔：啟動時讀一次，改了要重開 ASN 才生效；已開著的夥伴不受影響（#868）
    m.set_term_server(on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_retry_term_fetch(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 設定頁的「重試」：在背景重新取得終端程式，不碰執行中的終端服務
    m.retry_term_fetch()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_retry_roster(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「名單傳不上去」的「重試」：要求橋馬上重傳一次名單（#2504）
    m.retry_roster()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_retry_sys_alert(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「系統告警寄不出去」的「重試」：要求橋馬上把寄不出去的告警再寄一次（#2440）
    m.retry_sys_alert()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_retry_partner_sync(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「夥伴資料同步不上」的「重試」：要求橋馬上再同步一次夥伴資料（#2559）
    m.retry_partner_sync()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_remove_keyless(m: State<'_, bridge::Manager>) -> Result<bridge::Status, String> {
    // 主畫面橫幅「舊的內建通道夥伴要重新建立」的「移除全部舊筆」：要求橋整批移除名冊裡缺固定編號的舊筆（#2479）
    m.remove_keyless()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_auto_resume(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_auto_resume(on)
}

/// 打開／關閉「壓縮 N 次自動交接」並設定次數（#1852，這台自己的設定）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_compact_handoff(m: State<'_, bridge::Manager>, on: bool, n: u32) -> Result<bridge::Status, String> {
    m.set_compact_handoff(on, n)
}

/// 工作管理員的「交接」鈕（#1852）：只記下視窗名，下一輪由內建收發室驗證後照現有的換班接手流程做（不查額度）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn compact_handoff_request(m: State<'_, bridge::Manager>, name: String) {
    // 入口換成現名（H4b）：巡檢拿它比 sessions 掃出來的視窗現名
    bridge::compact::request_manual(&bridge::name_map::raw_name(&m.names(), &name));
}

/// 打開／關閉「權限框傳到手機」（#853）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_perm_phone(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    let s = m.set_perm_phone(on)?;
    perm_remote::set_user_off(!on);
    Ok(s)
}

/// 打開／關閉「允許移動設備查看終端」（預設開）。關掉後手機不能看這台
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_mobile_view(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_mobile_view(on)
}

/// 打開／關閉「允許遠端在這台打字」（預設開，#1745）。關掉後別台不能在這台打字；看畫面不受影響
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_remote_input(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    m.set_remote_input(on)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_screen_watch(m: State<'_, bridge::Manager>, on: bool) -> Result<bridge::Status, String> {
    let s = m.set_screen_watch(on)?;
    launch::term::screen_watch_set_user_off(!on);
    Ok(s)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
fn bridge_set_unaddressed_to(m: State<'_, bridge::Manager>, name: String) -> Result<bridge::Status, String> {
    m.set_unaddressed_to(&name)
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
            term_view_open, term_view_close, term_view_input, term_view_active, term_view_available, term_view_state, term_view_history, term_view_set, device_known_list, device_known_forget, device_rename, device_name_align, device_known_login_ok, device_own_fingerprint, device_own_fingerprint_qr, fp_show::fp_show_cancel, term_viewed_stop, term_view_remote_available, term_view_remote_start, term_view_remote_input, term_view_remote_set, term_view_remote_stop, self_windows::self_window_default, self_windows::self_window_register, bridge_set_term_server, bridge_retry_term_fetch, startup_info, bridge_retry_roster, bridge_retry_sys_alert, bridge_retry_partner_sync, bridge_remove_keyless, relay_list, relay_inbox, relay_ack, relay_send, relay_chat_history, relay_read_sync, relay_partner_list, relay_device_replace_candidates, relay_device_replace, relay_device_replace_dismiss, relay_partner_succeed, relay_partner_op, relay_partner_ops, relay_partner_archive, relay_sent_status, relay_send_attachment, relay_attachment_fetch, relay_attachment_save, relay_attachment_reveal, relay_avatar, relay_partner_avatar, relay_set_avatar, relay_rooms, relay_group, relay_room_read, relay_room_post, invite_pending, relay_launch, relay_launchers, partner_launch_local, local_windows, task_manager_list, launch_cwd_candidates, launch_cwd_browse, launch_cwd_remove, partner_console_query, partner_console_set, model_switch_query, model_switch_run, subagents_query, tasks_query, launch_prefs_get, launch_prefs_set, pi_setup_status, pi_setup_install, pi_setup_remove, pi_models, agent_models, pi_providers, term_start, term_send, term_read, term_list, auto_resume_status, partner_notices, partner_notices_active, partner_permission_prompt, partner_permission_answer, partner_permission_choose, term_env_notice, term_stop, term_status, term_rename, term_answer, term_remote_offer_send, term_remote_withdraw, term_remote_offer_answer, term_remote_pending, term_adopt_candidates, term_adopt, term_adopt_unlock, relay_log_paths, ui_log, open_machine_log_dir, open_ui_log, log_report_preview, log_report_send, shot_frontend_log, open_url, open_link, ads::ads_fetch, set_presence, set_foreground, set_now_playing, bridge_status, bridge_set_enabled, bridge_set_remote_launch, bridge_set_auto_resume, bridge_set_screen_watch, bridge_set_perm_phone, bridge_set_mobile_view, bridge_set_remote_input, bridge_set_unaddressed_to, bridge_set_compact_handoff, compact_handoff_request, bridge_takeover, cli_info, askpass::dialog::askpass_info, askpass::dialog::askpass_answer, askpass::dialog::askpass_helper_info, store_load, store_save, settings_patch, report_send, report_get, quit_app, partner_repo, task_manager_restart_asn, task_manager_restart_mux,
            shot::shot_begin, shot::shot_image, shot::shot_ready, shot::shot_focus, shot::shot_pick, shot::shot_cancel, shot::shot_supported,
            claude_accounts::claude_accounts_list, claude_accounts::claude_account_current, claude_accounts::claude_account_save, claude_accounts::claude_account_switch, claude_accounts::claude_account_delete, claude_accounts::claude_account_undo, claude_mod::claude_mod_report, claude_mod::claude_mod_check, claude_quota::claude_quota_state,
            codex_accounts::codex_account_current, grok_accounts::grok_accounts_list, grok_accounts::grok_account_current, grok_accounts::grok_account_switch, usage::usage_summary,
            quota_readers_get, quota_readers_set, quota_minimax_add, quota_minimax_remove, quota_share_create, quota_share_revoke,
            acct_remote_report, acct_remote_list, acct_roster, acct_remote_request, acct_remote_status, acct_remote_pending, acct_remote_apply, acct_remote_decline, acct_remote_allow_get, acct_remote_allow_set, agent_setup_remote_allow_get, claude_login_failed, agent_setup_remote_allow_set, agent_setup_start, agent_setup_plan, agent_setup_cancel,
            voice_cfg_get, voice_cfg_set, tts::tts_voices, tts::tts_speak, stt::stt_status, stt::stt_install, stt::stt_transcribe,
            agent_tools::ai_cli_detect, agent_tools::ai_cli_status, agent_tools::ai_cli_install, agent_tools::ai_cli_login, stt::stt_cancel,
            wins::open_chat, wins::open_panel, wins::close_panels, wins::chat_visible, wins::close_chats, wins::open_windows, wins::main_visible, wins::show_main, wins::main_layout, wins::shake, wins::show_toast, wins::toast_painted, wins::toast_click, wins::setup_progress_snapshot, wins::win_ctl, wins::frame_native, wins::set_frame, wins::take_shot, capture_ui_ready,
            account::auth_status, account::last_login_set_avatar, account::auth_login, account::auth_cancel, account::auth_logout, account::auth_account_info, account::auth_account_name_set, account::auth_ai_wake_limit_get, account::auth_ai_wake_limit_set, account::auth_device_prefs_get, account::auth_device_prefs_set, account::auth_chat_pins_get, account::auth_chat_pins_set, account::auth_bind, account::auth_skip_login, account::update_remote_request, account::update_remote_status, account::setup_remote_request, account::setup_remote_status,
            cloud_invite::cloud_agent_create, cloud_invite::cloud_agent_list, cloud_invite::cloud_agent_revoke, cloud_invite::cloud_agent_rename, cloud_invite::cloud_agent_approve,
            site_releases::site_releases, tray::set_close_to_tray, tray::set_tray_unread, tray::tray_available, tray::autostart_supported, tray::autostart_get, tray::autostart_blocked, guard::guard_get, guard::guard_set, guard::guard_resume, tray::autostart_set, updater::update_check, updater::update_install,
        ]);
    // 手機只開放單欄名單與對話需要的指令；電腦端的指令（開視窗、橋、用量……）手機上根本不存在
    #[cfg(not(desktop))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        startup_info, relay_list, relay_inbox, relay_ack, relay_rooms, relay_group, invite_pending, relay_send, relay_chat_history, relay_read_sync, relay_sent_status, relay_send_attachment, relay_attachment_fetch, relay_avatar, relay_partner_avatar, relay_set_avatar,
        set_presence, set_foreground, device_name_align, store_load, store_save, settings_patch, report_send, report_get, quit_app, capture_ui_ready, shot_frontend_log, ui_log, log_report_preview, log_report_send, open_link,
        account::auth_status, account::last_login_set_avatar, account::auth_login, account::auth_cancel, account::auth_logout, account::auth_account_info, account::auth_account_name_set, account::auth_ai_wake_limit_get, account::auth_ai_wake_limit_set, account::auth_device_prefs_get, account::auth_device_prefs_set, account::auth_chat_pins_get, account::auth_chat_pins_set, account::auth_bind,
        account::setup_remote_request, account::setup_remote_status, account::setup_device_request, account::setup_device_fetch, account::setup_device_cancel,
        cloud_invite::cloud_agent_create, cloud_invite::cloud_agent_list, cloud_invite::cloud_agent_revoke, cloud_invite::cloud_agent_rename, cloud_invite::cloud_agent_approve,
        site_releases::site_releases, android::relay_attachment_save, android::android_update_check, android::android_update_download, android::android_launchers, android::android_push_register, android::android_push_unregister, android::android_launch, android::android_partner_op, android::android_partner_ops, android::android_partner_archive, android::android_acct_list, android::android_acct_roster, android::android_acct_switch, android::android_acct_status, android::term_view_remote_available, android::term_view_remote_start, android::term_view_remote_input, android::term_view_remote_set, android::term_view_remote_stop, android::android_known_list, android::android_known_challenge, android::android_known_answer, android::android_known_token, android::android_known_scan_confirm, android::android_known_confirm, android::android_known_forget, android::android_known_rename, android::android_term_req_list, android::android_term_req_decide, android::android_perm_req_list, android::android_perm_req_decide, android::android_fp_show_request, android::android_fp_show_status, android::android_fp_show_end, android::android_secret_pending, android::android_secret_reply, android::android_room_read, android::android_room_post, relay_partner_list, relay_device_replace_candidates, relay_device_replace, relay_device_replace_dismiss, relay_partner_succeed,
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
        let src = include_str!("lib.rs");
        let code = &crate::settings::src_scan::prod_source(&src);
        for bad in ["ui_log::append(&self.data_dir", "ui_log::append(&data_dir", "ui_log::append(&app.data_dir"] {
            assert!(!code.contains(bad), "紀錄要寫到 work_dir 的 ui.log：{bad}");
        }
    }

    #[test]
    fn 守門_截圖模式不登記_asn_協定_不改使用者的登錄檔() {
        let src = &crate::settings::src_scan::prod_source(include_str!("lib.rs"));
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
