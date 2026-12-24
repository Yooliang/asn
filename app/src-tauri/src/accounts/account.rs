//! 登入帳號的動作：呼叫後台的 account_bootstrap／node_create／node_claim，並把新節點金鑰存成本機檔案。
//! 登入憑證只在這裡用（Authorization 標頭）；節點金鑰只經過這裡一次（寫進 ~/.asn/<節點>.key，不回前端、不進 log）。
use crate::auth::{self, AuthState, AuthStatus};
use crate::{identity, App};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, State};

/// 後台回的錯誤碼 → 給人看的話
pub fn error_text(code: &str) -> String {
    match code {
        "unauthorized" => "登入已失效，請重新登入",
        "tenant_not_yours" => "這個節點還在舊的 ASN 帳號空間底下，要等舊租戶認領到你的帳號",
        "already_claimed" => "這個節點已經被別的帳號認領了",
        "invalid_key" => "這台電腦的節點金鑰後台不認得（可能已被換掉）",
        "too_many" => "這個帳號的電腦數量已達上限",
        "tenant_inactive" => "這個帳號目前停用中",
        "bad_request" => crate::relay::BAD_REQUEST_TEXT,
        "internal" => "後台暫時有問題，請稍後再試",
        "not_found" => "找不到這台設備（它不在你的帳號底下）",
        "asn_offline" => "電腦上的 ASN 目前沒有開著，等它上線再試",
        "rate_limited" => "剛剛更新失敗，請稍候一分鐘再試",
        _ => "後台沒有接受這個要求",
    }
    .to_string()
}

/// 帳號動作失敗：code＝後台回的錯誤碼（連不上時是空字串），text＝給人看的話
#[derive(Debug)]
pub struct CallErr {
    pub code: String,
    pub text: String,
}
impl From<CallErr> for String {
    fn from(e: CallErr) -> String {
        e.text
    }
}

pub async fn call(client: &reqwest::Client, relay_url: &str, token: &str, action: &str, node_key: Option<&str>, body: Value) -> Result<Value, CallErr> {
    call_via(crate::relay::entry_global(), client, relay_url, token, action, node_key, body).await
}

pub(crate) async fn call_via(entry: &crate::relay::Entry, client: &reqwest::Client, relay_url: &str, token: &str, action: &str, node_key: Option<&str>, body: Value) -> Result<Value, CallErr> {
    let net = |t: &str| CallErr { code: String::new(), text: t.to_string() };
    let relay_url = entry.current(relay_url);
    let mut rb = client
        .post(format!("{relay_url}?action={action}"))
        .timeout(std::time::Duration::from_secs(30))
        .header("authorization", format!("Bearer {token}"))
        .json(&body);
    if let Some(k) = node_key {
        rb = rb.header("x-relay-key", k);
    }
    let r = rb.send().await.map_err(|_| {
        entry.failed(&relay_url, None, "");
        net("連不上後台，請檢查網路")
    })?;
    let status = r.status();
    let text = r.text().await.map_err(|_| net("讀不到後台的回應"))?;
    entry.failed(&relay_url, Some(status.as_u16()), &text);
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if status.is_success() {
        return Ok(v);
    }
    let code = v.get("error").and_then(Value::as_str).unwrap_or("");
    Err(CallErr { code: code.to_string(), text: error_text(code) })
}

// ---------- 「暫時不登入」的記號 ----------

const SKIP_FILE: &str = "login_skipped";

/// 使用者在登入畫面按過「暫時不登入」（只在這台已有節點金鑰時才有這個選項）
pub fn login_skipped(data_dir: &Path) -> bool {
    data_dir.join(SKIP_FILE).exists()
}
pub fn set_login_skipped(data_dir: &Path, on: bool) -> Result<(), String> {
    let f = data_dir.join(SKIP_FILE);
    if on {
        crate::settings::atomic::write(&f, b"1", crate::settings::atomic::SETTINGS).map_err(|e| format!("存不了設定：{e}"))
    } else {
        match std::fs::remove_file(&f) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("清不掉設定：{e}")),
        }
    }
}

/// 啟動時要不要先顯示登入畫面：沒有節點金鑰一定要；有金鑰但沒登入，除非使用者選了「暫時不登入」
pub fn needs_login(has_node: bool, signed_in: bool, skipped: bool) -> bool {
    !has_node || (!signed_in && !skipped)
}

/// 綁定結果給前端的樣子
#[derive(Serialize, Debug, PartialEq)]
pub struct BindOutcome {
    /// created＝新建節點（稍後重新啟動）；bound＝已綁到帳號；pending＝這台沒擋，但還沒綁到
    pub state: &'static str,
    pub note: String,
    /// 綁定成功但自動重新啟動失敗時的白話提示（#2204）；平常不出現。畫面收到要顯示它、不能直接進名單（新金鑰還沒載入）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restart_failed: Option<String>,
}

/// 綁定已成功（created）但重新啟動失敗給畫面的白話提示；原始錯誤在 relaunch_and_exit 已寫進 ui.log
pub const BIND_RESTART_FAILED_TEXT: &str = "已經綁定好了，但 ASN 沒能自動重新開啟，請自己關閉後再重新開啟。";

/// 綁定結果加上重新啟動的結果：created 且重啟失敗時，仍回 created（綁定已成功），另附提示，不把綁定結果吃掉
pub fn with_restart_result(mut out: BindOutcome, restart: Result<(), String>) -> BindOutcome {
    if out.state == "created" && restart.is_err() {
        out.restart_failed = Some(BIND_RESTART_FAILED_TEXT.to_string());
    }
    out
}

