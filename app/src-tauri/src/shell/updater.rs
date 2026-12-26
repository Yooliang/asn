//! 自動更新（tauri-plugin-updater）：檢查、下載、驗簽、安裝都在 Rust 端；前端只拿得到「有沒有新版」與下載進度。
//! 更新來源與驗簽公鑰寫在 tauri.conf.json 的 plugins.updater（網址固定 https；只接受私鑰簽過的更新檔）。
//! 外掛本身的 JS 指令不開權限（capabilities 不含 updater:*）：前端只能呼叫下面兩個自訂命令。
use crate::App;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// 檢查到的新版（等使用者按「更新」才下載）與是否正在安裝
#[derive(Default)]
pub struct Pending {
    update: Mutex<Option<Update>>,
    busy: AtomicBool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: Option<u64>,
}

/// 更新說明只取前 2000 字（避免伺服器亂塞超長內容進介面）
pub fn clean_notes(body: Option<&str>) -> String {
    body.unwrap_or("").trim().chars().take(2000).collect()
}

/// 前端的檢查：`--shot` 模式不檢查（不碰網路）；沒有新版回 null
#[tauri::command]
pub async fn update_check(app: AppHandle, st: State<'_, App>, pending: State<'_, Pending>) -> Result<Option<UpdateInfo>, String> {
    if st.shot.is_some() {
        return Ok(None);
    }
    let updater = app.updater().map_err(|e| format!("無法檢查更新：{e}"))?;
    let (found, note) = crate::site_releases::update_feed::settle_check(updater.check().await.map_err(check_miss))?;
    if let Some(n) = note {
        elog!("[ASN] 更新：{n}");
    }
    let info = found.as_ref().map(|u| UpdateInfo { version: u.version.clone(), notes: clean_notes(u.body.as_deref()) });
    *pending.update.lock().unwrap() = found;
    Ok(info)
}

/// 誰觸發這次安裝（記進 ui.log，事後查得到是本機按的還是別台交辦的）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    /// 本機名單上方的「更新」鈕
    Local,
    /// 本人在別台按「更新」，經在線回報交辦
    Remote,
}

/// ui.log 的一行：誰觸發、從哪版到哪版（不記任何內容或網址）
pub fn install_log_line(now_ms: i64, trigger: Trigger, from: &str, to: &str) -> String {
    let who = match trigger {
        Trigger::Local => "本機按「更新」",
        Trigger::Remote => "別台交辦的遠端更新",
    };
    format!("{} info [ASN] 更新：開始下載並安裝（{who}），{from} → {to}", crate::quota_core::iso_secs(now_ms))
}

pub const DEB_TEXT: &str = "這台的 ASN 是用 deb 裝的，不能自己更新，請到官網下載新版的 deb 再裝一次";
pub const NOT_REOPENED_TEXT: &str = "新版已經裝好，但沒辦法自己重開，請關掉 ASN 再打開";

fn cannot_update_itself(bundle: Option<tauri::utils::config::BundleType>) -> Option<&'static str> {
    (bundle == Some(tauri::utils::config::BundleType::Deb)).then_some(DEB_TEXT)
}

#[tauri::command]
pub async fn update_install(app: AppHandle, st: State<'_, App>, pending: State<'_, Pending>) -> Result<(), String> {
    install_from(app, st, pending, Trigger::Local).await
}

async fn install_from(app: AppHandle, st: State<'_, App>, pending: State<'_, Pending>, trigger: Trigger) -> Result<(), String> {
    if st.shot.is_some() {
        return Err("--shot 模式不更新".into());
    }
    if let Some(why) = cannot_update_itself(tauri::utils::platform::bundle_type()) {
        return Err(why.into());
    }
    let update = pending.update.lock().unwrap().clone().ok_or("沒有可安裝的新版，請先檢查更新")?;
    if pending.busy.swap(true, Ordering::SeqCst) {
        return Err(BUSY_TEXT.into());
    }
    let now = crate::heartbeat::now_ms() as i64;
    let _ = crate::ui_log::append(&st.work_dir, &[install_log_line(now, trigger, env!("CARGO_PKG_VERSION"), &update.version)]);
    let mut r = run_install(&app, &update).await;
    if r.is_ok() && !cfg!(windows) {
        r = crate::relaunch::relaunch_and_exit(&app, &st.work_dir, "更新完成", crate::relaunch::EXIT_DELAY).await.map_err(|_| NOT_REOPENED_TEXT.into());
    }
    if let Err(e) = &r {
        let _ = crate::ui_log::append(&st.work_dir, &[format!("{} info [ASN] 更新：沒有完成（{e}）", crate::quota_core::iso_secs(crate::heartbeat::now_ms() as i64))]);
    }
    pending.busy.store(false, Ordering::SeqCst);
    r
}

/// 遠端更新（名單上本人按「更新」，由後台旗標觸發）的結果
#[derive(Debug, PartialEq)]
pub enum Remote {
    /// 已是最新版，沒有東西要裝
    Latest,
    /// 這台正在更新中（使用者自己按了更新）：不重複啟動，也不回報
    Busy,
    /// 下載、驗簽、安裝都完成（Windows 安裝程式會接手重開，通常不會回到這裡）
    Installed,
}

/// 遠端更新走跟設定頁「更新」同一條路：檢查 → 下載 → 驗簽 → 安裝 → 重開。不經 AI、不經前端。
pub async fn run_remote(app: &AppHandle) -> Result<Remote, String> {
    if app.state::<Pending>().busy.load(Ordering::SeqCst) {
        return Ok(Remote::Busy);
    }
    if update_check(app.clone(), app.state::<App>(), app.state::<Pending>()).await?.is_none() {
        return Ok(Remote::Latest);
    }
    match install_from(app.clone(), app.state::<App>(), app.state::<Pending>(), Trigger::Remote).await {
        Ok(()) => Ok(Remote::Installed),
        Err(e) if e == BUSY_TEXT => Ok(Remote::Busy),
        Err(e) => Err(e),
    }
}

