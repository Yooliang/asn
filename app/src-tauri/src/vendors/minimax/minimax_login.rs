use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const AUTH: &str = "auth.json";
const STATE: &str = "auth-state.json";
const REGIONS: [&str; 2] = ["en", "cn"];
const BY_LOGIN: &str = "login:";
const LOCK_STALE: Duration = Duration::from_secs(90);

pub(crate) fn mcode_dir(home: &Path, env: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    let set = |name| env(name).filter(|v| !v.is_empty());
    match (set("MINIMAX_DATA_DIR"), set("MINIMAX_PROFILE")) {
        (Some(dir), _) => PathBuf::from(dir),
        (None, Some(profile)) if profile != "default" => home.join(format!(".minimax-{}", profile.to_string_lossy())),
        _ => home.join(".minimax"),
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct Login {
    pub region: String,
    pub who: String,
    auth: String,
    state: String,
}

#[derive(PartialEq)]
pub(crate) enum Found {
    Nobody,
    Renewing,
    In(Login),
}

fn folder(mcode: &Path, region: &str) -> PathBuf {
    mcode.join("auth").join("prod").join(region).join("mcode-public")
}

fn region_file(mcode: &Path) -> PathBuf {
    mcode.join("preferences").join("mcode-region.json")
}

fn json_at(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub(crate) fn region_of(mcode: &Path) -> Option<String> {
    let chosen = json_at(&region_file(mcode)).and_then(|v| v["regions"]["prod"].as_str().map(str::to_string));
    let newest = || {
        let when = |r: &&&str| std::fs::metadata(folder(mcode, r).join(STATE)).and_then(|m| m.modified()).ok();
        REGIONS.iter().filter(|r| when(r).is_some()).max_by_key(when).map(|r| r.to_string())
    };
    chosen.filter(|r| REGIONS.contains(&r.as_str())).or_else(newest)
}

fn owner(record: &Value) -> Option<String> {
    let text = |key: &str| record[key].as_str().filter(|v| !v.is_empty());
    match (text("accountId"), text("subject")) {
        (None, None) => text("loginEpoch").map(|e| format!("{BY_LOGIN}{e}")),
        (account, subject) => Some(format!("{}/{}", account.unwrap_or(""), subject.unwrap_or(""))),
    }
}

fn usable(record: &Value, state: &Value) -> bool {
    let filled = |key: &str| record[key].as_str().is_some_and(|v| !v.is_empty());
    filled("accessToken") && filled("refreshToken") && record["clientId"] == "mcode-public" && record["generation"].is_u64() && record["generation"] == state["generation"]
}

fn paired(region: &str, files: &Files) -> Found {
    let page = |text: &Option<String>| text.as_deref().and_then(|t| serde_json::from_str::<Value>(t).ok()).unwrap_or_default();
    let (a, s) = (page(&files.auth), page(&files.state));
    let signing_in = s["status"] == "authorizing" && s["authorization"]["leaseExpiresAtMs"].as_u64().is_some_and(|t| t > crate::heartbeat::now_ms());
    if signing_in || s["status"] == "refreshing" {
        return Found::Renewing;
    }
    let place = format!("com.minimax.mcode.oauth.prod.{region}\0");
    let mut fit = a["records"].as_object().into_iter().flatten().filter(|(key, r)| key.starts_with(&place) && usable(r, &s));
    let who = match (fit.next(), fit.next()) {
        (Some((_, record)), None) => owner(record),
        _ => None,
    };
    match (who, files.clone()) {
        (Some(who), Files { auth: Some(auth), state: Some(state) }) if s["status"] == "authenticated" && s["region"] == region => Found::In(Login { region: region.into(), who, auth, state }),
        _ => Found::Nobody,
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct Files {
    auth: Option<String>,
    state: Option<String>,
}

impl Files {
    pub(crate) fn at(mcode: &Path, region: &str) -> Files {
        let text = |file| std::fs::read_to_string(folder(mcode, region).join(file)).ok();
        Files { auth: text(AUTH), state: text(STATE) }
    }

    pub(crate) fn signed_in_before(&self) -> bool {
        self.state.is_some()
    }

    pub(crate) fn holds_sign_in(&self) -> bool {
        let Some(text) = &self.auth else { return false };
        serde_json::from_str::<Value>(text).map_or(true, |v| v["records"].as_object().is_none_or(|r| !r.is_empty()))
    }

    fn put(&self, mcode: &Path, region: &str) -> std::io::Result<()> {
        for (file, text) in [(AUTH, &self.auth), (STATE, &self.state)] {
            let path = folder(mcode, region).join(file);
            match text {
                Some(text) => atomic::write(&path, text.as_bytes(), atomic::SECRET_SETTINGS)?,
                None if path.exists() => std::fs::remove_file(&path)?,
                None => {}
            }
        }
        Ok(())
    }
}

pub(crate) fn found_at(mcode: &Path, region: &str) -> Found {
    paired(region, &Files::at(mcode, region))
}

pub(crate) fn current(mcode: &Path) -> Found {
    region_of(mcode).map_or(Found::Nobody, |region| found_at(mcode, &region))
}

impl Login {
    fn files(&self) -> Files {
        Files { auth: Some(self.auth.clone()), state: Some(self.state.clone()) }
    }

    pub(crate) fn sound(&self) -> bool {
        REGIONS.contains(&self.region.as_str()) && matches!(paired(&self.region, &self.files()), Found::In(l) if l.same(self))
    }

    pub(crate) fn same(&self, other: &Login) -> bool {
        (&self.region, &self.who) == (&other.region, &other.who)
    }

    pub(crate) fn known_by_login_only(&self) -> bool {
        self.who.starts_with(BY_LOGIN)
    }
}

pub(crate) struct Held(PathBuf);

impl Drop for Held {
    fn drop(&mut self) {
        if let Err(e) = std::fs::remove_dir(&self.0) {
            elog!("[MiniMax account] could not release the sign-in lock: {}", e.kind());
        }
    }
}

pub(crate) fn hold(mcode: &Path, region: &str, wait: Duration) -> Option<Held> {
    let dir = folder(mcode, region);
    for part in [&mcode.join("auth"), &mcode.join("auth/prod"), &mcode.join("auth/prod").join(region), &dir] {
        crate::claude_accounts::ensure_private(part);
    }
    let lock = dir.join("auth.lock.lock");
    let until = Instant::now() + wait;
    loop {
        if std::fs::create_dir(&lock).is_ok() {
            return Some(Held(lock));
        }
        let old = std::fs::metadata(&lock).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > LOCK_STALE));
        if old && std::fs::remove_dir(&lock).is_ok() {
            continue;
        }
        if Instant::now() >= until {
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn use_region(mcode: &Path, region: &str) -> std::io::Result<()> {
    let path = region_file(mcode);
    let mut page = json_at(&path).filter(|v| v["version"] == 1 && v["regions"].is_object()).unwrap_or_else(|| json!({ "version": 1, "regions": {} }));
    page["regions"]["prod"] = json!(region);
    page["updatedAtMs"] = json!(crate::heartbeat::now_ms());
    atomic::write(&path, format!("{page:#}\n").as_bytes(), atomic::SECRET_SETTINGS)
}

pub(crate) fn put(mcode: &Path, login: &Login) -> std::io::Result<()> {
    let (region, before) = (&login.region, Files::at(mcode, &login.region));
    let moved = region_of(mcode).as_ref() != Some(region);
    let done = login.files().put(mcode, region).and_then(|()| if moved { use_region(mcode, region) } else { Ok(()) });
    if done.is_err() {
        if let Err(e) = before.put(mcode, region) {
            elog!("[MiniMax account] could not put the previous sign-in back: {}", e.kind());
        }
    }
    done
}