/// 有節點金鑰時 node_claim 的結果 → 綁定結果。任何失敗都不擋使用（tenant_not_yours＝舊租戶還沒被認領，之後每次啟動再試）
pub fn claim_outcome(r: Result<Value, CallErr>) -> BindOutcome {
    match r {
        Ok(v) if v.get("already").and_then(Value::as_bool) == Some(true) => BindOutcome { state: "bound", note: "這台電腦本來就在你的帳號底下".into(), restart_failed: None },
        Ok(_) => BindOutcome { state: "bound", note: "已把這台電腦連到你的帳號".into(), restart_failed: None },
        Err(e) => BindOutcome { state: "pending", note: if e.code == "tenant_not_yours" { "這台電腦尚未綁到你的帳號（認領後會自動完成）".into() } else { e.text }, restart_failed: None },
    }
}

// ---------- 本機檔案 ----------

/// 讀不到設備名稱時用的名字：電腦版叫「我的電腦」，手機版叫「我的手機」
pub const DEVICE_FALLBACK: &str = if cfg!(target_os = "android") { "我的手機" } else { "我的電腦" };

/// 這台電腦的名字（給後台當節點顯示名與機器名）：Windows 電腦名稱；去控制字元、限 40 字
pub fn computer_name(env: impl Fn(&str) -> Option<String>) -> String {
    let raw = env("COMPUTERNAME").or_else(|| env("HOSTNAME")).unwrap_or_default();
    let clean: String = raw.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(40).collect();
    if clean.is_empty() { DEVICE_FALLBACK.to_string() } else { clean }
}

/// 每台電腦自己的亂數識別，存在資料夾裡；有就沿用（重送 node_create 時後台靠它認出同一台）
pub fn load_or_create_device_id(data_dir: &Path) -> Result<String, String> {
    let f = data_dir.join("device_id");
    if let Ok(s) = std::fs::read_to_string(&f) {
        let s = s.trim();
        if s.len() >= 16 && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Ok(s.to_string());
        }
    }
    let id = auth::new_device_id();
    crate::settings::atomic::write(&f, id.as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("存不了裝置識別：{e}"))?;
    Ok(id)
}

/// 檔案權限只給本人（Windows 用 icacls 拿掉繼承、只授權目前使用者；其他系統 0600）。回是否成功
fn restrict_file(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use crate::nowin::NoWindow;
        let user = std::env::var("USERNAME").unwrap_or_default();
        if user.is_empty() {
            return false;
        }
        let who = match std::env::var("USERDOMAIN") {
            Ok(d) if !d.is_empty() => format!("{d}\\{user}:F"),
            _ => format!("{user}:F"),
        };
        std::process::Command::new("icacls")
            .no_window()
            .arg(path)
            .args(["/inheritance:r", "/grant:r"])
            .arg(who)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).is_ok()
    }
}

/// 把新金鑰寫進 <relay_home>/<節點>.key（沿用現有格式：只有金鑰本身），再寫 <relay_home>/node。
/// 明文寫法：先寫同資料夾的暫存檔並限縮權限、寫完同步再換名蓋掉（不會先清空現有的金鑰檔，限縮或寫入失敗時原檔不動）；寫完讀回比對，讀回不一致或節點代號檔寫不了就刪掉金鑰檔。
/// restrict 由呼叫端傳入，測試可換成假的。
pub fn write_node_files(relay_home: &Path, node: &str, key: &str, restrict: impl Fn(&Path) -> bool) -> Result<(), String> {
    let aead = crate::secret_file::platform_aead();
    write_node_files_with(relay_home, node, key, restrict, aead.as_deref())
}

pub fn write_node_files_with(relay_home: &Path, node: &str, key: &str, restrict: impl Fn(&Path) -> bool, aead: Option<&dyn crate::android_keywrap::Aead>) -> Result<(), String> {
    if !identity::valid_id(node) || key.trim().is_empty() {
        return Err("後台回的節點資料格式不對".into());
    }
    crate::private_fs::create_dir_all(relay_home).map_err(|e| format!("建不了資料夾：{e}"))?;
    let kf = relay_home.join(format!("{node}.key"));
    let cleanup = |m: String| {
        let _ = std::fs::remove_file(&kf);
        crate::secret_file::forget_held(&kf);   // 檔案沒了，記憶體裡這個檔的副本也要一起清，不然會讀到舊的
        Err(m)
    };
    if crate::secret_file::write_node_key(&kf, node, key, aead)? {
        match crate::secret_file::read_node_key(&kf, node, aead) {
            Ok(back) if back.trim() == key => {}
            _ => return cleanup("金鑰存到這台電腦後讀回不一致".into()),
        }
    } else {
        // 不先清空現有的金鑰檔：寫暫存檔、限縮暫存檔權限、同步，再換名蓋掉；失敗只刪暫存檔，原檔不動
        crate::secret_file::write_plain_atomic(&kf, key.as_bytes(), &restrict)?;
        match std::fs::read_to_string(&kf) {
            Ok(back) if back.trim() == key => {}
            _ => return cleanup("金鑰存到這台電腦後讀回不一致".into()),
        }
    }
    // 節點代號檔（Node 舊橋也讀它，內容不變）：設定類；原本直接寫，中途斷掉會留半截代號
    if let Err(e) = crate::settings::atomic::write(&relay_home.join("node"), node.as_bytes(), crate::settings::atomic::SETTINGS) {
        return cleanup(format!("寫不了節點代號檔：{e}"));
    }
    Ok(())
}

