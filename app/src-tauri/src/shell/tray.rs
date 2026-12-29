use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State};

pub const TRAY_ID: &str = "main";
/// 自動啟動時帶的參數：開機啟動只要常駐系統匣，不要一登入就跳出名單
pub const BACKGROUND_FLAG: &str = "--background";

/// 關閉名單視窗時要縮到系統匣（預設 true）還是結束程式
pub struct CloseToTray(pub AtomicBool);
impl Default for CloseToTray {
    fn default() -> Self {
        Self(AtomicBool::new(true))
    }
}

#[derive(Default)]
pub struct TrayFailed(pub AtomicBool);

#[cfg(target_os = "linux")]
#[path = "tray_host.rs"]
mod host;
#[cfg(not(target_os = "linux"))]
mod host {
    pub(crate) fn shows_icons() -> bool {
        true
    }
    pub(crate) fn if_none_shows_up(_: impl Fn() + 'static) {}
}

fn icon_there(failed: &TrayFailed, shows: impl FnOnce() -> bool) -> bool {
    !failed.0.load(Ordering::Relaxed) && shows()
}

const TIP_MAX_UTF16: usize = 127;

#[derive(Default)]
struct Tip {
    unread: u32,
    waiting: u32,
    quota: Vec<String>,
}

#[derive(Default)]
pub struct TrayTip(Mutex<Tip>);

fn tooltip(tip: &Tip) -> String {
    let counts: Vec<String> = [(tip.unread, "則未讀"), (tip.waiting, "位等待選擇")].iter().filter(|(n, _)| *n > 0).map(|(n, what)| format!("{n} {what}")).collect();
    let mut text = if counts.is_empty() { "ASN 即時通".to_string() } else { format!("ASN 即時通（{}）", counts.join("，")) };
    for line in &tip.quota {
        if text.encode_utf16().count() + 1 + line.encode_utf16().count() <= TIP_MAX_UTF16 {
            text.push('\n');
            text.push_str(line);
        }
    }
    text
}

fn retip(app: &AppHandle, change: impl FnOnce(&mut Tip)) {
    let state = app.state::<TrayTip>();
    let mut tip = state.0.lock().unwrap_or_else(|e| e.into_inner());
    change(&mut tip);
    let text = tooltip(&tip);
    drop(tip);
    if let Some(Err(e)) = app.tray_by_id(TRAY_ID).map(|t| t.set_tooltip(Some(text))) {
        elog!("系統匣提示文字沒更新：{e}");
    }
}

fn hides(close: &CloseToTray, failed: &TrayFailed, shows: impl FnOnce() -> bool) -> bool {
    close.0.load(Ordering::Relaxed) && icon_there(failed, shows)
}

pub fn should_hide_on_close(close: &CloseToTray, failed: &TrayFailed) -> bool {
    hides(close, failed, host::shows_icons)
}

pub fn start_hidden(app: &AppHandle) {
    if app.state::<TrayFailed>().0.load(Ordering::Relaxed) {
        return;
    }
    if let Some(Err(e)) = app.get_webview_window("list").map(|w| w.hide()) {
        elog!("開機常駐時名單收不起來：{e}");
    }
    let app = app.clone();
    host::if_none_shows_up(move || crate::wins::show_main(app.clone()));
}

pub fn init(app: &AppHandle, to_tray: bool) {
    app.state::<CloseToTray>().0.store(to_tray, Ordering::Relaxed);
}

#[tauri::command]
pub fn set_close_to_tray(state: State<'_, CloseToTray>, tray: bool) {
    state.0.store(tray, Ordering::Relaxed);
}

/// 建系統匣圖示；建不起來不影響主程式，只是少了圖示
pub fn build(app: &AppHandle) {
    let built = (|| -> tauri::Result<()> {
        let open = MenuItem::with_id(app, "open", "開啟", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "結束", true, None::<&str>)?;
        let widget = crate::wins::quota_desk::menu_item(app)?;
        let menu = Menu::with_items(app, &[&open, &widget, &quit])?;
        let mut b = TrayIconBuilder::with_id(TRAY_ID)
            .tooltip(tooltip(&Tip::default()))
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, ev| match ev.id().as_ref() {
                "open" => crate::wins::show_main(app.clone()),
                crate::wins::quota_desk::LABEL => crate::wins::quota_desk::toggle(app),
                "quit" => crate::quit_app(app.clone()),
                _ => {}
            })
            .on_tray_icon_event(|tray, ev| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                    crate::wins::show_main(tray.app_handle().clone());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            b = b.icon(icon.clone());
        }
        b.build(app)?;
        Ok(())
    })();
    if let Err(e) = built {
        elog!("系統匣圖示建立失敗：{e}");
        app.state::<TrayFailed>().0.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn set_tray_unread(app: AppHandle, n: u32) {
    retip(&app, |tip| tip.unread = n);
}

#[tauri::command]
pub fn set_tray_notes(app: AppHandle, waiting: u32, quota: Vec<String>) {
    retip(&app, |tip| {
        tip.waiting = waiting;
        tip.quota = quota;
    });
}

#[tauri::command]
pub fn tray_available(failed: State<'_, TrayFailed>) -> bool {
    icon_there(&failed, host::shows_icons)
}

#[tauri::command]
pub fn autostart_supported() -> bool {
    cfg!(any(windows, target_os = "linux"))
}

#[tauri::command]
pub fn autostart_get(app: State<'_, crate::App>) -> bool {
    app.shot.is_none() && crate::appimage::app_file().is_ok_and(|exe| autostart_mine(&exe))
}

#[tauri::command]
pub fn autostart_set(app: State<'_, crate::App>, on: bool) -> Result<(), String> {
    if app.shot.is_some() {
        return Err("--shot 模式不改系統設定".into());
    }
    let exe = crate::appimage::app_file().map_err(|e| e.to_string())?;
    autostart_check(on, &exe)?;
    if !on && !autostart_mine(&exe) {
        elog!("開機啟動：沒有這份 ASN 的啟動項，不刪任何東西");
        return Ok(());
    }
    sys::set(on, &exe)
}

/// 開發版（cargo 建置資料夾底下的執行檔）不能寫開機啟動：登錄會指到開發資料夾，正式版收不到更新、建置時檔案被占用
pub const DEV_BUILD_AUTOSTART_MSG: &str = "開發版不能設定開機自動啟動，請用正式安裝的 ASN";
/// 同時裝了兩份正式版（MSI 與每人安裝、deb 與 AppImage），開機啟動項指向另一份還在的 ASN：在開關旁提示一句，
/// 不反灰、不擋，打勾照舊接手（寫成這一份，蓋掉另一份的）（#3191）
pub const OTHER_COPY_AUTOSTART_NOTE: &str = "開機啟動目前指向另一份 ASN，打勾後會改成這一份";

/// 執行檔路徑是不是在 cargo 的 target 資料夾底下（路徑含 \target\release\ 或 \target\debug\，大小寫不分，斜線反斜線都算）
pub fn is_dev_build_path(exe: &std::path::Path) -> bool {
    let p = format!("\\{}", exe.display().to_string().replace('/', "\\").to_lowercase());
    p.contains("\\target\\release\\") || p.contains("\\target\\debug\\")
}

#[tauri::command]
pub fn autostart_blocked() -> Option<String> {
    crate::appimage::app_file().ok().filter(|e| is_dev_build_path(e)).map(|_| DEV_BUILD_AUTOSTART_MSG.to_string())
}

pub fn autostart_other_copy_note(
    exe: &std::path::Path,
    entry: impl FnOnce() -> Option<Option<std::path::PathBuf>>,
    exists: impl Fn(&std::path::Path) -> bool,
) -> Option<&'static str> {
    if is_dev_build_path(exe) {
        return None;
    }
    entry().filter(|target| !entry_is_ours(target.as_deref(), exe, exists)).map(|_| OTHER_COPY_AUTOSTART_NOTE)
}

#[tauri::command]
pub fn autostart_note() -> Option<String> {
    let exe = crate::appimage::app_file().ok()?;
    autostart_other_copy_note(&exe, sys::entry, std::path::Path::exists).map(str::to_string)
}

fn moved_away(entry: Option<Option<std::path::PathBuf>>, exe: &std::path::Path, exists: impl Fn(&std::path::Path) -> bool) -> bool {
    !is_dev_build_path(exe) && entry.flatten().is_some_and(|t| !exists(&t))
}

pub fn repair_autostart() {
    let Ok(exe) = crate::appimage::app_file() else { return };
    if !cfg!(target_os = "linux") || !moved_away(sys::entry(), &exe, std::path::Path::exists) {
        return;
    }
    match sys::set(true, &exe) {
        Ok(()) => elog!("開機啟動：原本指到的檔案不在了，已改成這一份"),
        Err(e) => elog!("開機啟動：原本指到的檔案不在了，改寫失敗：{e}"),
    }
}

pub fn entry_is_ours(target: Option<&std::path::Path>, exe: &std::path::Path, exists: impl Fn(&std::path::Path) -> bool) -> bool {
    let installed = !is_dev_build_path(exe);
    match target {
        None => installed,
        Some(t) => crate::askpass::pipe::same_path(t, exe) || (installed && (is_dev_build_path(t) || !exists(t))),
    }
}

/// 系統上的啟動項（形狀同 `autostart_other_copy_note` 的 entry）是不是這份 ASN 的：沒有啟動項當然不是
pub fn entry_mine(entry: Option<Option<std::path::PathBuf>>, exe: &std::path::Path, exists: impl Fn(&std::path::Path) -> bool) -> bool {
    entry.is_some_and(|target| entry_is_ours(target.as_deref(), exe, exists))
}

fn autostart_mine(exe: &std::path::Path) -> bool {
    entry_mine(sys::entry(), exe, std::path::Path::exists)
}

/// 啟動指令（"路徑" --background）開頭的執行檔路徑
fn command_exe(command: &str) -> Option<std::path::PathBuf> {
    let command = command.trim();
    let path = match command.strip_prefix('"') {
        Some(rest) => rest.split_once('"').map(|(p, _)| p)?,
        None => command.split_once(" --").map_or(command, |(p, _)| p),
    };
    (!path.is_empty()).then(|| std::path::PathBuf::from(path))
}

/// `reg query` 輸出裡 ASN 這個值指到哪：沒有這個值回 None；有但看不出路徑回 Some(None)
#[cfg_attr(not(windows), allow(dead_code))]
pub fn run_target(out: &str) -> Option<Option<std::path::PathBuf>> {
    let line = out.lines().find(|l| reg_query_has_value(l))?;
    Some(line.split_once("REG_SZ").and_then(|(_, data)| command_exe(data)))
}

/// .desktop 的 Exec 指到哪（`desktop_entry` 寫的是加引號、反斜線跳脫的路徑）
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn desktop_target(text: &str) -> Option<std::path::PathBuf> {
    let value = text.lines().find_map(|l| l.strip_prefix("Exec="))?;
    let Some(rest) = value.strip_prefix('"') else { return value.split_whitespace().next().map(std::path::PathBuf::from) };
    let mut path = String::new();
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => path.push(chars.next()?),
            '"' => break,
            c => path.push(c),
        }
    }
    (!path.is_empty()).then(|| std::path::PathBuf::from(path))
}

