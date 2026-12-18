//! 看別台畫面的後端：配對、本機後端、被看的狀態、設備金鑰與已知設備命令。
use super::*;

/// 本人簽章的權杖（看別台畫面的發起與回報要用）
#[cfg(feature = "gui")]
pub(super) async fn pair_token(auth: &auth::AuthState) -> Result<String, String> {
    account::signing_token(auth).await.filter(|t| !t.is_empty()).ok_or_else(|| crate::err_code::signed_out(""))
}

/// 看別台畫面（D）用的真實後端：本人簽章的權杖、設備金鑰、後台、認得的電腦。電腦與手機共用
#[cfg(feature = "gui")]
pub(super) struct LiveBackend {
    pub(super) app: AppHandle,
    pub(super) relay: Arc<Relay>,
    pub(super) data_dir: std::path::PathBuf,
}

/// 驗過 T 的簽章後記住那台（看的那台專用；守門測試只允許這裡與 start_remote_view、start_view_poller）
#[cfg(feature = "gui")]
pub(super) fn view_backend_see(dir: &std::path::Path, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<device_id::Tofu, String> {
    device_id::live::see(dir, node, name, sign_pub, now_ms)
}

#[cfg(all(target_os = "android", feature = "gui"))]
impl LiveBackend {
    pub(super) fn new(app: AppHandle, relay: Arc<Relay>, data_dir: std::path::PathBuf) -> Self {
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
        async move { relay.signed_required(&action, Some(body), Some(&token), crate::err_code::signed_out("")).await }
    }
    fn known(&self) -> Result<device_id::KnownPeers, String> {
        device_id::live::known(&self.data_dir)
    }
    fn see(&self, node: &str, name: &str, sign_pub: &str, now_ms: u64) -> Result<device_id::Tofu, String> {
        view_backend_see(&self.data_dir, node, name, sign_pub, now_ms)
    }
    fn trust_signed(&self, node: &str, label: &str, sign_pub: &str) {
        if let Err(e) = device_id::live::trust_signed(&self.data_dir, node, label, sign_pub, auth::now_ms()) {
            elog!("[ASN] 記不下帶本人證明的設備：{e}");
        }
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
pub(super) struct LiveSink {
    pub(super) app: AppHandle,
    pub(super) label: String,
}

#[cfg(all(target_os = "android", feature = "gui"))]
impl LiveSink {
    pub(super) fn new(app: AppHandle, label: String) -> Self {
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
pub(super) fn device_known_list(app: State<'_, App>) -> Result<Value, String> {
    device_id::live::view(&app.data_dir)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn device_known_challenge(app: State<'_, App>, node: String) -> Result<Value, String> {
    crate::known_ask::challenge(&app.data_dir, &node)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn device_known_answer(app: State<'_, App>, handle: AppHandle, id: String, pick: i64) -> Result<String, String> {
    let node = crate::known_ask::node_of(&id);
    let out = crate::known_ask::answer(&app.data_dir, &id, pick)?;
    if out != "right" {
        return Ok(out);
    }
    let known = device_id::live::known(&app.data_dir)?;
    let Some(peer) = node.and_then(|n| known.peer(&n).cloned()) else { return Ok("not_ready".to_string()) };
    let allowed = input_consent::ask_known_ok(&handle, &peer.name, &peer.node, &peer.sign_pub).await;
    let kept = crate::known_ask::confirm_passed(&app.data_dir, &id, |_| allowed)?;
    let said = if !allowed { "cancel" } else if kept { "done" } else { "not_ready" };
    Ok(said.to_string())
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn device_known_forget(app: State<'_, App>, node: String) -> Result<bool, String> {
    device_id::live::forget(&app.data_dir, &node)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn device_known_restore(app: State<'_, App>, node: String) -> Result<bool, String> {
    device_id::live::allow_again(&app.data_dir, &node)
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn device_rename(app: State<'_, App>, auth: State<'_, auth::AuthState>, node: String, name: String) -> Result<Value, String> {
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
pub(super) async fn device_known_login_ok(app: State<'_, App>, handle: AppHandle, node: String, on: bool) -> Result<bool, String> {
    if on {
        let peer = device_id::live::known(&app.data_dir)?.peer(&node).cloned().ok_or("不認得這台")?;
        if !input_consent::ask_login_ok(&handle, &peer.name, &peer.node, &peer.sign_pub, peer.signed).await {
            return Ok(false);
        }
        return device_id::live::set_login_ok(&app.data_dir, &node, true, Some(&peer.sign_pub));
    }
    device_id::live::set_login_ok(&app.data_dir, &node, false, None)
}

/// 設定頁「認得的電腦」上方：這台自己的指紋前 8 碼，讓本人拿去和手機上顯示的比對（唯讀；還沒有設備金鑰時會先建）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn device_own_fingerprint(app: State<'_, App>) -> Result<String, String> {
    let k = device_id::live::key_async(&app.data_dir).await?;
    // 給手機核對用：完整 16 碼（畫面每 4 個一組顯示），不是只有前 8 碼
    Ok(device_id::fingerprint(&k.public_b64()))
}

/// 設定頁「認得的電腦」：把這台自己的節點與指紋排成 QR code 的格子（{ size, rows }，rows 每列一個字串、'1' 是深色），給手機用相機掃來核對（唯讀）
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn device_own_fingerprint_qr(app: State<'_, App>) -> Result<Value, String> {
    let k = device_id::live::key_async(&app.data_dir).await?;
    fp_scan::qr_rows(&app.node, &device_id::fingerprint(&k.public_b64()))
}

#[cfg(feature = "gui")]
pub(super) fn start_device_key_publish(relay: std::sync::Arc<Relay>, data_dir: std::path::PathBuf) {
    tauri::async_runtime::spawn(publish_signed_when_signed_in(relay.clone(), data_dir.clone()));
    tauri::async_runtime::spawn(async move { device_id::live::publish_until_ok(relay.as_ref(), &data_dir).await });
}

#[cfg(feature = "gui")]
async fn publish_signed_when_signed_in(relay: std::sync::Arc<Relay>, data_dir: std::path::PathBuf) {
    let Some(app) = AUTH_APP.get() else {
        elog!("沒有視窗控制把手，不上傳帶本人證明的設備公鑰");
        return;
    };
    let mut done: Option<String> = None;
    loop {
        let auth = app.state::<auth::AuthState>();
        let status = auth.status();
        let account = status.signed_in.then(|| status.email.unwrap_or_default());
        if account.is_none() {
            done = None;
        }
        let mut wait = device_id::live::SIGNED_PUBLISH_CHECK;
        if device_id::live::needs_signed_publish(done.as_deref(), account.as_deref()) {
            let sent = match account::signing_token(auth.inner()).await {
                Some(t) => device_id::live::publish_signed(relay.as_ref(), &data_dir, &t).await,
                None => Err("拿不到登入憑證".to_string()),
            };
            match sent {
                Ok(()) => done = account,
                Err(e) => {
                    elog!("上傳帶本人證明的設備公鑰失敗：{e}");
                    wait = device_id::live::SIGNED_PUBLISH_RETRY;
                }
            }
        }
        tokio::time::sleep(wait).await;
    }
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[derive(Default)]
pub(super) struct BeingViewed {
    /// 觀看編號 → 那一條連線。夥伴代號讓畫面認出是哪位夥伴（不靠視窗名）；後台沒帶（舊列）就是 None
    pub(super) open: std::sync::Mutex<std::collections::HashMap<String, ViewedEntry>>,
}

/// 一條被看的連線：（誰、哪個視窗、本人按結束、是不是打字、夥伴代號）
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) type ViewedEntry = (String, String, Arc<std::sync::atomic::AtomicBool>, bool, Option<partner::id::PartnerId>);

/// 「正在被看」事件裡的一筆（畫面讀 id、who、window、input、partnerId；後台沒帶夥伴代號的舊列，partnerId 是 null）
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub(super) fn being_viewed_row(id: &str, entry: &ViewedEntry) -> Value {
    let (who, win, _, input, partner_id) = entry;
    serde_json::json!({ "id": id, "who": who, "window": win, "input": input, "partnerId": partner_id })
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
impl BeingViewed {
    /// 通知畫面，並把視窗叫出來：「正在被看」不能被藏住
    pub(super) fn publish(&self, app: &AppHandle) {
        let list: Vec<Value> = self.open.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|(id, entry)| being_viewed_row(id, entry)).collect();
        let _ = app.emit("term-being-viewed", &list);
        if !list.is_empty() {
            if let Some(w) = app.get_webview_window("list") {
                let _ = w.unminimize();
                let _ = w.show();
            }
        }
    }
}
