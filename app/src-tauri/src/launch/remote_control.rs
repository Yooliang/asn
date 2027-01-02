use super::config::LaunchConfig;
use super::profiles::{LaunchMode, Profile, CLAUDE_DEFAULT_ARGS};
use serde_json::Value;
use std::path::Path;

pub(crate) const FLAG: &str = "--remote-control";
pub(crate) const NAME_SLOT: &str = "{name}";
pub const PREF_KEY: &str = "claudeRemoteControl";

pub fn enabled(prefs: &Value) -> bool {
    prefs.get(PREF_KEY).and_then(Value::as_bool) == Some(true)
}

pub fn pref_on(data_dir: &Path) -> bool {
    on_with(data_dir, crate::settings::account_security::read(data_dir))
}

pub fn on_with(data_dir: &Path, read: (crate::settings::account_security::AccountSecurity, crate::settings::account_security::Known)) -> bool {
    let local = || super::prefs::launch_prefs_get_sync(data_dir).is_ok_and(|p| enabled(&p));
    if read.1 == crate::settings::account_security::Known::Read {
        return read.0.remote_control;
    }
    crate::settings::account_security::no_looser(read, crate::settings::account_security::AccountSecurity { remote_control: local(), ..crate::settings::account_security::LOCAL_ALL_ON }).remote_control
}

fn options_end(args: &[String]) -> usize {
    args.iter().position(|a| a == "--").unwrap_or(args.len())
}

pub(crate) fn add_options(args: &mut Vec<String>, extra: impl IntoIterator<Item = String>) {
    let at = options_end(args);
    args.splice(at..at, extra);
}

pub fn has(args: &[String]) -> bool {
    args[..options_end(args)].iter().any(|a| a == FLAG || a.starts_with(&format!("{FLAG}=")))
}

pub fn strip(args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == FLAG {
            i += if args.get(i + 1).is_some_and(|v| !v.starts_with('-')) { 2 } else { 1 };
            continue;
        }
        if !a.starts_with(&format!("{FLAG}=")) {
            out.push(a.clone());
        }
        i += 1;
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reopen {
    Add,
    Keep,
    Strip,
}

pub fn written_in(cfg: &LaunchConfig) -> bool {
    cfg.profiles.values().any(|p| is_claude_window(p) && has(&p.args))
}

pub fn reopen_mode_from(on: bool, cfg: &Result<LaunchConfig, String>) -> Reopen {
    if on {
        Reopen::Add
    } else if cfg.as_ref().is_ok_and(written_in) {
        Reopen::Keep
    } else {
        Reopen::Strip
    }
}

pub fn reopen_mode(data_dir: &Path) -> Reopen {
    reopen_mode_from(pref_on(data_dir), &super::config::load_launch_config())
}

pub fn align(args: Vec<String>, mode: Reopen, title: &str) -> Vec<String> {
    match mode {
        Reopen::Strip => strip(&args),
        Reopen::Keep => args,
        Reopen::Add => {
            let mut out = args;
            if !has(&out) && !title.is_empty() {
                add_options(&mut out, [FLAG.to_string(), title.to_string()]);
            }
            out
        }
    }
}

pub(crate) fn is_claude_window(p: &Profile) -> bool {
    p.mode == LaunchMode::Window && !p.disabled && (p.engine == "claude" || (p.engine.is_empty() && super::resume::is_claude_command(&p.command)))
}

pub(crate) fn is_old_default(args: &[String]) -> bool {
    let tail = [FLAG, NAME_SLOT];
    let full = CLAUDE_DEFAULT_ARGS.iter().chain(tail.iter());
    let without_bypass = CLAUDE_DEFAULT_ARGS[1..].iter().chain(tail.iter());
    let given = || args.iter().map(String::as_str);
    full.copied().eq(given()) || without_bypass.copied().eq(given())
}

pub(crate) fn migrate_old_default(p: &mut Profile) -> bool {
    if !(p.engine.is_empty() || p.engine == "claude") || !is_old_default(&p.args) {
        return false;
    }
    p.args = strip(&p.args);
    true
}

pub fn apply(cfg: &mut LaunchConfig, on: bool) {
    if !on {
        return;
    }
    for p in cfg.profiles.values_mut().filter(|p| is_claude_window(p) && !has(&p.args)) {
        add_options(&mut p.args, [FLAG.to_string(), NAME_SLOT.to_string()]);
    }
}

#[cfg(test)]
#[path = "remote_control_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "remote_control_end_tests.rs"]
mod end_tests;