/// 寫入前的檢查：開啟時開發版一律拒絕；關閉放行（讓人清掉以前誤寫的項目；刪不刪得到由 `entry_is_ours` 決定）
pub fn autostart_check(on: bool, exe: &std::path::Path) -> Result<(), String> {
    if on && is_dev_build_path(exe) {
        return Err(DEV_BUILD_AUTOSTART_MSG.into());
    }
    Ok(())
}

/// Windows Run 登錄值：路徑用雙引號包住，後面接背景參數
pub fn run_value(exe: &std::path::Path) -> String {
    format!("\"{}\" {BACKGROUND_FLAG}", exe.display())
}

/// 判斷 `reg query` 的輸出裡有沒有 ASN 這個值
pub fn reg_query_has_value(out: &str) -> bool {
    out.lines().any(|l| {
        let mut it = l.split_whitespace();
        it.next() == Some("ASN") && it.next() == Some("REG_SZ")
    })
}

/// XDG autostart 的 .desktop 內容（Exec 的路徑加引號並跳脫）
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn desktop_entry(exe: &std::path::Path) -> String {
    let p = exe.display().to_string().replace('\\', "\\\\").replace('"', "\\\"");
    format!("[Desktop Entry]\nType=Application\nName=ASN\nComment=ASN 即時通\nExec=\"{p}\" {BACKGROUND_FLAG}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n")
}