const BUSY_TEXT: &str = "正在更新中";

async fn run_install(app: &AppHandle, update: &Update) -> Result<(), String> {
    let mut done: u64 = 0;
    let h = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                done += chunk as u64;
                let _ = h.emit("update-progress", Progress { done, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("下載或驗簽失敗：{e}"))?;
    let was_running = if cfg!(windows) {
        let was_running = app.state::<crate::bridge::Manager>().drain_for_relaunch(crate::relaunch::DRAIN_TIMEOUT).await;
        crate::cleanup(app);
        was_running
    } else {
        false
    };
    if let Err(e) = update.install(bytes) {
        #[cfg(desktop)]
        if let Some(gd) = crate::guard::guard_dir() {
            crate::guard::note_still_running(&gd, std::process::id(), crate::heartbeat::now_ms());
        }
        app.state::<crate::bridge::Manager>().resume_after_failed_relaunch(was_running);
        if let Some(r) = &app.state::<App>().relay {
            r.resume_presence();
        }
        return Err(format!("安裝失敗：{e}"));
    }
    Ok(())
}

fn check_miss(e: tauri_plugin_updater::Error) -> crate::site_releases::update_feed::CheckMiss {
    use crate::site_releases::update_feed::CheckMiss;
    use tauri_plugin_updater::Error;
    match e {
        Error::TargetNotFound(t) => CheckMiss::NoPlatform(vec![t]),
        Error::TargetsNotFound(ts) => CheckMiss::NoPlatform(ts),
        e => CheckMiss::Failed(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 安裝沒成功_收發室和在線回報都接回來() {
        let src = crate::settings::src_scan::prod_source(include_str!("updater.rs"));
        let run = src.split("async fn run_install").nth(1).unwrap();
        let (drain, cleanup, install) = (run.find("drain_for_relaunch(").unwrap(), run.find("crate::cleanup(app)").unwrap(), run.find("update.install(").unwrap());
        assert!(drain < cleanup && cleanup < install, "先記下收發室有沒有在跑，再收尾");
        let failed = run[install..].split("return Err").next().unwrap();
        for step in ["resume_after_failed_relaunch(was_running)", "resume_presence()"] {
            assert!(failed.contains(step), "少了 {step}");
        }
    }

    #[test]
    fn 更新說明_沒有就空字串_太長截斷() {
        assert_eq!(clean_notes(None), "");
        assert_eq!(clean_notes(Some("  修好了\n第二行 ")), "修好了\n第二行");
        assert_eq!(clean_notes(Some(&"字".repeat(5000))).chars().count(), 2000);
    }

    #[test]
    fn deb_裝的直接請人去官網下載_其他照舊() {
        use tauri::utils::config::BundleType;
        assert_eq!(cannot_update_itself(Some(BundleType::Deb)), Some(DEB_TEXT));
        for b in [None, Some(BundleType::AppImage), Some(BundleType::Nsis)] {
            assert_eq!(cannot_update_itself(b), None);
        }
        let src = crate::settings::src_scan::prod_source(include_str!("updater.rs"));
        let body = src.split("async fn install_from").nth(1).unwrap().split("async fn run_install").next().unwrap();
        assert!(body.find("cannot_update_itself(").unwrap() < body.find("run_install(").unwrap(), "要在下載前就說");
        assert!(body.find("run_install(").unwrap() < body.find("relaunch_and_exit(").unwrap(), "裝好才重開");
    }

    #[test]
    fn 安裝時記一行_誰觸發_從哪版到哪版() {
        let now = 1_794_276_711_000;
        let l = install_log_line(now, Trigger::Local, "0.2.12", "0.2.13");
        assert_eq!(l, "2026-11-10T02:11:51Z info [ASN] 更新：開始下載並安裝（本機按「更新」），0.2.12 → 0.2.13");
        assert!(install_log_line(now, Trigger::Remote, "0.2.12", "0.2.13").contains("（別台交辦的遠端更新）"));
        // 兩個入口都要經過記這一行的函式
        let src = include_str!("updater.rs");
        assert!(src.contains("install_from(app, st, pending, Trigger::Local)"));
        assert!(src.contains("Trigger::Remote).await"));
    }

    #[test]
    fn 外掛說找不到這個系統的檔_算沒有新版_其他錯誤照舊失敗_8017() {
        use crate::site_releases::update_feed::settle_check;
        use tauri_plugin_updater::Error;
        let r = settle_check::<()>(Err(check_miss(Error::TargetsNotFound(vec!["linux-x86_64".into()]))));
        assert_eq!(r, Ok((None, Some("官網最新版沒有這個系統的檔（linux-x86_64），當作已是最新版".to_string()))));
        let one = settle_check::<()>(Err(check_miss(Error::TargetNotFound("windows-x86_64".into()))));
        assert_eq!(one.unwrap().0, None);
        let other = settle_check::<()>(Err(check_miss(Error::ReleaseNotFound)));
        assert_eq!(other, Err("檢查更新失敗：Could not fetch a valid release JSON from the remote".to_string()));
    }

    #[test]
    fn 設定檔_更新來源固定_https_且有公鑰() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let u = &conf["plugins"]["updater"];
        let eps = u["endpoints"].as_array().unwrap();
        assert!(!eps.is_empty() && eps.iter().all(|e| e.as_str().unwrap().starts_with("https://asnmessenger.web.app/update/")));
        assert!(u["pubkey"].as_str().unwrap().len() > 60);
        assert_eq!(conf["bundle"]["createUpdaterArtifacts"], true);
    }
}
