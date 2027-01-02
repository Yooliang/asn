use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const AUTH: &str = "auth.json";
const STATE: &str = "auth-state.json";
const REGIONS: [&str; 2] = ["en", "cn"];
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
        (None, None) => text("loginEpoch").map(|e| format!("login:{e}")),
        (account, subject) => Some(format!("{}/{}", account.unwrap_or(""), subject.unwrap_or(""))),
    }
}

fn paired(region: &str, auth: String, state: String) -> Found {
    let (Ok(a), Ok(s)) = (serde_json::from_str::<Value>(&auth), serde_json::from_str::<Value>(&state)) else { return Found::Nobody };
    let signing_in = s["status"] == "authorizing" && s["authorization"]["leaseExpiresAtMs"].as_u64().is_some_and(|t| t > crate::heartbeat::now_ms());
    if signing_in || s["status"] == "refreshing" {
        return Found::Renewing;
    }
    let same = |r: &&Value| r["generation"].as_u64().is_some() && r["generation"] == s["generation"];
    let record = a["records"].as_object().and_then(|all| all.values().find(same));
    match record.and_then(owner) {
        Some(who) if s["status"] == "authenticated" && s["region"] == region => Found::In(Login { region: region.into(), who, auth, state }),
        _ => Found::Nobody,
    }
}

pub(crate) fn current(mcode: &Path) -> Found {
    let Some(region) = region_of(mcode) else { return Found::Nobody };
    let dir = folder(mcode, &region);
    let text = |file| std::fs::read_to_string(dir.join(file)).ok();
    paired(&region, text(AUTH).unwrap_or_else(|| "{}".into()), text(STATE).unwrap_or_default())
}

impl Login {
    pub(crate) fn sound(&self) -> bool {
        REGIONS.contains(&self.region.as_str()) && matches!(paired(&self.region, self.auth.clone(), self.state.clone()), Found::In(l) if l.who == self.who)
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

fn put_pair(mcode: &Path, login: &Login) -> std::io::Result<()> {
    let dir = folder(mcode, &login.region);
    atomic::write(&dir.join(AUTH), login.auth.as_bytes(), atomic::SECRET_SETTINGS)?;
    atomic::write(&dir.join(STATE), login.state.as_bytes(), atomic::SECRET_SETTINGS)
}

fn use_region(mcode: &Path, region: &str) -> std::io::Result<()> {
    let path = region_file(mcode);
    let mut page = json_at(&path).filter(|v| v["version"] == 1 && v["regions"].is_object()).unwrap_or_else(|| json!({ "version": 1, "regions": {} }));
    page["regions"]["prod"] = json!(region);
    page["updatedAtMs"] = json!(crate::heartbeat::now_ms());
    atomic::write(&path, format!("{page:#}\n").as_bytes(), atomic::SECRET_SETTINGS)
}

pub(crate) fn put(mcode: &Path, login: &Login, before: Option<&Login>) -> std::io::Result<()> {
    let moved = region_of(mcode).as_deref() != Some(&login.region);
    let done = put_pair(mcode, login).and_then(|()| if moved { use_region(mcode, &login.region) } else { Ok(()) });
    if let (Err(_), Some(old)) = (&done, before.filter(|b| b.region == login.region)) {
        if let Err(e) = put_pair(mcode, old) {
            elog!("[MiniMax account] could not put the previous sign-in back: {}", e.kind());
        }
    }
    done
}
