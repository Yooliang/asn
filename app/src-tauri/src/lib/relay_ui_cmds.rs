//! 畫面用的中繼命令：頭像、寄信、對話歷史、夥伴操作、附件。
use super::*;

/// 某台設備上傳的大頭貼（名單只帶更新時間，圖按需取）。節點代號先驗格式才組網址
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_avatar(app: State<'_, App>, node: String) -> Result<Value, String> {
    if !identity::valid_id(&node) {
        return Err(format!("節點格式不對：{node}"));
    }
    relay_of(&app)?.api(&format!("avatar&node={}", relay::encode_component(&node)), None).await
}

/// 某位夥伴自己換的頭像（#446；名單的夥伴條目帶 avatar_updated_at 才會來取）。夥伴編號先驗格式（p_ 加 20 個十六進位字元）才組網址
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_partner_avatar(app: State<'_, App>, partner: String) -> Result<Value, String> {
    let ok = partner.len() == 22 && partner.starts_with("p_") && partner[2..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if !ok {
        return Err(format!("夥伴編號格式不對：{partner}"));
    }
    relay_of(&app)?.api(&format!("partner_avatar&partner={partner}"), None).await
}

/// 上傳（或 null＝移除）自己這台設備的大頭貼：格式與大小在這裡檢查，通過才送出；只能改自己的節點（後端由金鑰決定是誰）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_set_avatar(app: State<'_, App>, avatar: Option<String>) -> Result<Value, String> {
    if let Some(a) = &avatar {
        avatar::validate(a)?;
    }
    relay_of(&app)?.api("set_avatar", Some(serde_json::json!({ "avatar": avatar }))).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_send(app: State<'_, App>, auth: State<'_, auth::AuthState>, payload: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    // 人在視窗裡打的字：盡力帶登入憑證讓後台標成本人（取不到就照舊寄，不擋）
    let token = account::signing_token(&auth).await;
    r.send_signed(&payload, token.as_deref()).await
}

/// 「我和某夥伴」90 天內的往來（以後台為準，本機只當快取）。要登入憑證；沒登入或後台還沒支援就回錯，前端靜默沿用本機快取
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_chat_history(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, agent: Option<String>, partner_id: Option<String>, before: Option<String>, limit: Option<u64>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.chat_history(&node, agent.as_deref().unwrap_or(""), partner_id.as_deref(), before.as_deref(), limit, token.as_deref()).await
}

/// 已讀多端同步（設計見 docs/design/READ-SYNC.md）：送出這台的已讀位置、取回整個帳號的。電腦與手機共用；要本人簽章，沒登入回錯（不打後台），舊後台回 404，前端都靜默
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_read_sync(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.read_sync_signed(&body, token.as_deref()).await
}

/// 可被接班的夥伴清單（#153，要登入）。沒登入或後台還沒支援就回錯，前端不顯示「接班」選項
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_partner_list(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_list(token.as_deref()).await
}

/// 新設備第一次連上時「是不是取代舊的」的卡片（#1860 H，要本人簽章；電腦與手機共用）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_device_replace_candidates(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_replace_candidates(token.as_deref()).await
}

/// 取代舊設備（#1860 H）：舊的移到「已移除的設備」、新的沿用舊名字
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_device_replace(app: State<'_, App>, auth: State<'_, auth::AuthState>, new: String, old: String) -> Result<Value, String> {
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
pub(super) async fn relay_device_replace_dismiss(app: State<'_, App>, auth: State<'_, auth::AuthState>, new: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_replace_dismiss(&new, token.as_deref()).await
}

/// 指定「新視窗是某某的接班」（#153，要本人簽章）：夥伴 ID 沿用前任
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_partner_succeed(app: State<'_, App>, auth: State<'_, auth::AuthState>, predecessor: String, node: String, name: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_succeed(&predecessor, &node, &name, token.as_deref()).await
}

/// 電腦版名單右鍵管理夥伴視窗（詳情、改名、關閉、換班接手、喚醒）：和手機同一個後台動作，要本人簽章；沒登入回錯，不打後台。回 { id }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_partner_op(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_op_signed(&body, token.as_deref()).await
}

/// 電腦版名單右鍵「封存」「取消封存」：記在帳號層（同租戶所有設備同步），要本人簽章；沒登入回錯，不打後台。回 { ok, archived }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_partner_archive(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    let res = r.partner_archive_signed(&body, token.as_deref()).await;
    if res.is_ok() {
        // 封存狀態在後台：請這台的收發室馬上重查，把剛封存的夥伴從「重開機後接回」的存檔拿掉（取消封存也一樣重查）
        bridge::known::request_archive_refresh();
    }
    res
}

/// 電腦版名單用量列的「重新起算」：起算點記在後台（以夥伴為單位，換視窗不重算），要本人簽章；沒登入回錯，不打後台。回 { ok, since_at, since_total }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_partner_usage_since(app: State<'_, App>, auth: State<'_, auth::AuthState>, body: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_usage_since_signed(&body, token.as_deref()).await
}

/// 查管理操作的進度（最多 20 筆）。要本人簽章；沒登入回錯，不打後台。回 { ops: [...] }
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_partner_ops(app: State<'_, App>, auth: State<'_, auth::AuthState>, ids: Vec<String>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.partner_ops_signed(&ids, token.as_deref()).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_sent_status(app: State<'_, App>, ids: Vec<String>) -> Result<Value, String> {
    let rows = relay_of(&app)?.sent_status(&ids).await?;
    Ok(serde_json::json!({ "status": rows }))
}

/// 寄照片：前端已壓縮成 webp；格式與大小在 attach.rs 檢查，通過才依序要上傳網址、上傳、確認、寄信（金鑰只在這裡）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_send_attachment(app: State<'_, App>, auth: State<'_, auth::AuthState>, payload: Value) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    attach::send_attachment_signed(&r, &reqwest::Client::new(), &payload, token.as_deref()).await
}

/// 附件快取清空了：通知所有視窗把記在記憶體裡的圖丟掉（ui/lib/photo/photo.mjs 的 shownPhotos）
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
pub(super) async fn relay_attachment_fetch(app: State<'_, App>, auth: State<'_, auth::AuthState>, handle: AppHandle, id: String, expires_at: Option<u64>) -> Result<Value, String> {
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
pub(super) struct SaveDir(pub(super) std::sync::Mutex<Option<PathBuf>>);

/// 另存：跳出系統「另存新檔」對話框（預設＝上次存的資料夾，第一次是「下載\ASN」；預設檔名＝附件原檔名），
/// 使用者選好才下載、存到他選的那個路徑；按取消就不下載。回存檔路徑，取消回 null。
/// `name` 只是預設檔名的建議（外部資料，Rust 端清理過）；寫檔位置只來自對話框。
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_attachment_save(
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
pub(super) fn relay_attachment_reveal(dir_state: State<'_, SaveDir>) -> Result<(), String> {
    let dir = dir_state.0.lock().ok().and_then(|g| g.clone()).ok_or("還沒有存過檔案")?;
    open_in_file_manager(&dir)
}