#[cfg(windows)]
mod sys {
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::Command;
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    use crate::nowin::NO_WINDOW;
    /// 沒有啟動項回 None；有的話回它指到的執行檔。
    /// 已知限制（#3191）：`reg query` 的輸出走主控台編碼，這裡用 from_utf8_lossy 讀，路徑含中文（例如中文的使用者名稱）時會變亂碼，
    /// 讀回的路徑不存在，`entry_is_ours` 把它當「檔案已不在」＝這份的。唯一殘餘風險：這份是正式版、另一份正式版裝在中文路徑而且還在時，
    /// 在這份按「關」會連指向另一份的啟動項一起刪掉。
    /// 為什麼不改成「讀不懂就不是這份的」：自己裝在中文使用者名稱底下的人會從此關不掉自己的啟動項，比殘餘風險更常見。
    /// 根治要改用寬字元讀登錄（windows-sys 的 RegGetValueW，專案已開 Win32_System_Registry），目前不做。
    pub fn entry() -> Option<Option<std::path::PathBuf>> {
        let o = Command::new("reg").args(["query", KEY, "/v", "ASN"]).creation_flags(NO_WINDOW).output().ok()?;
        if !o.status.success() {
            return None;
        }
        super::run_target(&String::from_utf8_lossy(&o.stdout))
    }
    pub fn set(on: bool, exe: &Path) -> Result<(), String> {
        let mut c = Command::new("reg");
        if on {
            c.args(["add", KEY, "/v", "ASN", "/t", "REG_SZ", "/d"]).arg(super::run_value(exe)).arg("/f");
        } else if entry().is_none() {
            return Ok(());
        } else {
            c.args(["delete", KEY, "/v", "ASN", "/f"]);
        }
        let o = c.creation_flags(NO_WINDOW).output().map_err(|e| e.to_string())?;
        if o.status.success() { Ok(()) } else { Err(format!("寫入登錄失敗：{}", String::from_utf8_lossy(&o.stderr).trim())) }
    }
}

