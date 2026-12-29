use super::kept::{BY_HAND_EVERY_MS, ROSTER_EVERY_MS};
use super::when::read_clock;
use super::{view, Ask};
use crate::auth::{AuthState, StoredLogin, TokenStore};
use crate::i18n::text;
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const FILE: &str = "quota-widget-roster.json";
const LABELS: [(&str, &str); 15] = [
    ("title", "widget.title"),
    ("five", "widget.five"),
    ("week", "widget.week"),
    ("reset", "widget.reset"),
    ("login_title", "widget.login_title"),
    ("login_note", "widget.login_note"),
    ("login_go", "widget.login_go"),
    ("refresh", "widget.refresh"),
    ("refreshing", "widget.refreshing"),
    ("open", "widget.open"),
    ("next", "widget.next"),
    ("pick", "widget.pick"),
    ("pick_none", "widget.empty"),
    ("pick_login", "widget.pick_login"),
    ("close", "widget.close_pick"),
];

pub(crate) struct NeverSignsOut(pub Box<dyn TokenStore>);

impl TokenStore for NeverSignsOut {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        self.0.load()
    }
    fn save(&self, login: &StoredLogin) -> Result<(), String> {
        self.0.save(login)
    }
    fn clear(&self) -> Result<(), String> {
        elog!("額度小工具：背景換不到新的登入憑證，登入留給 ASN 自己處理");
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
                elog!("額度小工具：上次存的額度看不懂，重新讀：{e}");
                Snapshot::default()
            }),
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    elog!("額度小工具：上次存的額度打不開：{e}");
                }
                Snapshot::default()
            }
        };
        if kept.email.as_deref() == email { kept } else { Snapshot { email: email.map(str::to_string), ..Snapshot::default() } }
    }

    fn write(&self, dir: &Path) {
        let saved = serde_json::to_vec(self).map_err(|e| e.to_string()).and_then(|b| atomic::write(&file_in(dir), &b, atomic::STATE).map_err(|e| e.to_string()));
        if let Err(e) = saved {
            elog!("額度小工具：額度存不下來：{e}");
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
            elog!("額度小工具：登出後清不掉存著的額度：{e}");
        }
    }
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
            elog!("額度小工具讀不到帳號列表：{e}");
            Snapshot { tried: Some(now), failed: true, ..kept }.write(dir);
        }
    }
}

pub(crate) fn answer(dir: &Path, auth: &AuthState, ask: &Ask) -> Value {
    let status = auth.status();
    let labels: Value = LABELS.iter().map(|(name, key)| (name.to_string(), Value::from(text(ask.lang, key, &[])))).collect::<serde_json::Map<_, _>>().into();
    if !status.signed_in {
        return json!({ "signed_in": false, "labels": labels });
    }
    let kept = Snapshot::read(dir, status.email.as_deref());
    let shown = kept.roster.as_ref().map(|r| view(r, ask)).unwrap_or_default();
    let note = match (kept.failed, kept.roster.is_some(), shown.all.is_empty()) {
        (true, ..) => "widget.failed",
        (_, false, _) => "widget.loading",
        (_, _, true) => "widget.empty",
        _ => "",
    };
    let vendors = shown.briefs.len();
    json!({
        "signed_in": true,
        "labels": labels,
        "read_clock": shown.read_at.map(|t| read_clock(t, ask)).unwrap_or_default(),
        "note": if note.is_empty() { String::new() } else { text(ask.lang, note, &[]) },
        "more_vendors": (1..vendors).map(|n| text(ask.lang, "widget.more_vendors", &[("count", &n.to_string())])).collect::<Vec<_>>(),
        "view": shown,
    })
}

#[cfg(test)]
#[path = "phone_tests.rs"]
mod tests;
