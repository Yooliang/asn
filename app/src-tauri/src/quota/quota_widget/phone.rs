use super::kept::{BY_HAND_EVERY_MS, ROSTER_EVERY_MS};
use super::when::read_clock;
use super::{view, Ask};
use crate::auth::{AuthState, StoredLogin, TokenStore};
use crate::i18n::text;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const FILE: &str = "quota-widget-roster.json";
const SIGN_IN_WAIT: Duration = Duration::from_secs(45);

pub(crate) struct NeverSignsOut(pub Box<dyn TokenStore>);

impl TokenStore for NeverSignsOut {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        self.0.load()
    }
    fn save(&self, login: &StoredLogin) -> Result<(), String> {
        self.0.save(login)
    }
    fn clear(&self) -> Result<(), String> {
        elog!("quota widget: no new credential in the background; leaving the sign-in to ASN itself");
        Ok(())
    }
}

#[derive(Serialize, Deserialize, Default, Debug, PartialEq, Clone)]
#[serde(default)]
pub(crate) struct Snapshot {
    pub email: Option<String>,
    pub roster: Option<Value>,
    pub tried: Option<i64>,
    pub failed: bool,
}

fn file_in(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

impl Snapshot {
    pub fn read(dir: &Path, email: Option<&str>) -> Snapshot {
        let kept = match std::fs::read(file_in(dir)) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|e| {
                elog!("quota widget: saved roster is unreadable, reading again: {e}");
                Snapshot::default()
            }),
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    elog!("quota widget: cannot open the saved roster: {e}");
                }
                Snapshot::default()
            }
        };
        if kept.email.as_deref() == email { kept } else { Snapshot { email: email.map(str::to_string), ..Snapshot::default() } }
    }

    fn write(&self, dir: &Path) {
        let saved = serde_json::to_vec(self).map_err(|e| e.to_string()).and_then(|b| atomic::write(&file_in(dir), &b, atomic::STATE).map_err(|e| e.to_string()));
        if let Err(e) = saved {
            elog!("quota widget: cannot save the roster: {e}");
        }
    }

    fn due(&self, by_hand: bool, now: i64) -> bool {
        let wait = if by_hand { BY_HAND_EVERY_MS } else { ROSTER_EVERY_MS - 60_000 };
        !self.tried.is_some_and(|t| (0..wait).contains(&(now - t)))
    }
}

pub(crate) fn keep(dir: &Path, email: Option<&str>, roster: &Value, now: i64) {
    Snapshot { email: email.map(str::to_string), roster: Some(roster.clone()), tried: Some(now), failed: false }.write(dir);
}

pub(crate) fn keep_if_used(dir: &Path, email: Option<&str>, roster: &Value, now: i64) {
    if file_in(dir).exists() {
        keep(dir, email, roster, now);
    }
}

pub(crate) fn forget(dir: &Path) {
    if let Err(e) = std::fs::remove_file(file_in(dir)) {
        if e.kind() != std::io::ErrorKind::NotFound {
            elog!("quota widget: cannot clear the saved roster after signing out: {e}");
        }
    }
}

pub(crate) async fn credential(auth: &AuthState, client: &reqwest::Client, auth_base: &str, anon: &str) -> Result<String, String> {
    crate::auth_notice::token_or_fail(auth, client, auth_base, anon, SIGN_IN_WAIT).await.map_err(|why| format!("no credential ({})", why.code()))
}

pub(crate) async fn refresh<F, Fut>(dir: &Path, auth: &AuthState, by_hand: bool, now: i64, fetch: F)
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let status = auth.status();
    if !status.signed_in {
        return forget(dir);
    }
    let email = status.email.as_deref();
    let kept = Snapshot::read(dir, email);
    if !kept.due(by_hand, now) {
        return;
    }
    match fetch().await {
        Ok(roster) => keep(dir, email, &roster, now),
        Err(e) => {
            elog!("quota widget: cannot read the account list: {e}");
            Snapshot { tried: Some(now), failed: true, ..kept }.write(dir);
        }
    }
}

fn labels(lang: &str) -> Value {
    json!({
        "title": text(lang, "widget.title", &[]),
        "five": text(lang, "widget.five", &[]),
        "week": text(lang, "widget.week", &[]),
        "reset": text(lang, "widget.reset", &[]),
        "login_title": text(lang, "widget.login_title", &[]),
        "login_note": text(lang, "widget.login_note", &[]),
        "login_go": text(lang, "widget.login_go", &[]),
        "refresh": text(lang, "widget.refresh", &[]),
        "refreshing": text(lang, "widget.refreshing", &[]),
        "open": text(lang, "widget.open", &[]),
        "next": text(lang, "widget.next", &[]),
        "pick": text(lang, "widget.pick", &[]),
        "pick_login": text(lang, "widget.pick_login", &[]),
        "close": text(lang, "model.close", &[]),
    })
}

pub(crate) fn answer(dir: &Path, auth: &AuthState, ask: &Ask) -> Value {
    let status = auth.status();
    let labels = labels(ask.lang);
    if !status.signed_in {
        return json!({ "signed_in": false, "labels": labels });
    }
    let kept = Snapshot::read(dir, status.email.as_deref());
    let shown = kept.roster.as_ref().map(|r| view(r, ask)).unwrap_or_default();
    let note = match (kept.failed, kept.roster.is_some(), shown.all.is_empty()) {
        (true, ..) => text(ask.lang, "widget.failed", &[]),
        (_, false, _) => text(ask.lang, "widget.loading", &[]),
        (_, _, true) => text(ask.lang, "widget.empty", &[]),
        _ => String::new(),
    };
    let vendors = shown.briefs.len();
    json!({
        "signed_in": true,
        "labels": labels,
        "read_clock": shown.read_at.map(|t| read_clock(t, ask)).unwrap_or_default(),
        "note": note,
        "more_vendors": (1..vendors).map(|n| text(ask.lang, "widget.more_vendors", &[("count", &n.to_string())])).collect::<Vec<_>>(),
        "view": shown,
    })
}

#[cfg(test)]
#[path = "phone_tests.rs"]
mod tests;
