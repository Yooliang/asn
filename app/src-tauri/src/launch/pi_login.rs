use super::config::{build_spawn_spec, LaunchConfig, LaunchReq};
use super::pi::ExtState;
use super::pi_term::PiOpened;
use crate::agent_setup::remote::{gate_relogin, Gate, REFUSE_BAD_REQUEST};
use crate::bridge::launcher::TERM_NO_CONSENT;
use crate::relay::{Relay, SetupAsk, LOGIN_WINDOW_MODE, LOGIN_WINDOW_UNAVAILABLE};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) const OPENED: &str = "已在那台電腦打開 pi 的登入視窗，並打好 /login";
pub(crate) const NO_EXT: &str = "找不到 ASN 附的 pi 擴充，開不了登入視窗。請重新安裝 ASN 後再試";
pub(crate) const NO_DIR: &str = "這台電腦的 ASN 資料夾寫不進去，開不了登入視窗。請檢查剩餘空間和權限後再試";
pub(crate) const LOGIN_ENV: &str = "ASN_PI_LOGIN";
const WINDOW_NAME: &str = "登入 pi";
const FOLDER: &str = "pi-login";

type Open<'a> = &'a dyn Fn(&str, &str, &[String], &Path, &[(String, String)]) -> Result<PiOpened, String>;

fn open_with(config: &LaunchConfig, ext: ExtState, asn_home: &Path, open: Open) -> Result<Value, String> {
    if let Some(why) = config.profiles.get("pi").ok_or(super::pi_setup::NO_PI_MSG)?.why_disabled() {
        return Err(why);
    }
    if ext == ExtState::Missing {
        return Err(NO_EXT.into());
    }
    let dir = asn_home.join(FOLDER);
    std::fs::create_dir_all(&dir).map_err(|e| {
        elog!("開 pi 登入視窗：資料夾建不起來：{e}");
        NO_DIR.to_string()
    })?;
    let req = LaunchReq { profile: "pi", name: WINDOW_NAME, cwd: dir.to_string_lossy().into_owned() };
    let (command, args, cwd) = build_spawn_spec(config, &req)?;
    let mut plan = super::pi::plan(WINDOW_NAME, &args, ext, "", &dir, crate::heartbeat::now_ms())?;
    plan.env.push((LOGIN_ENV.into(), "1".into()));
    let opened = open(WINDOW_NAME, &command, &plan.args, &cwd, &plan.env)?;
    let mut out = json!({ "ok": true, "pid": opened.pid, "in_term_service": opened.in_term_service });
    if let Some(n) = opened.note {
        out["note"] = json!(n);
    }
    Ok(out)
}

#[cfg(all(feature = "gui", desktop))]
pub(crate) fn open_real() -> Result<Value, String> {
    open_with(&super::config::load_launch_config()?, super::pi::resolve_ext_state(), &crate::identity::relay_home(), &|name, command, args, cwd, env| super::pi_term::open_pi_real(name, command, args, cwd, false, env))
}

fn caps(data_dir: &Path, has_pi: impl FnOnce() -> bool) -> Option<Value> {
    (crate::bridge::remote_management_on(data_dir) && has_pi()).then(|| json!({ LOGIN_WINDOW_MODE: 1 }))
}

pub(crate) fn caps_real(data_dir: &Path) -> Option<Value> {
    caps(data_dir, || crate::agent_tools::resolve_binary("pi").is_some())
}

pub(crate) async fn answer(relay: &Relay, ask: &SetupAsk, launch_on: bool, token: Option<&str>, open: impl FnOnce() -> Result<Value, String> + Send + 'static) {
    let verdict = match (ask.kind.as_str(), launch_on) {
        ("pi", true) => gate_relogin(token, &ask.by),
        ("pi", false) => Gate::Refuse(TERM_NO_CONSENT),
        _ => Gate::Refuse(REFUSE_BAD_REQUEST),
    };
    if let Gate::Refuse(why) = verdict {
        elog!("別台要求開 pi 登入視窗被拒絕：{why}");
        relay.report_setup_result(false, why, None).await;
        return;
    }
    match super::blocking_timeout(open).await {
        Ok(_) => relay.report_setup_result(true, OPENED, None).await,
        Err(e) => {
            elog!("別台要求開 pi 登入視窗，沒開成：{e}");
            relay.report_setup_result(false, LOGIN_WINDOW_UNAVAILABLE, None).await;
        }
    }
}

#[cfg(test)]
#[path = "pi_login_tests.rs"]
mod tests;
