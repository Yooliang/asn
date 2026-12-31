//! 記錄、開檔案夾與連結、截圖與瀏覽器。
use super::*;

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) async fn launch_prefs_set(app: State<'_, App>, prefs: Value) -> Result<(), String> {
    launch::launch_prefs_set(app.data_dir.clone(), prefs).await
}

#[cfg(desktop)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RelayLogPaths {
    pub(super) bridge_log: String,
    pub(super) machine_dir: String,
}

/// 主視窗的 [ASN] 記錄整批附加到機器資料夾的 ui.log（#339）。寫不進去回錯誤，畫面不必理會
#[cfg(feature = "gui")]
#[tauri::command(async)]   // 寫檔：在背景執行緒跑（todo-next-191）；同時寫由 ui_log::append 自己的鎖排隊
pub(super) fn ui_log(app: State<'_, App>, lines: Vec<String>) -> Result<usize, String> {
    ui_log::append(&app.work_dir, &lines)
}

/// 送記錄給開發者：預覽（#2129 ②）。範圍 "1h"、"24h"、"7d"，沒給＝24 小時。回遮罩後的全文、行數、位元組數、各種遮了幾處
#[cfg(feature = "gui")]
#[tauri::command(async)]
pub(super) fn log_report_preview(app: State<'_, App>, range: Option<String>) -> Result<Value, String> {
    let r = log_report::Range::parse(range.as_deref())?;
    Ok(log_report::collect(&app.work_dir, r, auth::now_ms() as i64, &identity::home_dir().to_string_lossy()).to_json())
}

/// 送記錄給開發者：寄出（#2129 ②）。收件處（log_report::RECIPIENT_ROOM）沒設定就直接回錯、完全不碰網路；有設定才以群組附件寄出（要本人簽章）
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) async fn log_report_send(app: State<'_, App>, auth: State<'_, auth::AuthState>, range: Option<String>) -> Result<Value, String> {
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
pub(super) fn relay_log_paths(app: State<'_, App>) -> RelayLogPaths {
    let machine_dir = app.work_dir.clone();
    RelayLogPaths {
        bridge_log: machine_dir.join("bridge.log").display().to_string(),
        machine_dir: machine_dir.display().to_string(),
    }
}

#[cfg(desktop)]
pub(super) fn open_in_file_manager(path: &Path) -> Result<(), String> {
    if !path.is_dir() {
        return Err("路徑不是資料夾".into());
    }
    open_with_system(path)
}

#[cfg(any(windows, test))]
pub(super) fn explorer_arg(path: &Path) -> std::ffi::OsString {
    let mut quoted = std::ffi::OsString::from("\"");
    quoted.push(path);
    quoted.push("\"");
    quoted
}

#[cfg(desktop)]
pub(super) fn open_with_system(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        std::process::Command::new("explorer")
            .raw_arg(explorer_arg(path))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let mut cmd = std::process::Command::new("xdg-open");
        crate::appimage::clean(&mut cmd).arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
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
pub(super) fn open_machine_log_dir(app: State<'_, App>) -> Result<(), String> {
    let dir = machine_log_dir(&app.work_dir)?;
    open_in_file_manager(&dir)
}

/// 設定頁「檢視記錄」：用系統預設程式開機器資料夾的 ui.log（#339）。不接受任何路徑參數；
/// 檔案還不存在就回錯誤，畫面退回呼叫 open_machine_log_dir 開資料夾
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command]
pub(super) fn open_ui_log(app: State<'_, App>) -> Result<(), String> {
    let dir = machine_log_dir(&app.work_dir)?;
    let file = ui_log::existing(&dir)?;
    open_with_system(&file)
}

/// `--shot` 模式：前端標記「這一刻可以截」（例如對話框已掛上 DOM）。
#[cfg(feature = "gui")]
#[tauri::command]
pub(super) fn capture_ui_ready(app: State<'_, App>, tag: String) -> Result<(), String> {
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
pub(super) fn shot_frontend_log(app: State<'_, App>, level: String, message: String) {
    if app.shot.is_some() {
        elog!("[asn-ui {level}] {message}");
    }
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[tauri::command(async)]
pub(super) fn open_url(url: String) -> Result<(), String> {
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
#[tauri::command(async)]
pub(super) fn open_link(handle: AppHandle, url: String) -> Result<(), String> {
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
    open_with("xdg-open", url, std::time::Duration::from_secs(2))
}

#[cfg(all(not(windows), desktop))]
fn open_with(program: &str, url: &str, wait: std::time::Duration) -> Result<(), String> {
    use crate::nowin::NoWindow;
    let mut cmd = std::process::Command::new(program);
    let mut child = crate::appimage::clean(&mut cmd).arg(url).no_window().spawn().map_err(|e| e.to_string())?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || tx.send(child.wait()));
    match rx.recv_timeout(wait) {
        Ok(Ok(s)) if !s.success() => Err("這台電腦打不開瀏覽器".into()),
        _ => Ok(()),
    }
}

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

#[cfg(all(test, not(windows), desktop))]
mod open_tests {
    use super::open_with;
    use std::time::{Duration, Instant};

    #[test]
    fn 開網頁_回報失敗就是打不開_成功或還在跑都算開了() {
        let url = "https://example.com";
        assert!(open_with("false", url, Duration::from_secs(5)).is_err());
        assert!(open_with("asn-no-such-program", url, Duration::from_secs(5)).is_err());
        assert_eq!(open_with("true", url, Duration::from_secs(5)), Ok(()));
        let t = Instant::now();
        assert_eq!(open_with("sleep", "2", Duration::from_millis(100)), Ok(()));
        assert!(t.elapsed() < Duration::from_secs(2));
    }
}
