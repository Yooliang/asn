use std::collections::HashMap;

use crate::bridge::alert_key::AlertKey;
use crate::bridge::login_alert::{LoginWin, RELOAD_KEEP_MS};
use crate::bridge::roster::Window;

struct PiLost {
    win: LoginWin,
    gone_at: Option<u64>,
}

#[derive(Default)]
pub struct PiLogins(HashMap<AlertKey, PiLost>);

impl PiLogins {
    pub fn see(&mut self, now: u64, roster: &[Window], failed: impl Fn(&str) -> Option<String>) -> Vec<LoginWin> {
        let mut before = std::mem::take(&mut self.0);
        for w in roster.iter().filter(|w| w.engine == "pi") {
            let Some(sid) = w.session_id.as_deref() else { continue };
            let Some(key) = AlertKey::of(w.partner_id.as_ref(), Some(sid)) else { continue };
            let held = before.remove(&key).and_then(|b| b.win.pi);
            let provider = match w.status.as_deref() {
                Some("login-required") => failed(sid).or(held).or_else(|| Some(w.model.as_deref()?.split_once('/')?.0.to_string())).unwrap_or_default(),
                Some("busy") if held.is_some() => held.unwrap_or_default(),
                _ => continue,
            };
            let win = LoginWin { pi: Some(provider), ..LoginWin::new(&w.name, Some(sid)).of(w.partner_id.clone()) };
            self.0.insert(key, PiLost { win, gone_at: None });
        }
        for (key, b) in before {
            let gone_at = b.gone_at.unwrap_or(now).min(now);
            if now - gone_at < RELOAD_KEEP_MS {
                self.0.insert(key, PiLost { gone_at: Some(gone_at), ..b });
            }
        }
        self.0.values().map(|b| b.win.clone()).collect()
    }
}
