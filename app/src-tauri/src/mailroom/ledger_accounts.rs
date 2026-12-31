use super::ledger_answer::{failed, flat, lock_failed, refuse, Answer};
use super::{file_lock, private_fs};
use serde_json::{json, Map, Value};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const VERSION: i64 = 1;
const CLOCK_SLACK_MS: i64 = 60_000;
const TEXT_MAX: usize = 200;
const ACCOUNT: [&str; 6] = ["vendor", "account", "plan", "shared", "seen_at", "seen_node"];
const WINDOW: [&str; 5] = ["name", "left_pct", "resets_at", "read_at", "read_node"];
const NODE: [&str; 8] = ["node", "current", "reported_at", "login_failed", "login_incomplete", "sub_state", "quota_fail", "quota_ok_at"];
const QUOTA: [&str; 5] = ["vendor", "vendor_label", "account", "plan", "lapsed"];
const SHOWN_WINDOW: [&str; 6] = ["slot", "label", "left_pct", "resets_at_ms", "read_at_ms", "read_on"];
const STATE: [&str; 4] = ["from_ms", "state", "window", "over"];
const PARTNER: [&str; 3] = ["id", "name", "device"];

pub(crate) struct Accounts {
    root: PathBuf,
}

pub(crate) type StillSignedIn = Box<dyn Fn() -> bool + Send + Sync>;

struct LastRead {
    login: StillSignedIn,
    roster: Value,
    read_at_ms: i64,
}

#[derive(Default)]
pub(crate) struct Desk {
    last: Mutex<Option<LastRead>>,
}

fn plain(v: &Value) -> bool {
    match v {
        Value::String(s) => s.chars().count() <= TEXT_MAX,
        Value::Array(list) => list.iter().all(|x| !x.is_array() && plain(x)),
        Value::Object(_) => false,
        _ => true,
    }
}

fn keep(v: &Value, fields: &[&str]) -> Map<String, Value> {
    fields.iter().filter_map(|k| v.get(*k).filter(|x| plain(x)).map(|x| (k.to_string(), x.clone()))).collect()
}

fn keep_list(v: &Value, fields: &[&str]) -> Value {
    v.as_array().into_iter().flatten().map(|x| Value::Object(keep(x, fields))).collect()
}

fn keep_account(v: &Value) -> Value {
    let mut one = keep(v, &ACCOUNT);
    one.insert("windows".into(), keep_list(&v["windows"], &WINDOW));
    one.insert("nodes".into(), keep_list(&v["nodes"], &NODE));
    Value::Object(one)
}

fn keep_quota(v: &Value) -> Value {
    let mut one = keep(v, &QUOTA);
    one.insert("windows".into(), keep_list(&v["windows"], &SHOWN_WINDOW));
    one.insert("states".into(), keep_list(&v["states"], &STATE));
    Value::Object(one)
}

fn keep_map(v: &Value, each: impl Fn(&Value) -> Value) -> Value {
    Value::Object(v.as_object().into_iter().flatten().filter(|(k, _)| k.chars().count() <= TEXT_MAX).map(|(k, x)| (k.clone(), each(x))).collect())
}

fn snapshot(roster: &Value, quota: &Value, partners: &Value, read_at_ms: i64) -> Value {
    let mut data = keep(roster, &["now"]);
    data.insert("accounts".into(), roster["accounts"].as_array().into_iter().flatten().map(keep_account).collect());
    json!({
        "v": VERSION, "k": "accounts", "read_at_ms": read_at_ms, "by": "app", "data": data,
        "quota": keep_map(quota, keep_quota), "partners": keep_map(partners, |list| keep_list(list, &PARTNER)),
    })
}

impl Accounts {
    pub(crate) fn at(relay_home: &Path) -> Accounts {
        Accounts { root: relay_home.join("ledger") }
    }

    fn file(&self) -> PathBuf {
        self.root.join("accounts.json")
    }

    fn lock_file(&self) -> PathBuf {
        self.root.join("accounts.lock")
    }

    fn load(&self) -> Answer<Value> {
        let raw = match std::fs::read(self.file()) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Err(refuse("no_snapshot")),
            raw => raw.map_err(|e| failed("cannot read the accounts book", e))?,
        };
        let book: Value = serde_json::from_slice(&raw).unwrap_or_default();
        if book["v"].is_i64() && book["v"] != VERSION {
            return Err(refuse("unknown_version"));
        }
        if book["k"] != "accounts" || !book["read_at_ms"].is_i64() || !book["data"]["accounts"].is_array() {
            elog!("[ledger] the accounts book is unreadable");
            return Err(refuse("broken_state"));
        }
        Ok(book)
    }

    pub(crate) fn read(&self) -> Value {
        flat(self.read_shared())
    }

    fn read_shared(&self) -> Answer<Value> {
        if !self.file().exists() {
            return Err(refuse("no_snapshot"));
        }
        let _held = file_lock::shared(&self.lock_file()).map_err(|e| lock_failed("the accounts book", e))?;
        let mut book = self.load()?;
        book["ok"] = json!(true);
        Ok(book)
    }

    pub(crate) fn accept(&self, book: &Value, login: &StillSignedIn, now: i64) -> Value {
        flat(self.write(book, login, now))
    }

    fn write(&self, book: &Value, login: &StillSignedIn, now: i64) -> Answer<Value> {
        private_fs::create_dir_all(&self.root).map_err(|e| failed("cannot create the ledger folder", e))?;
        private_fs::restrict_dir(&self.root);
        let _held = file_lock::exclusive(&self.lock_file()).map_err(|e| lock_failed("the accounts book", e))?;
        if !login() {
            return Err(refuse("signed_out"));
        }
        let had = self.load().ok().and_then(|old| old["read_at_ms"].as_i64()).filter(|at| *at <= now + CLOCK_SLACK_MS);
        if had > book["read_at_ms"].as_i64() {
            return Ok(json!({"ok": true, "kept": true}));
        }
        private_fs::write_private(&self.file(), book.to_string().as_bytes()).map_err(|e| failed("cannot save the accounts book", e))?;
        Ok(json!({"ok": true}))
    }

    pub(crate) fn clear(&self) -> Value {
        flat(self.remove())
    }

    fn remove(&self) -> Answer<Value> {
        if self.root.exists() {
            let _held = file_lock::exclusive(&self.lock_file()).map_err(|e| lock_failed("the accounts book", e))?;
            let cannot = |e| failed("cannot delete the accounts book", e);
            for entry in std::fs::read_dir(&self.root).map_err(cannot)? {
                let entry = entry.map_err(cannot)?;
                if entry.file_name().to_string_lossy().starts_with("accounts.json") {
                    std::fs::remove_file(entry.path()).map_err(cannot)?;
                }
            }
        }
        Ok(json!({"ok": true}))
    }
}

impl Desk {
    fn last(&self) -> std::sync::MutexGuard<'_, Option<LastRead>> {
        self.last.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn remember(&self, login: StillSignedIn, roster: &Value, now: i64) {
        if roster["error"].is_null() && roster["accounts"].is_array() {
            *self.last() = Some(LastRead { login, roster: roster.clone(), read_at_ms: now });
        }
    }

    pub(crate) fn save(&self, book: &Accounts, rev: &Value, quota: &Value, partners: &Value, now: i64) -> Value {
        let last = self.last();
        let Some(last) = last.as_ref() else { return refuse("no_snapshot") };
        if last.roster["now"] != *rev {
            return refuse("superseded");
        }
        book.accept(&snapshot(&last.roster, quota, partners, last.read_at_ms), &last.login, now)
    }
}
