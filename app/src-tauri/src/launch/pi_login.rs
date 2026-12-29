use super::config::{build_spawn_spec, LaunchConfig, LaunchReq};
use super::pi::ExtState;
use super::pi_term::PiOpened;
use crate::agent_setup::remote::{gate_login, Gate, REFUSE_BAD_REQUEST};
use crate::bridge::launcher::TERM_NO_CONSENT;
use crate::relay::{Relay, SetupAsk, LOGIN_WINDOW_MODE, login_window_unavailable};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn opened() -> String { crate::i18n::text("zh-Hant", "pi_login.opened", &[]) }
pub(crate) fn no_ext() -> String { crate::i18n::text("zh-Hant", "pi_login.no_ext", &[]) }
pub(crate) fn no_dir() -> String { crate::i18n::text("zh-Hant", "pi_login.no_dir", &[]) }
pub(crate) const LOGIN_ENV: &str = "ASN_PI_LOGIN";
fn window_name() -> String { crate::i18n::text("zh-Hant", "pi_login.window", &[]) }
const FOLDER: &str = "pi-login";

type Open<'a> = &'a dyn Fn(&str, &str, &[String], &Path, &[(String, String)]) -> Result<PiOpened, String>;

fn open_with(config: &LaunchConfig, ext: ExtState, asn_home: &Path, open: Open) -> Result<Value, String> {
    if let Some(why) = config.profiles.get("pi").ok_or(super::pi_setup::NO_PI_MSG)?.why_disabled() {
        return Err(why);
    }
    if ext == ExtState::Missing {
        return Err(no_ext());
    }
    let dir = asn_home.join(FOLDER);
    std::fs::create_dir_all(&dir).map_err(|e| {
        elog!("開 pi 登入視窗：資料夾建不起來：{e}");
        no_dir()
    })?;
    let title = window_name();
    let req = LaunchReq { profile: "pi", name: &title, cwd: dir.to_string_lossy().into_owned() };
    let (command, args, cwd) = build_spawn_spec(config, &req)?;
    let mut plan = super::pi::plan(&title, &args, ext, "", &dir, crate::heartbeat::now_ms())?;
    plan.env.push((LOGIN_ENV.into(), "1".into()));
    let opened = open(&title, &command, &plan.args, &cwd, &plan.env)?;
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
        ("pi", true) => gate_login(token, &ask.by),
        ("pi", false) => Gate::Refuse(TERM_NO_CONSENT),
        _ => Gate::Refuse(REFUSE_BAD_REQUEST),
    };
    if let Gate::Refuse(why) = verdict {
        elog!("別台要求開 pi 登入視窗被拒絕：{why}");
        relay.report_setup_result(false, why, None).await;
        return;
    }
    match super::blocking_timeout(open).await {
        Ok(_) => relay.report_setup_result(true, &opened(), None).await,
        Err(e) => {
            elog!("別台要求開 pi 登入視窗，沒開成：{e}");
            relay.report_setup_result(false, &login_window_unavailable(), None).await;
        }
    }
}

#[cfg(test)]
#[path = "pi_login_tests.rs"]
mod tests;