// ---------- 給前端看的資料（不含任何權杖與金鑰） ----------

#[derive(Serialize)]
pub struct AccountInfo {
    pub email: Option<String>,
    pub created: bool,
    pub node_count: usize,
    pub this_node_mine: bool,
    /// 帳號層的名字（租戶稱呼，後台 account_bootstrap 的 tenant.owner_name）；所有設備共用。手機版顯示成「我的名字」
    pub owner_name: Option<String>,
}

/// 後台回的名下節點是否包含這台的節點
/// 名下「電腦」數：只算電腦本身（舊的機器節點 kind=claude，登入後建的 created_via=login-device），
/// 雲端代理（grok）、服務（aegis）、舊租戶的角色節點不算電腦
pub fn computer_count(nodes: &Value) -> usize {
    nodes.as_array().map(|a| a.iter().filter(|n| {
        n.get("kind").and_then(Value::as_str) == Some("claude") || n.get("created_via").and_then(Value::as_str) == Some("login-device")
    }).count()).unwrap_or(0)
}

/// account_bootstrap 回應裡的帳號名字（tenant.owner_name）；沒有或空白回 None
pub fn owner_name_of(v: &Value) -> Option<String> {
    v.get("tenant").and_then(|t| t.get("owner_name")).and_then(Value::as_str).map(|s| s.trim().chars().filter(|c| !c.is_control()).take(40).collect::<String>()).filter(|s| !s.is_empty())
}

pub fn node_in_list(nodes: &Value, node: &str) -> bool {
    nodes.as_array().map(|a| a.iter().any(|n| n.get("id").and_then(Value::as_str) == Some(node))).unwrap_or(false)
}

pub(crate) struct Ctx {
    pub(crate) client: reqwest::Client,
    pub(crate) relay_url: String,
    pub(crate) anon: String,
}

impl Ctx {
    pub(crate) fn auth_base(&self) -> String {
        self.auth_base_via(crate::relay::entry_global())
    }

    pub(crate) fn auth_base_via(&self, entry: &crate::relay::Entry) -> String {
        auth::auth_base_from(&entry.current(&self.relay_url))
    }
}

pub(crate) fn ctx() -> Result<Ctx, String> {
    let relay_url = identity::base_url(crate::envc::get("ASN_RELAY_URL"));
    let anon = identity::read_anon(&identity::relay_home(), crate::envc::get("ASN_RELAY_ANON_KEY"), &relay_url).ok_or("找不到後台的公開金鑰（anon），沒辦法登入")?;
    Ok(Ctx { client: reqwest::Client::new(), relay_url, anon })
}

pub async fn signing_token_checked(auth: &AuthState) -> Result<String, crate::auth_notice::SigningFail> {
    let c = ctx().map_err(|_| crate::auth_notice::SigningFail::NoConfig)?;
    crate::auth_notice::token_or_fail(auth, &c.client, &c.auth_base(), &c.anon, std::time::Duration::from_secs(4)).await
}

pub async fn signing_token(auth: &AuthState) -> Option<String> {
    match signing_token_checked(auth).await {
        Ok(t) => Some(t),
        Err(f) => {
            crate::auth_notice::report_fail(f);
            None
        }
    }
}

// ---------- 指令 ----------

#[tauri::command]
pub fn auth_status(auth: State<'_, AuthState>) -> AuthStatus {
    auth.status()
}

/// 開瀏覽器登入並等回呼（最多 5 分鐘）。provider＝google 或 github
#[tauri::command]
pub async fn auth_login(app: State<'_, App>, auth: State<'_, AuthState>, handle: AppHandle, provider: String) -> Result<AuthStatus, String> {
    let c = ctx()?;
    let st = auth.login(&c.client, &c.auth_base(), &c.anon, &provider, |u| crate::open_in_browser(&handle, u)).await?;
    set_login_skipped(&app.data_dir, false)?;
    crate::clear_attach_cache(&handle);
    let avatar = match auth.session_avatar_url() {
        Some(u) => crate::lastlogin::fetch_avatar(&c.client, &u).await,
        None => None,
    };
    let _ = crate::lastlogin::save_login(&app.data_dir, &provider, avatar);
    Ok(st)
}

/// 名單視窗的這台大頭貼有變：同步到「上次登入」的記憶（None＝清掉）
#[tauri::command]
pub fn last_login_set_avatar(app: State<'_, App>, avatar: Option<String>) -> Result<(), String> {
    crate::lastlogin::set_custom_avatar(&app.data_dir, avatar)
}

#[tauri::command]
pub async fn auth_notice_prefs_get(auth: State<'_, AuthState>) -> Result<Value, String> {
    notice_prefs(&auth, json!({})).await
}

#[tauri::command]
pub async fn auth_notice_prefs_set(auth: State<'_, AuthState>, topic: String, level: String) -> Result<Value, String> {
    notice_prefs(&auth, json!({ "topic": topic, "level": level })).await
}

pub fn notice_items_of(v: &Value) -> Result<Value, String> {
    v.get("items").filter(|x| x.is_array()).cloned().ok_or_else(|| "通知設定暫時讀不到，請稍後再試".into())
}

async fn notice_prefs(auth: &AuthState, body: Value) -> Result<Value, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_notice_prefs", None, body).await.map_err(notice_fail_of)?;
    notice_items_of(&v)
}