/// XDG autostart 的 asn.desktop：讀、寫、刪都在這裡，檔案放在傳進來的設定資料夾底下
/// （Linux 傳 XDG_CONFIG_HOME 或 ~/.config；測試傳暫存資料夾，各系統都能跑，不必改環境變數）
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod desktop_file {
    use std::path::{Path, PathBuf};
    pub fn path(config_base: &Path) -> PathBuf {
        config_base.join("autostart").join("asn.desktop")
    }
    /// 沒有檔回 None；有檔回它的 Exec 指到哪（讀不出來是 Some(None)）
    pub fn entry(config_base: &Path) -> Option<Option<PathBuf>> {
        let f = path(config_base);
        f.is_file().then(|| std::fs::read_to_string(&f).ok().and_then(|text| super::desktop_target(&text)))
    }
    pub fn set(config_base: &Path, on: bool, exe: &Path) -> Result<(), String> {
        let f = path(config_base);
        if on {
            crate::settings::atomic::write(&f, super::desktop_entry(exe).as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| e.to_string())
        } else {
            match std::fs::remove_file(&f) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        }
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn config_base_from(xdg: Option<std::ffi::OsString>, home: &std::path::Path) -> std::path::PathBuf {
    xdg.map(std::path::PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".config"))
}

#[cfg(target_os = "linux")]
mod sys {
    use std::path::{Path, PathBuf};
    fn config_base() -> PathBuf {
        super::config_base_from(std::env::var_os("XDG_CONFIG_HOME"), &crate::identity::home_dir())
    }
    pub fn entry() -> Option<Option<PathBuf>> {
        super::desktop_file::entry(&config_base())
    }
    pub fn set(on: bool, exe: &Path) -> Result<(), String> {
        super::desktop_file::set(&config_base(), on, exe)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod sys {
    pub fn entry() -> Option<Option<std::path::PathBuf>> {
        None
    }
    pub fn set(_on: bool, _exe: &std::path::Path) -> Result<(), String> {
        Err("這個系統不支援自動啟動".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn 攔下關閉的條件_要選了縮到系統匣而且桌面真的看得到圖示() {
        let (c, f) = (CloseToTray::default(), TrayFailed::default());
        assert!(hides(&c, &f, || true));
        assert!(!hides(&c, &f, || false), "桌面沒有放圖示的地方就不能藏視窗（#7728）");
        assert!(!icon_there(&f, || false), "設定頁也要照實說");
        c.0.store(false, Ordering::Relaxed);
        assert!(!hides(&c, &f, || true));
        c.0.store(true, Ordering::Relaxed);
        f.0.store(true, Ordering::Relaxed);
        assert!(!hides(&c, &f, || true), "沒有系統匣圖示就不能藏視窗");
    }

    #[test]
    fn 提示文字帶未讀數() {
        assert_eq!(tooltip(&Tip::default()), "ASN 即時通");
        assert_eq!(tooltip(&Tip { unread: 3, ..Tip::default() }), "ASN 即時通（3 則未讀）");
    }

    #[test]
    fn 提示文字帶等待選擇的人數與每家的額度() {
        assert_eq!(tooltip(&Tip { waiting: 1, ..Tip::default() }), "ASN 即時通（1 位等待選擇）");
        let quota = vec!["Claude：5 小時剩 42%、每週剩 80%".to_string(), "Codex：每週剩 61%".to_string()];
        assert_eq!(tooltip(&Tip { unread: 3, waiting: 2, quota }), "ASN 即時通（3 則未讀，2 位等待選擇）\nClaude：5 小時剩 42%、每週剩 80%\nCodex：每週剩 61%");
    }

    #[test]
    fn 提示文字超過視窗系統的上限時整行拿掉_不切在字中間() {
        let long = "Claude：5 小時剩 8%（約 1 小時 35 分後重置）、每週剩 9%（約 5 小時 40 分後重置）".to_string();
        let text = tooltip(&Tip { unread: 3, waiting: 2, quota: vec![long.clone(), long.clone(), long.clone(), "Grok：每週剩 61%".into()] });
        assert!(text.encode_utf16().count() <= TIP_MAX_UTF16, "{}", text.encode_utf16().count());
        assert!(text.lines().skip(1).all(|l| l == long || l == "Grok：每週剩 61%"), "{text}");
        assert!(text.ends_with("Grok：每週剩 61%"), "放得下的後面幾家照樣列");
    }

    #[test]
    fn 登錄值與查詢解析() {
        assert_eq!(run_value(Path::new(r"C:\Users\a b\asn.exe")), "\"C:\\Users\\a b\\asn.exe\" --background");
        let out = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    ASN    REG_SZ    \"C:\\x\\asn.exe\" --background\r\n\r\n";
        assert!(reg_query_has_value(out));
        assert!(!reg_query_has_value("    OTHER    REG_SZ    x\r\n"));
        assert!(!reg_query_has_value(""));
    }

    #[test]
    fn 開發版路徑判斷_target_release_與_debug_大小寫不分() {
        for p in [r"D:\Github\asn\relay\asn\src-tauri\target\release\asn.exe", r"d:\x\TARGET\Debug\asn.exe", "/home/u/asn/src-tauri/target/release/asn", r"C:\a\Target\RELEASE\deps\asn.exe"] {
            assert!(is_dev_build_path(Path::new(p)), "{p}");
        }
        for p in [r"C:\Program Files\ASN\asn.exe", r"C:\Users\a\AppData\Local\ASN\asn.exe", r"D:\targets\release2\asn.exe", r"D:\x\target\asn.exe", r"D:\x\mytarget\release\asn.exe", "/opt/asn/asn"] {
            assert!(!is_dev_build_path(Path::new(p)), "{p}");
        }
    }

    #[test]
    fn 開發版寫開機啟動被拒絕_關閉放行() {
        let dev = Path::new(r"D:\g\src-tauri\target\release\asn.exe");
        assert_eq!(autostart_check(true, dev).unwrap_err(), "開發版不能設定開機自動啟動，請用正式安裝的 ASN");
        assert!(autostart_check(false, dev).is_ok(), "關閉要放行，才清得掉以前誤寫的項目");
        assert!(autostart_check(true, Path::new(r"C:\Program Files\ASN\asn.exe")).is_ok());
    }

    #[test]
    fn 啟動項指到的檔案不在了才改寫_開發版不動() {
        use std::path::{Path, PathBuf};
        let image = Path::new("/home/me/ASN.AppImage");
        let mount = PathBuf::from("/tmp/.mount_ASN_0aBcDe/usr/bin/asn");
        assert!(moved_away(Some(Some(mount.clone())), image, |_| false));
        assert!(!moved_away(Some(Some(mount.clone())), image, |_| true), "檔案還在的不碰");
        assert!(!moved_away(Some(None), image, |_| false), "看不出指到哪的不碰");
        assert!(!moved_away(None, image, |_| false), "沒開自動啟動的不會被打開");
        assert!(!moved_away(Some(Some(mount)), Path::new("/src/target/release/asn"), |_| false));
        let src = crate::settings::src_scan::prod_source(include_str!("tray.rs"));
        assert!(!src.contains("current_exe()"), "啟動項要寫 appimage::app_file()，AppImage 的執行檔路徑關掉就不見");
    }

    #[test]
    fn 開發版只當指向自己的啟動項是自己的_正式版另外清得掉誤寫與搬家留下的() {
        let dev = Path::new(r"D:\g\src-tauri\target\release\asn.exe");
        let installed = Path::new(r"C:\Users\a\AppData\Local\ASN\asn.exe");
        let other = Path::new(r"C:\Program Files\ASN\asn.exe");
        let (there, gone) = (|_: &Path| true, |_: &Path| false);
        assert!(!entry_is_ours(Some(installed), dev, there), "開發版按關不能刪到正式版的啟動項");
        assert!(!entry_is_ours(Some(installed), dev, gone));
        assert!(!entry_is_ours(None, dev, there));
        assert!(entry_is_ours(Some(dev), dev, there), "開發版清得掉自己的");
        assert!(entry_is_ours(Some(installed), installed, there));
        assert!(entry_is_ours(Some(dev), installed, there), "以前誤寫的開發版啟動項");
        assert!(entry_is_ours(Some(other), installed, gone), "搬家留下、指到不存在的檔");
        assert!(!entry_is_ours(Some(other), installed, there), "另一份還在的安裝");
        assert!(entry_is_ours(None, installed, there));
    }

    #[test]
    fn 啟動項是不是這份的_吃假的啟動項_沒有啟動項不是_有就照_entry_is_ours() {
        let installed = Path::new(r"C:\Users\a\AppData\Local\ASN\asn.exe");
        let other = Path::new(r"C:\Program Files\ASN\asn.exe");
        let (there, gone) = (|_: &Path| true, |_: &Path| false);
        assert!(!entry_mine(None, installed, there), "沒有啟動項：不是這份的");
        assert!(entry_mine(Some(Some(installed.to_path_buf())), installed, there));
        assert!(entry_mine(Some(None), installed, there), "有啟動項但看不出指到哪：正式版算這份的");
        assert!(!entry_mine(Some(Some(other.to_path_buf())), installed, there), "指向另一份還在的 ASN");
        assert!(entry_mine(Some(Some(other.to_path_buf())), installed, gone), "指到的檔已經不在");
    }

    #[test]
    fn 另一份的提示_開發版不提示也不讀啟動項_正式版只在指向另一份還在的_asn_時提示() {
        let dev = Path::new(r"D:\g\src-tauri\target\release\asn.exe");
        let installed = Path::new(r"C:\Users\a\AppData\Local\ASN\asn.exe");
        let other = Path::new(r"C:\Program Files\ASN\asn.exe");
        let (there, gone) = (|_: &Path| true, |_: &Path| false);
        let never = || -> Option<Option<std::path::PathBuf>> { panic!("開發版不該去讀系統啟動項") };
        assert_eq!(autostart_other_copy_note(dev, never, there), None, "開發版：已由 autostart_blocked 擋下，不提示、不讀啟動項");
        assert_eq!(autostart_other_copy_note(installed, || None, there), None, "沒有啟動項");
        assert_eq!(autostart_other_copy_note(installed, || Some(Some(installed.to_path_buf())), there), None, "自己的");
        assert_eq!(autostart_other_copy_note(installed, || Some(None), there), None, "看不出指到哪");
        assert_eq!(autostart_other_copy_note(installed, || Some(Some(other.to_path_buf())), there), Some(OTHER_COPY_AUTOSTART_NOTE));
        assert_eq!(autostart_other_copy_note(installed, || Some(Some(other.to_path_buf())), gone), None, "另一份已經不在：不提示");
        assert_eq!(autostart_other_copy_note(installed, || Some(Some(dev.to_path_buf())), there), None, "以前誤寫成開發版的：不提示，照舊清得掉");
        assert_eq!(OTHER_COPY_AUTOSTART_NOTE, "開機啟動目前指向另一份 ASN，打勾後會改成這一份");
    }

    #[test]
    fn 開機啟動的_desktop_檔_寫了讀得回_改壞了看不出路徑_關了就沒有() {
        let d = tempfile::tempdir().unwrap();
        let exe = Path::new("/opt/my asn/asn");
        assert_eq!(desktop_file::entry(d.path()), None, "還沒寫");
        desktop_file::set(d.path(), true, exe).unwrap();
        assert!(desktop_file::path(d.path()).is_file());
        assert_eq!(desktop_file::entry(d.path()), Some(Some(exe.to_path_buf())));
        std::fs::write(desktop_file::path(d.path()), "[Desktop Entry]\n").unwrap();
        assert_eq!(desktop_file::entry(d.path()), Some(None), "有檔但內容看不出路徑");
        desktop_file::set(d.path(), false, exe).unwrap();
        assert_eq!(desktop_file::entry(d.path()), None);
        desktop_file::set(d.path(), false, exe).unwrap();
    }

    #[test]
    fn 真的檔案走完整條線_另一份在就提示而且打勾照樣接手_另一份不在就不提示() {
        let d = tempfile::tempdir().unwrap();
        let (me, other) = (d.path().join("me-asn"), d.path().join("other-asn"));
        std::fs::write(&me, b"").unwrap();
        std::fs::write(&other, b"").unwrap();
        let note = || autostart_other_copy_note(&me, || desktop_file::entry(d.path()), Path::exists);
        let mine = || entry_mine(desktop_file::entry(d.path()), &me, Path::exists);
        assert_eq!((note(), mine()), (None, false), "還沒有啟動項");
        desktop_file::set(d.path(), true, &other).unwrap();
        assert_eq!((note(), mine()), (Some(OTHER_COPY_AUTOSTART_NOTE), false), "指向另一份還在的 ASN：提示一句");
        // 打勾（on）照樣成功：寫入前的檢查放行，寫進去的啟動項改成這一份，提示跟著消失
        assert!(autostart_check(true, &me).is_ok(), "提示不擋打勾");
        desktop_file::set(d.path(), true, &me).unwrap();
        assert_eq!(desktop_file::entry(d.path()), Some(Some(me.clone())), "蓋掉另一份的啟動項");
        assert_eq!((note(), mine()), (None, true), "接手後是這份的，不再提示");
        desktop_file::set(d.path(), true, &other).unwrap();
        std::fs::remove_file(&other).unwrap();
        assert_eq!((note(), mine()), (None, true), "另一份已經不在：不提示，算這份的");
    }

    #[test]
    fn 啟動項指到哪_登錄值與_desktop_檔都讀得回寫進去的路徑() {
        let exe = Path::new(r"C:\Users\a b\asn.exe");
        let reg = format!("\r\nHKEY_CURRENT_USER\\x\\Run\r\n    ASN    REG_SZ    {}\r\n\r\n", run_value(exe));
        assert_eq!(run_target(&reg), Some(Some(exe.to_path_buf())));
        assert_eq!(run_target("    OTHER    REG_SZ    x\r\n"), None);
        assert_eq!(run_target("    ASN    REG_SZ    \"\r\n"), Some(None));
        for p in ["/opt/my asn/asn", "/a\"b\\c"] {
            assert_eq!(desktop_target(&desktop_entry(Path::new(p))), Some(std::path::PathBuf::from(p)), "{p}");
        }
        assert_eq!(desktop_target("[Desktop Entry]\n"), None);
    }

    #[test]
    fn 開機啟動的設定資料夾_絕對路徑的_xdg_config_home_優先_沒設或相對路徑或空字串就用家目錄的_config() {
        let d = tempfile::tempdir().unwrap();
        let (xdg, empty_xdg, home) = (d.path().join("xdg"), d.path().join("empty-xdg"), d.path().join("home"));
        std::fs::create_dir_all(&empty_xdg).unwrap();
        let (in_xdg, in_home) = (Path::new("/opt/xdg-asn/asn"), Path::new("/opt/home-asn/asn"));
        desktop_file::set(&xdg, true, in_xdg).unwrap();
        desktop_file::set(&home.join(".config"), true, in_home).unwrap();
        let read = |x: Option<&std::ffi::OsStr>| desktop_file::entry(&config_base_from(x.map(std::ffi::OsString::from), &home));
        assert_eq!(read(Some(xdg.as_os_str())), Some(Some(in_xdg.to_path_buf())), "設了絕對路徑的 XDG_CONFIG_HOME 就讀它底下的 autostart");
        assert_eq!(read(Some(empty_xdg.as_os_str())), None, "設了 XDG_CONFIG_HOME 就不再讀家目錄的 .config");
        assert_eq!(read(None), Some(Some(in_home.to_path_buf())), "沒設就讀家目錄的 .config");
        assert_eq!(read(Some("relative/xdg".as_ref())), Some(Some(in_home.to_path_buf())), "相對路徑不算");
        assert_eq!(read(Some("".as_ref())), Some(Some(in_home.to_path_buf())), "空字串不算");
        assert_eq!(config_base_from(None, &home), home.join(".config"));
        assert_eq!(config_base_from(Some(xdg.clone().into_os_string()), &home), xdg);
    }

    fn hand_written_desktop(config_base: &Path, exec: &str) -> Option<Option<std::path::PathBuf>> {
        let f = desktop_file::path(config_base);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(&f, format!("[Desktop Entry]\nType=Application\nName=ASN\nTryExec=/usr/bin/true\nExec={exec}\nTerminal=false\n")).unwrap();
        desktop_file::entry(config_base)
    }

    #[test]
    fn 手寫的_desktop_檔_沒加引號帶_u_欄位碼與加引號帶空白都讀得出執行檔() {
        let d = tempfile::tempdir().unwrap();
        let at = |exec: &str| hand_written_desktop(d.path(), exec);
        assert_eq!(at("/opt/asn/asn %U"), Some(Some("/opt/asn/asn".into())), "沒加引號：%U 是欄位碼，不是路徑的一部分");
        assert_eq!(at("/opt/asn/asn\t%U"), Some(Some("/opt/asn/asn".into())), "沒加引號：用 tab 隔開也一樣");
        assert_eq!(at("\"/opt/my asn/asn\" --background"), Some(Some("/opt/my asn/asn".into())), "加引號：路徑裡的空白要留著");
        assert_eq!(at("\"/opt/my asn/asn\" %U"), Some(Some("/opt/my asn/asn".into())));
        assert_eq!(at("/opt/asn/asn --background"), Some(Some("/opt/asn/asn".into())));
        assert_eq!(at("/opt/asn/asn"), Some(Some("/opt/asn/asn".into())));
        assert_eq!(at(""), Some(None), "Exec 是空的：有檔但看不出路徑");
    }

    #[test]
    fn 另一份寫的_desktop_檔沒加引號帶_u_仍認得出是另一份_提示一句而且按關不刪() {
        let d = tempfile::tempdir().unwrap();
        let (me, other) = (Path::new("/opt/me/asn"), Path::new("/opt/asn/asn"));
        let exists = |p: &Path| p == me || p == other;
        let entry = hand_written_desktop(d.path(), "/opt/asn/asn %U");
        assert!(!entry_mine(entry.clone(), me, exists), "指向另一份還在的 ASN：不是這份的，按關不能刪");
        assert_eq!(autostart_other_copy_note(me, || entry, exists), Some(OTHER_COPY_AUTOSTART_NOTE));
        assert!(entry_mine(hand_written_desktop(d.path(), "/opt/me/asn %U"), me, exists), "指向自己：是這份的");
    }

    #[test]
    fn desktop_檔內容() {
        let t = desktop_entry(Path::new("/opt/my asn/asn"));
        assert!(t.starts_with("[Desktop Entry]\n") && t.contains("Exec=\"/opt/my asn/asn\" --background\n") && t.contains("Terminal=false"));
        assert!(desktop_entry(Path::new("/a\"b")).contains("Exec=\"/a\\\"b\""));
    }
}
