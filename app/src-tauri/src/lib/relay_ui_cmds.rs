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

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_device_web_sessions(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_web_sessions(token.as_deref()).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_device_web_logout(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_web_logout(&node, token.as_deref()).await
}

#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_device_web_logout_all(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let token = account::signing_token(&auth).await;
    r.device_web_logout_all(token.as_deref()).await
}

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

/// 在 ASN 裡看（放大看照片、文件預覽）：先讀附件快取；沒有才換短效下載網址、下載、檢查，回前端能直接用的 data URL（只有寄件人與收件人換得到網址）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn relay_attachment_fetch(app: State<'_, App>, auth: State<'_, auth::AuthState>, handle: AppHandle, id: String, expires_at: Option<u64>) -> Result<Value, String> {
    let r = relay_of(&app)?;
    let cache = attach_cache_of(&handle, &app, &auth);
    let d = attach_cache::fetch(cache.as_ref(), &r, &reqwest::Client::new(), &id, expires_at).await?;
    let data_url = attach::view_data_url(&d.mime, &d.bytes)?;
    Ok(serde_json::json!({ "name": d.name, "mime": d.mime, "data_url": data_url }))
}

/// 另存新檔的記憶：上次存的資料夾（下次對話框的預設位置）。只在 Rust 端，前端拿不到、也不能設定。
#[cfg(desktop)]
#[derive(Default)]
pub(super) struct SaveDir(pub(super) std::sync::Mutex<Option<PathBuf>>);

/// 另存：跳出系統「另存新檔」對話框（預設＝上次存的資料夾，第一次是「下載\ASN」；預設檔名＝附件原檔名），
/// 使用者選好才下載、存到他選的那個路徑；按取消就不下載。回存檔路徑，取消回 null。
/// `name` 只是預設檔名的建議（外部資料，Rust 端清理過）；寫檔位置只來自對話框。
/// 存好後把（附件編號, 路徑）記進存檔位置表（#2746）；記不下來只寫 log，不影響存檔。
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
        let d = downloads(handle.path().download_dir().ok(), &identity::home_dir()).join("ASN");
        if let Err(e) = std::fs::create_dir_all(&d) {
            elog!("[另存] 建不了預設的存檔資料夾：{e}");
        }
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
        remember_saved(&app.work_dir, &id, &p);
        p.display().to_string()
    }))
}

#[cfg(all(feature = "gui", desktop))]
fn downloads(system: Option<PathBuf>, home: &Path) -> PathBuf {
    system.filter(|d| d.is_absolute() && d != home).unwrap_or_else(|| home.join("Downloads"))
}

#[cfg(all(test, feature = "gui", desktop))]
mod downloads_tests {
    use super::*;

    #[test]
    fn 用系統設定的下載資料夾_沒有設定才用_downloads() {
        let home = Path::new(if cfg!(windows) { r"C:\Users\me" } else { "/home/me" });
        let moved = home.join("下載");
        assert_eq!(downloads(Some(moved.clone()), home), moved);
        for none in [None, Some(home.to_path_buf()), Some(PathBuf::from("下載"))] {
            assert_eq!(downloads(none, home), home.join("Downloads"));
        }
    }
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
fn remember_saved(work_dir: &Path, id: &str, path: &Path) {
    let Some(file) = saved_loc::table_path(work_dir) else {
        elog!("[存檔位置] 沒有機器資料夾，這次存檔不記錄");
        return;
    };
    if let Err(e) = saved_loc::record_path(&file, id, path, saved_loc::now_secs(), &|m| elog!("{m}")) {
        elog!("{e}");
    }
}

/// 這些附件存過的檔現在還在不在（#2746）：只回「有記錄」的附件（沒記錄＝從沒存過），狀態是 here（還在原位）、moved（已被移動或刪除）、
/// unknown（查不準：逾時、讀不到）。前端只帶附件編號、拿不到路徑；每批最多 50 筆、整個查詢 2 秒總逾時（細節在 saved_loc）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_attachment_saved_state(app: State<'_, App>, ids: Vec<String>) -> Result<Vec<saved_loc::SavedState>, String> {
    let Some(file) = saved_loc::table_path(&app.work_dir) else { return Ok(Vec::new()) };
    tokio::task::spawn_blocking(move || saved_loc::saved_states(&file, &ids, &|m| elog!("{m}"))).await.map_err(|e| {
        elog!("[存檔位置] 背景查詢失敗：{e}");
        "暫時查不到存檔位置".to_string()
    })
}

/// 「開啟資料夾」與「開啟檔案」共用：用附件編號在存檔位置表查出要交給系統開的路徑（`pick` 是 saved_loc 的 `reveal_dir` 或 `open_target`）。
/// 在背景執行緒做（網路磁碟可能卡）；錯誤都是白話、不含路徑，原因寫 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
async fn saved_target(app: &App, id: String, pick: fn(&Path, &str, &dyn Fn(&str)) -> Result<PathBuf, String>) -> Result<PathBuf, String> {
    let file = saved_loc::table_path(&app.work_dir).ok_or("還沒有存過這個檔案")?;
    tokio::task::spawn_blocking(move || pick(&file, &id, &|m| elog!("{m}"))).await.map_err(|e| {
        elog!("[存檔位置] 背景查詢失敗：{e}");
        "暫時查不到這個檔案，請稍後再試".to_string()
    })?
}

/// 開啟資料夾（#2746）：前端只帶附件編號，路徑由 Rust 用編號查「存到哪」的記錄；檔案還在原位才開它的上一層資料夾
/// （只開資料夾，不選取、不執行檔案）。檔案不在或沒記錄回白話錯誤，原因寫 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_attachment_reveal(app: State<'_, App>, id: String) -> Result<(), String> {
    let dir = saved_target(&app, id, saved_loc::reveal_dir).await?;
    open_in_file_manager(&dir).map_err(|e| {
        elog!("[存檔位置] 開不了資料夾：{e}");
        "開不了資料夾，請稍後再試".to_string()
    })
}

/// 開啟檔案（#2746 第二版，只有電腦）：和 `relay_attachment_reveal` 同一套——前端只帶附件編號，路徑由 Rust 用編號查記錄；
/// 只有「檔案還在原位、是一般檔案（不是資料夾或連結）、副檔名在放行清單」才交給系統用預設程式開（`open_with_system`，不經 shell）。
/// 不放行或不在原位回白話錯誤，原因寫 log
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn relay_attachment_open(app: State<'_, App>, id: String) -> Result<(), String> {
    let path = saved_target(&app, id, saved_loc::open_target).await?;
    open_with_system(&path).map_err(|e| {
        elog!("[存檔位置] 開不了檔案：{e}");
        "開不了這個檔案，請稍後再試".to_string()
    })
}