pub fn notice_fail_of(e: CallErr) -> String {
    if e.code == "not_found" {
        return "這個帳號還沒有接上任何電腦，接上一台之後就能調整通知".into();
    }
    e.text
}

#[tauri::command]
pub fn auth_cancel(auth: State<'_, AuthState>) {
    auth.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// 登出：通知後台作廢這個登入（盡力而為），再清掉本機登入權杖與「暫時不登入」記號，重新啟動回到登入畫面（收發信照常）。不刪節點金鑰。
/// `stop`＝本人在登出時選了「一併停止」：登出後不重新啟動，直接結束 ASN（停止這台的收發信）；沒選（或沒帶）就和以前一樣。
#[tauri::command]
pub async fn auth_logout(app: State<'_, App>, auth: State<'_, AuthState>, handle: AppHandle, stop: Option<bool>) -> Result<(), String> {
    if let Ok(c) = ctx() {
        if let Ok(t) = auth.access_token(&c.client, &c.auth_base(), &c.anon).await {
            let _ = c.client.post(format!("{}/auth/v1/logout?scope=local", c.auth_base())).header("apikey", &c.anon).bearer_auth(t).timeout(std::time::Duration::from_secs(5)).send().await;
        }
    }
    auth.sign_out()?;
    crate::clear_attach_cache(&handle);   // 附件快取整個清空（#1493）
    set_login_skipped(&app.data_dir, false)?;
    if stop == Some(true) {
        stop_soon(&app, handle);
    } else {
        restart_now(&app, handle).await?;
    }
    Ok(())
}

/// 晚一點結束 ASN（不重新啟動），讓指令先把結果回給畫面。登出時本人選了「一併停止」才會走到這裡（--shot 與安卓不動）
fn stop_soon(app: &App, handle: AppHandle) {
    if app.shot.is_some() || cfg!(target_os = "android") {
        return;
    }
    #[cfg(desktop)]
    let work_dir = app.work_dir.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        crate::cleanup(&handle);
        #[cfg(desktop)]
        crate::ui_log::log_exit(&work_dir, "結束（登出時選擇一併停止收發）");
        handle.exit(0);
    });
}

/// 重新啟動（--shot 模式不重啟）。新程序開起來才回 Ok，舊程序晚一點再自己結束（讓指令先把結果回給畫面）；
/// 開不起來回白話錯誤、ASN 繼續跑，不再無條件結束（#2204）。步驟與守護記號的處理見 relaunch.rs
async fn restart_now(app: &App, handle: AppHandle) -> Result<(), String> {
    if app.shot.is_some() {
        return Ok(());
    }
    // 安卓：行程不能由自己重新啟動（沒有可執行檔可再叫起）。由畫面請外殼重開（lib 的 android 模組），這裡不動
    if cfg!(target_os = "android") {
        return Ok(());
    }
    #[cfg(desktop)]
    {
        crate::relaunch::relaunch_and_exit(&handle, &app.work_dir, "重新啟動（登入狀態改變）", crate::relaunch::EXIT_DELAY).await
    }
    #[cfg(not(desktop))]
    {
        let _ = handle;
        Ok(())
    }
}

/// 登入畫面的「暫時不登入」：只有這台已有節點金鑰時才准（記住這個選擇，之後開機照舊進名單）
#[tauri::command]
pub fn auth_skip_login(app: State<'_, App>) -> Result<(), String> {
    if app.relay.is_none() {
        return Err("這台電腦還沒有 ASN 金鑰，需要先登入".into());
    }
    set_login_skipped(&app.data_dir, true)
}

/// 帳號資訊：第一次呼叫時後台會替這個帳號建租戶；回名下電腦數與「這台是不是已經在名下」
#[tauri::command]
pub async fn auth_account_info(app: State<'_, App>, auth: State<'_, AuthState>) -> Result<AccountInfo, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_bootstrap", None, json!({})).await?;
    let nodes = v.get("nodes").cloned().unwrap_or(Value::Null);
    Ok(AccountInfo {
        email: auth.status().email,
        created: v.get("created").and_then(Value::as_bool).unwrap_or(false),
        node_count: computer_count(&nodes),
        this_node_mine: !app.node.is_empty() && node_in_list(&nodes, &app.node),
        owner_name: owner_name_of(&v),
    })
}

/// 帳號名稱（所有設備共用的「我的名字」）：去頭尾空白、1～40 字、不含控制字元；與後台 asn_account_name 的規則一致
pub fn clean_account_name(raw: &str) -> Result<String, String> {
    let n = raw.trim().to_string();
    if n.is_empty() {
        return Err("名字不能是空的".into());
    }
    if n.chars().count() > 40 {
        return Err("名字最多 40 個字".into());
    }
    if n.chars().any(|c| c.is_control()) {
        return Err("名字不能含控制字元".into());
    }
    Ok(n)
}

/// 改帳號名稱（後台 account_name 動作，要本人登入憑證）：回存好的名字
#[tauri::command]
pub async fn auth_account_name_set(auth: State<'_, AuthState>, name: String) -> Result<String, String> {
    let name = clean_account_name(&name)?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_name", None, json!({ "name": name })).await?;
    Ok(v.get("name").and_then(Value::as_str).map(String::from).unwrap_or(name))
}

