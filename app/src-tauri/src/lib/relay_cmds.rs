//! 與中繼站（後台）往來的命令：收信、群組、邀請、開窗請求、帳號回報。
use super::*;

pub(crate) fn relay_of(app: &App) -> Result<Arc<Relay>, String> {
    app.relay.clone().ok_or_else(|| app.init_error.clone().unwrap_or_else(|| "尚未連上 ASN".into()))
}

/// 一定要本人簽章的後台動作（終端請求、權限框、指紋 QR 這幾組共用）：沒登入就回 `need_login`，不打後台
#[cfg(feature = "gui")]
pub(crate) async fn api_signed_by_owner(app: &App, auth: &auth::AuthState, doing: &str, action: &str, body: Option<Value>) -> Result<Value, String> {
    let r = relay_of(app)?;
    let token = crate::account::signing_token(auth).await;
    r.signed_required(action, body, token.as_deref(), crate::err_code::signed_out(doing)).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn perm_req_list(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    api_signed_by_owner(&app, &auth, "不能回答權限提示", "perm_req_list", None).await
}

/// 本人按了一個選項：只有編號、數字、雜湊，沒有文字欄位
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn perm_req_decide(app: State<'_, App>, auth: State<'_, auth::AuthState>, id: String, choice_n: i64, hash: String) -> Result<Value, String> {
    let body = crate::relay::build_perm_decide_body(&id, choice_n, &hash)?;
    api_signed_by_owner(&app, &auth, "不能回答權限提示", "perm_req_decide", Some(body)).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn perm_req_reply(app: State<'_, App>, auth: State<'_, auth::AuthState>, id: String, code: String) -> Result<Value, String> {
    let code = zeroize::Zeroizing::new(code);
    let listing = api_signed_by_owner(&app, &auth, "不能回答權限提示", "perm_req_list", None).await?;
    let body = crate::login_code_reply::reply_body(&id, &listing, &code)?;
    api_signed_by_owner(&app, &auth, "不能回答權限提示", "perm_req_reply", Some(body)).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn secret_req_pending(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = crate::account::signing_token(&auth).await;
    crate::secret_remote::confirm::list_for_ui(r.as_ref(), token.as_deref()).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn secret_req_reply(app: State<'_, App>, auth: State<'_, auth::AuthState>, id: String, secret: Option<String>) -> Result<(), String> {
    let r = relay_of(&app)?;
    let token = crate::account::signing_token(&auth).await;
    crate::secret_remote::confirm::answer_from_ui(r.as_ref(), token.as_deref(), &id, secret.map(zeroize::Zeroizing::new)).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_list(app: State<'_, App>) -> Result<Value, String> {
    relay_of(&app)?.list().await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_inbox(app: State<'_, App>) -> Result<Value, String> {
    relay_of(&app)?.inbox().await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_ack(app: State<'_, App>, ids: Vec<String>) -> Result<Value, String> {
    relay_of(&app)?.ack(&ids).await
}

/// 群組列表（GET room_list）：有登入就帶本人簽章，後台才會把本人在跨租戶群組的成員身分一起列出
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_rooms(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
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
pub(super) async fn relay_group(app: State<'_, App>, auth: State<'_, auth::AuthState>, action: String, body: Value) -> Result<Value, String> {
    let token = account::signing_token(&auth).await;
    relay_of(&app)?.group_signed(&action, &body, token.as_deref()).await
}

/// 讀群組訊息（電腦版對話用）：有登入就帶本人簽章；一定帶 since；mark＝讀完標已讀
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_room_read(app: State<'_, App>, auth: State<'_, auth::AuthState>, room: String, agent: Option<String>, since: u64, limit: Option<u64>, mark: bool) -> Result<Value, String> {
    let token = account::signing_token(&auth).await;
    relay_of(&app)?.room_read_as(&room, agent.as_deref(), since, limit, mark, token.as_deref()).await
}

/// 在群組發言（電腦版對話用）：要本人簽章，沒登入回錯、不打後台
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_room_post(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let token = account::signing_token(&auth).await;
    relay_of(&app)?.room_post_signed(&body, token.as_deref()).await
}

#[cfg(feature = "gui")]
#[derive(Default)]
pub(super) struct InviteInbox(pub(super) std::sync::Mutex<Option<String>>);

#[cfg(feature = "gui")]
fn pending_dir(app: &App) -> Option<&std::path::Path> {
    app.shot.is_none().then_some(app.data_dir.as_path())
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) fn invite_pending(app: State<'_, App>, inbox: State<'_, InviteInbox>) -> Option<String> {
    match inbox.0.lock() {
        Ok(mut g) => {
            let in_memory = g.take();
            let on_disk = pending_dir(&app).and_then(|dir| invite_link::take_pending(dir, heartbeat::now_ms()));
            in_memory.or(on_disk)
        }
        Err(e) => {
            elog!("[ASN] 邀請暫存鎖壞了，改取落盤那一份：{e}");
            pending_dir(&app).and_then(|dir| invite_link::take_pending(dir, heartbeat::now_ms()))
        }
    }
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) fn invite_peek(app: State<'_, App>, inbox: State<'_, InviteInbox>) -> Option<String> {
    match inbox.0.lock() {
        Ok(g) => {
            let in_memory = g.clone();
            let on_disk = pending_dir(&app).and_then(|dir| invite_link::peek_pending(dir, heartbeat::now_ms()));
            in_memory.or(on_disk)
        }
        Err(e) => {
            elog!("[ASN] 邀請暫存鎖壞了，改讀落盤那一份：{e}");
            pending_dir(&app).and_then(|dir| invite_link::peek_pending(dir, heartbeat::now_ms()))
        }
    }
}

#[cfg(feature = "gui")]
pub(super) fn deliver_invite(app: &tauri::AppHandle, link: invite_link::InviteLink) {
    use tauri::{Emitter, Manager};
    let code = link.payload().to_string();
    let state = app.try_state::<App>();
    if state.is_none() {
        elog!("[ASN] 邀請落盤還沒就緒，邀請只放記憶體與畫面事件，行程重開後可能要重新點連結");
    }
    if let invite_link::InviteLink::Malformed(raw) = &link {
        if let Some(a) = state.as_ref() {
            ui_log::log_info(&a.work_dir, &format!("{}，已請畫面提示使用者", invite_link::malformed_note(raw)));
        }
    }
    let inbox = app.try_state::<InviteInbox>();
    if inbox.is_none() {
        elog!("[ASN] 邀請暫存還沒就緒，邀請只靠落盤與畫面事件");
    }
    let mut guard = match inbox.as_ref().map(|i| i.0.lock()) {
        Some(Ok(g)) => Some(g),
        Some(Err(e)) => {
            elog!("[ASN] 邀請暫存鎖壞了，改只落盤保底：{e}");
            None
        }
        None => None,
    };
    if let Some(g) = guard.as_mut() {
        **g = Some(code.clone());
    }
    if let Some(a) = state.as_ref() {
        if let Some(dir) = pending_dir(&**a) {
            if let Err(e) = invite_link::save_pending(dir, &code, heartbeat::now_ms()) {
                elog!("[ASN] 邀請碼落盤失敗，行程重開後可能要重新點連結：{e}");
            }
        }
    }
    drop(guard);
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
fn launch_ui_log(dir: std::path::PathBuf) -> impl Fn(String) {
    move |line: String| { let _ = ui_log::append(&dir, &[format!("{} info [ASN] {line}", quota_core::iso_secs(heartbeat::now_ms() as i64))]); }
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_launch(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    launch::relay_launch(r.as_ref(), body, token.as_deref(), &launch_ui_log(app.work_dir.clone())).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_launchers(app: State<'_, App>, auth: State<'_, auth::AuthState>, ids: Option<Vec<String>>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    launch::relay_launchers(r.as_ref(), ids, token.as_deref()).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_launch_cancel(app: State<'_, App>, auth: State<'_, auth::AuthState>, id: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    launch::relay_launch_cancel(r.as_ref(), &id, token.as_deref(), &launch_ui_log(app.work_dir.clone())).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_remote_report(app: State<'_, App>) -> Result<Value, String> {
    let relay = relay_of(&app)?;
    report_accounts(relay, app.work_dir.clone()).await
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn acct_local_quota(app: State<'_, App>) -> Result<Vec<Value>, String> {
    let work_dir = app.work_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let now_ms = heartbeat::now_ms() as i64;
        let others = acct_remote::other_logins(&work_dir);
        let quotas = claude_quota::report_windows(&claude_accounts::claude_home(), crate::claude_dirs::env_value(), now_ms);
        let gemini = gemini_quota::report_rows(&gemini_quota::load_all(&identity::home_dir()), now_ms);
        let extras = quota_readers::report_extras(now_ms);
        acct_remote::local_rows(&claude_accounts::local_list(), others.codex.as_ref(), &quotas, &others.grok, &others.codex_windows, &gemini, &extras)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn report_accounts(relay: Arc<Relay>, work_dir: std::path::PathBuf) -> Result<Value, String> {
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
static LOGIN_FAILED_TOLD: acct_remote::LoginTold = acct_remote::LoginTold::new();

#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn login_failed_now(relay: &Arc<Relay>, list: &[claude_accounts::AccountInfo]) -> bool {
    let ctx = login_watch::NoticeCtx {
        email: list.iter().find(|a| a.current).map(|a| a.email.clone()).unwrap_or_default(),
    };
    let notifier = login_watch::RelayNotifier { relay: relay.clone() };
    let failed = tauri::async_runtime::spawn_blocking(move || login_watch::tick_real(heartbeat::now_ms() as i64, &ctx, &notifier)).await.unwrap_or(false);
    failed || claude_screen_says_login()
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn login_turned(relay: Arc<Relay>) -> bool {
    match tauri::async_runtime::spawn_blocking(claude_accounts::local_list).await {
        Ok(list) => LOGIN_FAILED_TOLD.differs(login_failed_now(&relay, &list).await),
        Err(_) => true,
    }
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) async fn collect_and_report(relay: Arc<Relay>, work_dir: std::path::PathBuf, write: &(impl Fn(String) + Sync)) -> Result<Value, String> {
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
    let others = tauri::async_runtime::spawn_blocking(move || acct_remote::other_logins(&work_dir)).await.unwrap_or_default();
    let quotas = tauri::async_runtime::spawn_blocking(|| claude_quota::report_windows(&claude_accounts::claude_home(), crate::claude_dirs::env_value(), heartbeat::now_ms() as i64)).await.unwrap_or_default();
    let gemini = tauri::async_runtime::spawn_blocking(|| gemini_quota::report_rows(&gemini_quota::load_all(&identity::home_dir()), heartbeat::now_ms() as i64)).await.unwrap_or_default();
    let login_failed = login_failed_now(&relay, &list).await;
    let sub = tauri::async_runtime::spawn_blocking(|| {
        let home = claude_accounts::claude_home();
        let cfg_env = crate::claude_dirs::env_value();
        (claude_quota::live_email(&home, cfg_env.clone()), claude_quota::claude_subscription(&home, cfg_env).0)
    })
    .await
    .unwrap_or((None, claude_accounts::Sub::Unknown));
    let quota_fail = tauri::async_runtime::spawn_blocking(|| claude_quota::report_fail(&claude_accounts::claude_home(), crate::claude_dirs::env_value(), heartbeat::now_ms() as i64)).await.unwrap_or(None);
    let sending = acct_remote::report(relay.as_ref(), &list, others.codex.as_ref(), &quotas, &others.grok, &others.codex_windows, &gemini, login_failed, sub, quota_fail.as_ref(), write);
    LOGIN_FAILED_TOLD.send(login_failed, sending).await
}
