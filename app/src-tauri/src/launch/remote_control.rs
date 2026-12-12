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
    super::prefs::launch_prefs_get_sync(data_dir).is_ok_and(|p| enabled(&p))
}

pub fn has(args: &[String]) -> bool {
    args.iter().any(|a| a == FLAG || a.starts_with(&format!("{FLAG}=")))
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

pub fn align(args: Vec<String>, on: bool, title: &str) -> Vec<String> {
    if !on {
        return strip(&args);
    }
    let mut out = args;
    if !has(&out) && !title.is_empty() {
        out.extend([FLAG.to_string(), title.to_string()]);
    }
    out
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
        p.args.extend([FLAG.to_string(), NAME_SLOT.to_string()]);
    }
}

#[cfg(test)]
#[path = "remote_control_tests.rs"]
mod tests;
