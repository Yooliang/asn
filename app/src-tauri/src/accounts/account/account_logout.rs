use crate::auth::AuthState;
use crate::App;
use tauri::AppHandle;

#[cfg(desktop)]
pub use desktop::{at_startup, before, partners_closed, signed_in, undo_if};

#[cfg(not(desktop))]
pub async fn before(_app: &App, _auth: &AuthState, _handle: &AppHandle, _close: bool) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(desktop))]
pub fn undo_if(_closed: bool, _app: &App, _handle: &AppHandle, out: Result<(), String>) -> Result<(), String> {
    out
}

#[cfg(not(desktop))]
pub fn partners_closed(_app: &App) -> bool {
    false
}

#[cfg(not(desktop))]
pub fn signed_in(_app: &App, _auth: &AuthState, _handle: &AppHandle, _state: &str) {}

#[cfg(desktop)]
pub mod desktop {
    use super::super::switch;
    use super::{App, AppHandle, AuthState};
    use crate::bridge::known::{Known, KNOWN_FILE};
    use crate::bridge::partner_ops::logout::{count, CloseFail, OpenCount};
    use crate::bridge::partner_ops::PartnerOps;
    use crate::bridge::Manager;
    use crate::heartbeat::now_ms;
    use crate::launch::auto_resume::{at_login::after_login, boot_ms};
    use crate::launch::logout_list::{self, Row, State};
    use crate::launch::mux_watch::ui_log_fn;
    use std::path::Path;
    use std::sync::Arc;
    use tauri::Manager as _;

    fn known(work_dir: &Path) -> Known {
        Known::load(&work_dir.join(KNOWN_FILE), now_ms())
    }

    fn note(work_dir: &Path, state: State, rows: &[Row]) -> Result<(), String> {
        let now = now_ms();
        logout_list::note(work_dir, state, rows, boot_ms(now), now)
    }

    fn mark(work_dir: &Path, state: State) {
        if let Err(e) = logout_list::mark(work_dir, state, now_ms()) {
            elog!("[logout] list state not saved: {e}");
        }
    }

    fn only_note(ops: &PartnerOps, work_dir: &Path) -> Result<(), String> {
        let open = ops.open_now(&known(work_dir)).ok_or("partners unreadable")?;
        note(work_dir, State::Open, &open.into_iter().filter(|p| p.by_asn).map(|p| p.row).collect::<Vec<_>>())
    }

    pub(crate) fn fail_text(why: CloseFail) -> String {
        match why {
            CloseFail::NoList => crate::i18n::text("zh-Hant", "logout.no_list", &[]),
            CloseFail::NotSaved(e) => {
                elog!("[logout] list not saved: {e}");
                crate::i18n::text("zh-Hant", "logout.not_saved", &[])
            }
            CloseFail::Left(names) => crate::i18n::text("zh-Hant", "logout.left", &[("names", &names.iter().map(|n| format!("「{n}」")).collect::<Vec<_>>().join("、"))]),
        }
    }

    pub(crate) fn close(ops: &PartnerOps, work_dir: &Path) -> Result<(), String> {
        ops.close_all(&known(work_dir), &|rows| note(work_dir, State::Closing, rows)).map_err(|why| {
            if logout_list::stopped(work_dir) {
                mark(work_dir, State::Failed);
            }
            fail_text(why)
        })
    }

    async fn in_background<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
        tauri::async_runtime::spawn_blocking(f).await.map_err(|e| {
            elog!("[logout] background step failed: {e}");
            crate::i18n::text("zh-Hant", "common.background_interrupted", &[])
        })
    }

    pub async fn before(app: &App, auth: &AuthState, handle: &AppHandle, want_close: bool) -> Result<bool, String> {
        if app.shot.is_some() || app.work_dir.as_os_str().is_empty() || switch::held(&app.data_dir, auth) {
            return Ok(false);
        }
        let mgr = handle.state::<Manager>();
        let (ops, dir): (Option<Arc<PartnerOps>>, _) = (mgr.partner_ops(), app.work_dir.clone());
        if !want_close {
            let noted = in_background(move || ops.ok_or_else(|| "bridge not running".to_string()).and_then(|o| only_note(&o, &dir))).await?;
            if let Err(e) = noted {
                elog!("[logout] open partners not noted: {e}");
            }
            return Ok(false);
        }
        let ops = ops.ok_or_else(|| crate::i18n::text("zh-Hant", "logout.no_bridge", &[]))?;
        in_background(move || close(&ops, &dir)).await??;
        mgr.drain_for_relaunch(crate::relaunch::DRAIN_TIMEOUT).await;
        mark(&app.work_dir, State::Closed);
        Ok(true)
    }

    pub fn undo_if(closed: bool, app: &App, handle: &AppHandle, out: Result<(), String>) -> Result<(), String> {
        out.map_err(|e| {
            if !closed {
                return e;
            }
            mark(&app.work_dir, State::Failed);
            handle.state::<Manager>().start_if_enabled();
            format!("{e}\n{}", crate::i18n::text("zh-Hant", "logout.closed_anyway", &[]))
        })
    }

    pub fn signed_in(app: &App, auth: &AuthState, handle: &AppHandle, state: &str) {
        if app.shot.is_some() || ["other_account", "created"].contains(&state) || switch::held(&app.data_dir, auth) {
            return;
        }
        after_login(&app.work_dir, &app.data_dir, ui_log_fn(&app.work_dir));
        handle.state::<Manager>().start_if_enabled();
    }

    pub fn partners_closed(app: &App) -> bool {
        logout_list::stopped(&app.work_dir)
    }

    pub fn at_startup(is_shot: bool, work_dir: &Path, data_dir: &Path, auth: &AuthState) {
        if !is_shot && auth.status().signed_in && !switch::held(data_dir, auth) {
            after_login(work_dir, data_dir, ui_log_fn(work_dir));
        }
    }

    #[tauri::command]
    pub async fn logout_partners(app: tauri::State<'_, App>, m: tauri::State<'_, Manager>) -> Result<Option<OpenCount>, String> {
        let (ops, dir) = (m.partner_ops(), app.work_dir.clone());
        in_background(move || ops.and_then(|o| o.open_now(&known(&dir))).map(|open| count(&open))).await
    }
}
