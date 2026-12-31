//! 額度讀取、帳號遠端與代理程式安裝的命令。
use super::*;

// ---------- 額度來源與查詢代碼（todo-next-193） ----------
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn quota_readers_get() -> Value {
    quota_readers::view(&identity::home_dir())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn quota_readers_set(source: String, on: bool) -> Result<Value, String> {
    let home = identity::home_dir();
    quota_readers::set_source(&home, &source, on)?;
    Ok(quota_readers::view(&home))
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn quota_minimax_add(email: String, key: String) -> Result<Value, String> {
    let home = identity::home_dir();
    quota_readers::add_minimax(&home, &email, &key)?;
    Ok(quota_readers::view(&home))
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn quota_minimax_remove(email: String) -> Result<Value, String> {
    let home = identity::home_dir();
    quota_readers::remove_minimax(&home, &email)?;
    Ok(quota_readers::view(&home))
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn quota_share_create(app: State<'_, App>, auth: State<'_, auth::AuthState>, vendor: String, account: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.quota_share_signed(true, &vendor, &account, token.as_deref()).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn quota_share_revoke(app: State<'_, App>, auth: State<'_, auth::AuthState>, vendor: String, account: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.quota_share_signed(false, &vendor, &account, token.as_deref()).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
static ACCOUNTS_DESK: std::sync::LazyLock<ledger_accounts::Desk> = std::sync::LazyLock::new(Default::default);

#[cfg(feature = "gui")]
#[cfg(desktop)]
fn accounts_book() -> ledger_accounts::Accounts {
    ledger_accounts::Accounts::at(&person::home_here("ledger"))
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_roster(app: State<'_, App>, auth: State<'_, auth::AuthState>, kept: State<'_, quota_widget::kept::Kept>) -> Result<Value, String> {
    roster_now(&app, &auth, &kept).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn roster_now(app: &App, auth: &auth::AuthState, kept: &quota_widget::kept::Kept) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let still = auth.login_watch();
    let token = account::signing_token(&auth).await;
    let roster = r.acct_roster_signed(token.as_deref()).await?;
    let now = heartbeat::now_ms() as i64;
    if still() {
        kept.put(auth.status().email.as_deref(), &roster, now);
    }
    ACCOUNTS_DESK.remember(Box::new(still), &roster, now);
    Ok(roster)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn quota_widget_view(app: State<'_, App>, auth: State<'_, auth::AuthState>, kept: State<'_, quota_widget::kept::Kept>, lang: String, offset_min: i64, refresh: bool) -> Result<Value, String> {
    let status = auth.status();
    if !status.signed_in {
        return Ok(serde_json::json!({ "signed_in": false, "failed": false, "view": null }));
    }
    let email = status.email.as_deref();
    let now = heartbeat::now_ms() as i64;
    if kept.due(email, refresh, now) {
        if let Err(e) = roster_now(&app, &auth, &kept).await {
            elog!("quota widget: cannot read the account list: {e}");
            kept.fail(email);
        }
    }
    let (roster, failed) = kept.read(email);
    let ask = quota_widget::Ask { now, offset_min, lang: &lang, max_rows: quota_widget::DESK_ROWS };
    Ok(serde_json::json!({ "signed_in": true, "failed": failed, "view": roster.map(|r| quota_widget::view(&r, &ask)) }))
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn accounts_ledger_read(app: State<'_, App>) -> Result<Value, String> {
    if app.shot.is_some() {
        return Ok(serde_json::json!({"error": "no_snapshot"}));
    }
    tauri::async_runtime::spawn_blocking(|| accounts_book().read()).await.map_err(|e| e.to_string())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn accounts_ledger_save(app: State<'_, App>, rev: Value, quota: Value, partners: Value) -> Result<Value, String> {
    if app.shot.is_some() {
        return Ok(serde_json::json!({"ok": true, "kept": true}));
    }
    let save = move || ACCOUNTS_DESK.save(&accounts_book(), &rev, &quota, &partners, heartbeat::now_ms() as i64);
    tauri::async_runtime::spawn_blocking(save).await.map_err(|e| e.to_string())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_list(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, ask: Option<bool>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    if ask == Some(true) {
        return r.acct_ask_signed(&node, account::signing_token(&auth).await.as_deref()).await;
    }
    let token = account::signing_token_checked(&auth).await;
    if let Err(f) = &token {
        auth_notice::report_fail(*f);
    }
    acct_remote::remote_list(r.as_ref(), &node, token).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_request(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, email: String, vendor: Option<String>, client_id: Option<String>) -> Result<Value, String> {
    let token = account::signing_token_checked(&auth).await;
    if let Err(f) = &token {
        auth_notice::report_fail(*f);
    }
    acct_remote::remote_request(relay_of(&app)?.as_ref(), &node, &email, vendor.as_deref().unwrap_or("claude"), client_id.as_deref(), token).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_status(app: State<'_, App>, ids: Vec<String>) -> Result<Value, String> {
    acct_remote::remote_status(relay_of(&app)?.as_ref(), ids).await
}

/// 畫面來讀背景取到的切換指令（要確認的、已經切好的）。只讀記憶體，不打後台
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_pending() -> acct_remote::Inbox {
    acct_remote::inbox()   // async：切換進行中待辦表是鎖著的，不能卡在畫面那條執行緒上等
}

/// 背景取別台送來的切換指令（啟動後 5 秒起每 60 秒一次，門鈴響立刻取），不靠畫面（asn#2723）。
/// 有要確認的或剛切好的就通知畫面來讀；要確認的過了時間沒人讀就回報失敗。迴圈本體在 `acct_remote::run_incoming`（不掛 tauri，之後無視窗版共用），這裡只接畫面與 ui.log
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) fn start_acct_incoming(app: tauri::AppHandle, relay: std::sync::Arc<Relay>, data_dir: std::path::PathBuf, work_dir: std::path::PathBuf) {
    use tauri::Emitter;
    let log = move |line: String| {
        let _ = ui_log::append(&work_dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]);
    };
    tauri::async_runtime::spawn(acct_remote::run_incoming(relay, data_dir, acct_remote::ASK_ON_SCREEN, log, move || {
        let _ = app.emit("acct-incoming", ());
    }));
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_apply(app: State<'_, App>, id: String, confirmed: bool) -> Result<Value, String> {
    acct_remote::apply(relay_of(&app)?.as_ref(), &app.data_dir, id, confirmed).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_decline(app: State<'_, App>, id: String) -> Result<(), String> {
    acct_remote::decline(relay_of(&app)?.as_ref(), &app.data_dir, id).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn acct_remote_allow_get(app: State<'_, App>) -> bool {
    acct_remote::allow_switch(&app.data_dir)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn agent_setup_remote_allow_get(app: State<'_, App>) -> bool {
    agent_setup::switch::remote_allowed(&app.data_dir)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn agent_setup_remote_allow_set(app: State<'_, App>, on: bool) -> Result<(), String> {
    agent_setup::switch::set_remote_allowed(&app.data_dir, on)
}

/// 取本人簽章的函式（來源只有視窗程式的記憶體）。在安裝並登入的執行緒裡被呼叫（不是非同步工作執行緒），用 block_on 等權杖是安全的
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) fn agent_setup_token_fn(handle: &AppHandle) -> agent_setup::setup::TokenFn {
    let h = handle.clone();
    Arc::new(move || rt::block_on(async { account::signing_token(&h.state::<auth::AuthState>()).await }).filter(|t| !t.is_empty()))
}

/// 確認窗要給本人看的文字（固定）：做什麼、不做什麼
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn agent_setup_plan() -> &'static str {
    "將在這台電腦安裝官方的 Claude Code（從 downloads.claude.ai 下載，驗過雜湊與數位簽章，簽署者必須是 Anthropic, PBC），再把登入網址送到你的手機，由你在手機上授權。已經裝好的不會重裝，已經登入的不會重新登入。"
}

/// 人在這台電腦前按了取消：在目前這一步做完之後生效
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn agent_setup_cancel() {
    agent_setup::setup::request_cancel();
}