/// 帳號設定回應裡的「換帳號後自動選繼續」（#2725）。沒帶回這一項＝後台還不認得：不猜它的值，回錯
pub fn other_account_auto_of(v: &Value) -> Result<bool, String> {
    v.get("other_account_auto").and_then(Value::as_bool).ok_or_else(|| "這項設定暫時讀不到，請稍後再試".to_string())
}

/// 讀「換帳號後自動選繼續」（預設開）
#[tauri::command]
pub async fn auth_other_account_auto_get(auth: State<'_, AuthState>) -> Result<bool, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_settings", None, json!({})).await?;
    let on = other_account_auto_of(&v)?;
    #[cfg(desktop)]
    crate::launch::auto_continue::set_wanted(on);
    Ok(on)
}

/// 改「換帳號後自動選繼續」。後台沒帶回改好的值（舊後台會忽略這一項）就算沒存成，不顯示成功
#[tauri::command]
pub async fn auth_other_account_auto_set(auth: State<'_, AuthState>, on: bool) -> Result<bool, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_settings", None, json!({ "other_account_auto": on })).await?;
    if other_account_auto_of(&v)? != on {
        return Err("這項設定沒有存成，請稍後再試".into());
    }
    #[cfg(desktop)]
    crate::launch::auto_continue::set_wanted(on);
    Ok(on)
}

/// 設備順序同步（帳號層）：order／shown／removed 是節點鍵陣列，rev 是毫秒時間戳；規則與後台 asn_account_device_prefs 一致
/// （每個陣列最多 200 個、元素 1～32 字的英數與 _-、不重複）。不合格整份拒絕
pub fn clean_device_prefs(v: &Value) -> Result<Value, String> {
    fn keys(v: Option<&Value>) -> Result<Vec<String>, String> {
        let arr = v.and_then(Value::as_array).ok_or("設備設定格式不對")?;
        if arr.len() > 200 {
            return Err("設備設定太多".into());
        }
        let mut out: Vec<String> = vec![];
        for k in arr {
            let k = k.as_str().ok_or("設備設定格式不對")?;
            let ok = !k.is_empty() && k.len() <= 32 && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            if !ok || out.iter().any(|x| x == k) {
                return Err("設備設定格式不對".into());
            }
            out.push(k.to_string());
        }
        Ok(out)
    }
    let rev = v.get("rev").and_then(Value::as_i64).filter(|r| (0..=9_007_199_254_740_991).contains(r)).ok_or("設備設定缺少版本")?;
    Ok(json!({ "order": keys(v.get("order"))?, "shown": keys(v.get("shown"))?, "removed": keys(v.get("removed"))?, "rev": rev }))
}

async fn account_setting_get(auth: &AuthState, action: &str, key: &str) -> Result<Value, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, action, None, json!({})).await?;
    Ok(json!({ key: v.get(key).cloned().unwrap_or(Value::Null) }))
}

/// 讀帳號層的設備順序設定（後台 account_device_prefs 動作，要本人登入憑證）；後台沒設過回 null
#[tauri::command]
pub async fn auth_device_prefs_get(auth: State<'_, AuthState>) -> Result<Value, String> {
    account_setting_get(&auth, "account_device_prefs", "prefs").await
}

/// 寫帳號層的設備順序設定：回 { prefs, stale? }；stale＝後台那份比較新、沒有覆蓋，前端要改採用回來的 prefs
#[tauri::command]
pub async fn auth_device_prefs_set(auth: State<'_, AuthState>, prefs: Value) -> Result<Value, String> {
    let prefs = clean_device_prefs(&prefs)?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "account_device_prefs", None, json!({ "prefs": prefs })).await?;
    Ok(json!({ "prefs": v.get("prefs").cloned().unwrap_or(Value::Null), "stale": v.get("stale").and_then(Value::as_bool).unwrap_or(false) }))
}

/// 對話釘選同步（帳號層）：pins（最多 50）／unpinned（最多 200）各筆 { id, at }，rev 是遞增版本號；規則與後台 asn_account_chat_pins 一致
/// （id 非空、最多 200 字、不含控制字元；at 是正整數）。不合格整份拒絕
pub fn clean_chat_pins(v: &Value) -> Result<Value, String> {
    fn list(v: Option<&Value>, max: usize) -> Result<Vec<Value>, String> {
        let arr = v.and_then(Value::as_array).ok_or("釘選設定格式不對")?;
        if arr.len() > max {
            return Err("釘選設定太多".into());
        }
        let mut out: Vec<Value> = vec![];
        for e in arr {
            let id = e.get("id").and_then(Value::as_str).ok_or("釘選設定格式不對")?;
            let at = e.get("at").and_then(Value::as_i64).filter(|a| (1..=9_007_199_254_740_991).contains(a)).ok_or("釘選設定格式不對")?;
            if id.is_empty() || id.chars().count() > 200 || id.chars().any(|c| c < ' ' || c == '\u{7f}') {
                return Err("釘選設定格式不對".into());
            }
            out.push(json!({ "id": id, "at": at }));
        }
        Ok(out)
    }
    let rev = v.get("rev").and_then(Value::as_i64).filter(|r| (0..=9_007_199_254_740_991).contains(r)).ok_or("釘選設定缺少版本")?;
    Ok(json!({ "pins": list(v.get("pins"), 50)?, "unpinned": list(v.get("unpinned"), 200)?, "rev": rev }))
}

/// 讀帳號層的對話釘選（後台 account_chat_pins 動作，要本人登入憑證）；後台沒設過回 null
#[tauri::command]
pub async fn auth_chat_pins_get(auth: State<'_, AuthState>) -> Result<Value, String> {
    account_setting_get(&auth, "account_chat_pins", "pins").await
}

