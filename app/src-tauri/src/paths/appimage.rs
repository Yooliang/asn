use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

const RUNTIME_VARS: [&str; 4] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

fn mounted(exe: &Path, dir: Option<&OsStr>) -> Option<PathBuf> {
    let dir = PathBuf::from(dir.filter(|d| !d.is_empty())?);
    let same = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    same(exe).starts_with(same(&dir)).then_some(dir)
}

fn dir() -> Option<&'static Path> {
    static DIR: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        if !cfg!(target_os = "linux") {
            return None;
        }
        mounted(&std::env::current_exe().ok()?, std::env::var_os("APPDIR").as_deref())
    })
    .as_deref()
}

pub fn running() -> bool {
    dir().is_some()
}

fn kept(dir: &Path, name: &OsStr, value: &OsStr) -> Option<OsString> {
    let (Some(d), Some(n), Some(v)) = (dir.to_str(), name.to_str(), value.to_str()) else { return Some(value.to_os_string()) };
    if RUNTIME_VARS.contains(&n) || (n == "GTK_THEME" && matches!(v, "Adwaita:light" | "Adwaita:dark")) {
        return None;
    }
    let ours = |s: &str| Path::new(s).starts_with(d);
    if !v.split(':').any(ours) {
        return Some(value.to_os_string());
    }
    let rest: Vec<&str> = v.split(':').filter(|s| !s.is_empty() && !ours(s)).collect();
    (!rest.is_empty()).then(|| rest.join(":").into())
}

fn kept_vars(dir: Option<&Path>, vars: impl Iterator<Item = (OsString, OsString)>) -> Vec<(OsString, OsString)> {
    match dir {
        None => vars.collect(),
        Some(d) => vars.filter_map(|(k, v)| kept(d, &k, &v).map(|v| (k, v))).collect(),
    }
}

pub fn vars_os() -> Vec<(OsString, OsString)> {
    kept_vars(dir(), std::env::vars_os())
}

pub fn vars() -> Vec<(String, String)> {
    if dir().is_none() {
        return std::env::vars().collect();
    }
    vars_os().into_iter().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect()
}

fn clean_for(dir: Option<&Path>, vars: impl Iterator<Item = (OsString, OsString)>, cmd: &mut std::process::Command) {
    let Some(d) = dir else { return };
    let set: Vec<OsString> = cmd.get_envs().map(|(k, _)| k.to_os_string()).collect();
    for (k, v) in vars.filter(|(k, _)| !set.contains(k)) {
        match kept(d, &k, &v) {
            None => {
                cmd.env_remove(&k);
            }
            Some(new) if new != v => {
                cmd.env(&k, new);
            }
            Some(_) => {}
        }
    }
}

pub fn clean(cmd: &mut std::process::Command) -> &mut std::process::Command {
    clean_for(dir(), std::env::vars_os(), cmd);
    cmd
}

fn file_from(dir: Option<&Path>, image: Option<OsString>, exe: PathBuf) -> PathBuf {
    dir.and(image).map(PathBuf::from).filter(|p| p.is_file()).unwrap_or(exe)
}

pub fn app_file() -> std::io::Result<PathBuf> {
    Ok(file_from(dir(), std::env::var_os("APPIMAGE"), std::env::current_exe()?))
}

#[cfg(test)]
#[path = "appimage_tests.rs"]
mod tests;