/// 寫帳號層的對話釘選：回 { pins, stale, rate_limited }；stale＝rev 不是後台現有的＋1、沒有寫入，pins 是後台現有那份（前端合併後以它的 rev＋1 重送）；
/// rate_limited＝兩秒內剛寫過，前端稍後再試（不當成錯誤）
#[tauri::command]
pub async fn auth_chat_pins_set(auth: State<'_, AuthState>, pins: Value) -> Result<Value, String> {
    let pins = clean_chat_pins(&pins)?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    match call(&c.client, &c.relay_url, &token, "account_chat_pins", None, json!({ "pins": pins })).await {
        Ok(v) => Ok(json!({ "pins": v.get("pins").cloned().unwrap_or(Value::Null), "stale": v.get("stale").and_then(Value::as_bool).unwrap_or(false), "rate_limited": false })),
        Err(e) if e.code == "rate_limited" => Ok(json!({ "pins": Value::Null, "stale": false, "rate_limited": true })),
        Err(e) => Err(e.into()),
    }
}

const MAX_STAMP: i64 = 9_007_199_254_740_991;

pub fn clean_projects(v: &Value) -> Result<Value, String> {
    const BAD: &str = "專案設定格式不對";
    fn text<'a>(e: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
        let t = e.get(key).and_then(Value::as_str).ok_or(BAD)?;
        if t.is_empty() || t.chars().count() > max || t.chars().any(|c| c < ' ' || c == '\u{7f}') {
            return Err(BAD.into());
        }
        Ok(t)
    }
    fn stamp(e: &Value, key: &str) -> Result<i64, String> {
        e.get(key).and_then(Value::as_i64).filter(|a| (1..=MAX_STAMP).contains(a)).ok_or_else(|| BAD.into())
    }
    fn project<'a>(e: &'a Value, key: &str) -> Result<&'a str, String> {
        let id = text(e, key, 16)?;
        if id.len() < 6 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
            return Err(BAD.into());
        }
        Ok(id)
    }
    fn list(v: &Value, key: &str, max: usize, one: impl Fn(&Value) -> Result<Value, String>) -> Result<Vec<Value>, String> {
        let arr = v.get(key).and_then(Value::as_array).ok_or(BAD)?;
        if arr.len() > max {
            return Err("專案設定太多".into());
        }
        arr.iter().map(one).collect()
    }
    let projects = list(v, "projects", 30, |e| Ok(json!({ "id": project(e, "id")?, "name": text(e, "name", 20)?, "born": stamp(e, "born")?, "at": stamp(e, "at")? })))?;
    let removed = list(v, "removed", 100, |e| {
        let mut one = json!({ "id": project(e, "id")?, "at": stamp(e, "at")? });
        if e.get("into").is_some() {
            one["into"] = json!(project(e, "into")?);
        }
        Ok(one)
    })?;
    let members = list(v, "members", 400, |e| {
        let to = if e.get("project").and_then(Value::as_str) == Some("") { "" } else { project(e, "project")? };
        Ok(json!({ "chat": text(e, "chat", 200)?, "project": to, "at": stamp(e, "at")? }))
    })?;
    let rev = v.get("rev").and_then(Value::as_i64).filter(|r| (0..=MAX_STAMP).contains(r)).ok_or("專案設定缺少版本")?;
    Ok(json!({ "projects": projects, "removed": removed, "members": members, "rev": rev }))
}

#[tauri::command]
pub async fn auth_projects_get(auth: State<'_, AuthState>, have: Option<i64>) -> Result<Value, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let body = have.filter(|a| (1..=MAX_STAMP).contains(a)).map_or_else(|| json!({}), |a| json!({ "have": a }));
    let v = call(&c.client, &c.relay_url, &token, "account_projects", None, body).await?;
    Ok(json!({ "projects": v.get("projects").cloned().unwrap_or(Value::Null), "same": v.get("same").and_then(Value::as_bool).unwrap_or(false) }))
}

#[tauri::command]
pub async fn auth_projects_set(auth: State<'_, AuthState>, projects: Value) -> Result<Value, String> {
    let projects = clean_projects(&projects)?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    match call(&c.client, &c.relay_url, &token, "account_projects", None, json!({ "projects": projects })).await {
        Ok(v) => Ok(json!({ "projects": v.get("projects").cloned().unwrap_or(Value::Null), "stale": v.get("stale").and_then(Value::as_bool).unwrap_or(false), "rate_limited": false, "too_large": false })),
        Err(e) if e.code == "rate_limited" || e.code == "too_large" => Ok(json!({ "projects": Value::Null, "stale": false, "rate_limited": e.code == "rate_limited", "too_large": e.code == "too_large" })),
        Err(e) => Err(e.into()),
    }
}

pub async fn bind_this(app: &App, auth: &AuthState) -> Result<BindOutcome, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    if app.relay.is_some() {
        let id = match identity::resolve() {
            Ok(i) => i,
            Err(t) => return Ok(BindOutcome { state: "pending", note: t, restart_failed: None }),
        };
        if let Err(e) = call(&c.client, &c.relay_url, &token, "account_bootstrap", None, json!({})).await {
            return Ok(claim_outcome(Err(e)));
        }
        return Ok(claim_outcome(call(&c.client, &c.relay_url, &token, "node_claim", Some(&id.key), json!({})).await));
    }
    call(&c.client, &c.relay_url, &token, "account_bootstrap", None, json!({})).await?;
    let name = computer_name(|k| std::env::var(k).ok());
    let device_id = load_or_create_device_id(&app.data_dir)?;
    let v = call(&c.client, &c.relay_url, &token, "node_create", None, json!({ "name": name, "machine": name, "device_id": device_id })).await?;
    let id = v.get("id").and_then(Value::as_str).unwrap_or("");
    let key = v.get("key").and_then(Value::as_str).unwrap_or("");
    write_node_files(&identity::relay_home(), id, key, restrict_file)?;
    Ok(BindOutcome { state: "created", note: "已替這台電腦建立節點".into(), restart_failed: None })
}

/// 遠端更新：對自己帳號下的別台設備留一筆「更新」請求（後台只認登入憑證的本人，對別人的設備一律 not_found）。
/// 那台 ASN 下次回報在線時讀到旗標，自己用內建更新器更新。→ { ok, already, state }
#[tauri::command]
pub async fn update_remote_request(app: State<'_, App>, auth: State<'_, AuthState>, node: String) -> Result<Value, String> {
    if app.shot.is_some() {
        return Err("--shot 模式不更新".into());
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    Ok(call(&c.client, &c.relay_url, &token, "node_update_request", None, json!({ "node": node })).await?)
}

/// 自己帳號下各設備的請求狀態（後台 `rpc` 動作；不帶節點金鑰）。沒登入、--shot 模式回空清單 { nodes: [] }（不報錯，名單照常顯示）
async fn remote_status(app: &App, auth: &AuthState, rpc: &str) -> Result<Value, String> {
    if app.shot.is_some() || !auth.status().signed_in {
        return Ok(json!({ "nodes": [] }));
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    Ok(call(&c.client, &c.relay_url, &token, rpc, None, json!({})).await?)
}

/// 遠端更新的狀態：自己帳號下各設備 → { nodes: [{ id, update: null | { state: pending | taken | failed, detail, at } }] }。
/// 沒登入、--shot 模式回空清單（不報錯，名單照常顯示、只是沒有「更新」鈕）。
#[tauri::command]
pub async fn update_remote_status(app: State<'_, App>, auth: State<'_, AuthState>) -> Result<Value, String> {
    remote_status(&app, &auth, "node_update_status").await
}

#[tauri::command]
pub async fn auth_bind(app: State<'_, App>, auth: State<'_, AuthState>, handle: AppHandle) -> Result<BindOutcome, String> {
    let out = bind_this(&app, &auth).await?;
    if out.state != "created" {
        return Ok(out);
    }
    // 綁定已經成功：重新啟動失敗也不能把結果吃掉（否則重試時回 bound、不重啟，新金鑰沒載入就進名單）
    let restart = restart_now(&app, handle).await;
    Ok(with_restart_result(out, restart))
}

#[path = "account/claude_auth.rs"]
pub mod claude_auth;

#[path = "account/tests.rs"]
#[cfg(test)]
mod tests;

#[path = "account/claude_auth_tests.rs"]
#[cfg(test)]
mod claude_auth_tests;

#[path = "account/entry_tests.rs"]
#[cfg(test)]
mod entry_tests;

#[tauri::command]
pub async fn setup_remote_request(app: State<'_, App>, auth: State<'_, AuthState>, node: String, mode: Option<String>) -> Result<Value, String> {
    if app.shot.is_some() {
        return Err("--shot 模式不安裝".into());
    }
    let body = setup_request_body(&node, mode.as_deref())?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let node_key = identity::resolve().ok().map(|i| i.key).filter(|k| !k.trim().is_empty());
    call(&c.client, &c.relay_url, &token, "node_setup_request", node_key.as_deref(), body).await.map_err(|e| if e.code.is_empty() { e.text } else { format!("setup:{}", e.code) })
}

/// 送給後台的請求本文：install（沒帶）維持舊的樣子，relogin 多帶 mode；不認得的模式不送
fn setup_request_body(node: &str, mode: Option<&str>) -> Result<Value, String> {
    match mode {
        None | Some("install") => Ok(json!({ "node": node })),
        Some("relogin") => Ok(json!({ "node": node, "mode": "relogin" })),
        Some(_) => Err("setup:bad_request".to_string()),
    }
}

/// 自己帳號下各設備的安裝請求狀態 → { nodes: [{ id, setup: null | { state: pending | taken | done | failed, detail, replaced, at } }] }。
/// 沒登入、--shot 模式回空清單（不報錯）。
#[tauri::command]
pub async fn setup_remote_status(app: State<'_, App>, auth: State<'_, AuthState>) -> Result<Value, String> {
    remote_status(&app, &auth, "node_setup_status").await
}

/// #933 PR-5b 手機端：這支手機發出、還沒取回的裝置碼登入。一次性私鑰只在這裡（記憶體），取回、過期或被拒就丟掉
fn pending_logins() -> &'static std::sync::Mutex<std::collections::HashMap<String, crate::device_relay::Pending>> {
    static P: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, crate::device_relay::Pending>>> = std::sync::OnceLock::new();
    P.get_or_init(Default::default)
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_secs() as i64).unwrap_or(0)
}

/// 手機要某台電腦登入裝置碼型 CLI（Codex）：用這支手機的設備金鑰簽一筆請求送出，私鑰留在記憶體等取回。
/// 那台已經有進行中的請求（already）：這筆沒有建立，私鑰丟掉，回 { already: true, kind }。
/// 那台電腦不是這支手機上確認過指紋的（confirmed_at 沒值）：不送出，回 { state: "untrusted" }。→ { rid, exp }
#[tauri::command]
pub async fn setup_device_request(app: State<'_, App>, auth: State<'_, AuthState>, node: String, vendor: String, pair_code: Option<String>) -> Result<Value, String> {
    if app.shot.is_some() {
        return Err("--shot 模式不登入".into());
    }
    // 只對這支手機上本人確認過指紋的電腦發（和取回時同一條規則；未確認就不送出）
    let known = crate::device_id::live::known(&app.data_dir)?;
    if !known.peer(&node).is_some_and(|p| p.confirmed_at.is_some()) {
        return Ok(json!({ "state": "untrusted" }));
    }
    let now = unix_now();
    let key = crate::device_id::live::key_async(&app.data_dir).await?;
    if vendor == crate::device_relay::PAIRED_VENDOR {
        let c = ctx()?;
        let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
        let out = claude_auth::send_request(&c.client, &c.relay_url, &token, &known, &key, &node, &app.node, pair_code.as_deref(), now).await?;
        #[cfg(desktop)]
        if out.get("rid").is_some() {
            crate::login_phone::run::hold_code(&node, unix_now().max(0) as u64 + 900);
        }
        return Ok(out);
    }
    let (pending, payload, sig) = crate::device_relay::new_request(&key, &node, &app.node, &vendor, now).map_err(str::to_string)?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let body = json!({ "node": node, "kind": vendor, "payload": payload, "sig": sig, "p_node": app.node });
    let v = call(&c.client, &c.relay_url, &token, "node_setup_request", None, body).await.map_err(|e| if e.code.is_empty() { e.text } else { format!("setup:{}", e.code) })?;
    if v.get("already").and_then(Value::as_bool) == Some(true) {
        return Ok(json!({ "already": true, "kind": v.get("kind").and_then(Value::as_str).unwrap_or("") }));
    }
    let (rid, exp) = (pending.req.rid.clone(), pending.req.exp);
    let mut m = pending_logins().lock().unwrap_or_else(|e| e.into_inner());
    m.retain(|_, p| p.req.exp > now);
    m.insert(rid.clone(), pending);
    Ok(json!({ "rid": rid, "exp": exp }))
}

/// 這支手機不等了（離開畫面、App 進背景、到期、按關閉）：把這筆的一次性私鑰丟掉。沒有這筆也回 ok
#[tauri::command]
pub fn setup_device_cancel(rid: String) -> Result<(), String> {
    pending_logins().lock().unwrap_or_else(|e| e.into_inner()).remove(&rid);
    Ok(())
}

/// 取回電腦放回的登入網址＋代碼。只取這支手機自己發出的（記憶體裡有私鑰的）；取一次就清。那台電腦要是這支手機上確認過指紋的（confirmed_at 有值），否則回 untrusted。
/// 驗章只用這支手機本機記住的那台公鑰（不用後台回的），驗不過整筆丟棄。
/// → { state: waiting（帶 status、detail）| expired | delivered | untrusted | bad | ready（帶 url、code、code_exp、name） }
#[tauri::command]
pub async fn setup_device_fetch(app: State<'_, App>, auth: State<'_, AuthState>, rid: String) -> Result<Value, String> {
    if !pending_logins().lock().unwrap_or_else(|e| e.into_inner()).contains_key(&rid) {
        return Ok(json!({ "state": "gone" }));
    }
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let v = call(&c.client, &c.relay_url, &token, "node_setup_code_fetch", None, json!({ "rid": rid })).await.map_err(|e| if e.code.is_empty() { e.text } else { format!("setup:{}", e.code) })?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let state = s("state");
    if state == "waiting" {
        return Ok(json!({ "state": "waiting", "status": s("status"), "detail": s("detail").chars().take(300).collect::<String>() }));
    }
    let Some(pending) = pending_logins().lock().unwrap_or_else(|e| e.into_inner()).remove(&rid) else {
        return Ok(json!({ "state": "gone" }));
    };
    if state != "ready" {
        return Ok(json!({ "state": if state == "expired" || state == "delivered" { state.as_str() } else { "bad" } }));
    }
    let known = crate::device_id::live::known(&app.data_dir)?;
    // 只認這支手機上本人確認過指紋的電腦（記住了但還沒確認的也不算）
    let Some(peer) = known.peer(&pending.req.t_node).filter(|p| p.confirmed_at.is_some()) else {
        return Ok(json!({ "state": "untrusted" }));
    };
    let (t_pub, name) = (peer.sign_pub.clone(), peer.name.clone());
    let vendor = pending.req.vendor.clone();
    let pending_node = pending.req.t_node.clone();
    match pending.open(&t_pub, &s("t_eph_pub"), &s("cipher"), &s("t_sig"), unix_now()) {
        // 網址交給畫面之前再驗一次：不是這一家的登入網址就不給（畫面只會顯示「登入網址不對」）
        Ok(code) if !crate::device_relay::url_ok(code.url.as_str(), &vendor) => Ok(json!({ "state": "bad_url" })),
        Ok(code) => {
            claude_auth::mark_paired_after_ready(&app.data_dir, &pending_node, &vendor, unix_now());
            Ok(json!({ "state": "ready", "url": code.url.as_str(), "code": code.code.as_str(), "code_exp": code.code_exp, "name": name }))
        }
        Err(_) => Ok(json!({ "state": "bad" })),
    }
}
