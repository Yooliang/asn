use std::collections::HashMap;

use super::login_alert::{LoginWin, SharedLogin, RELOAD_KEEP_MS};
use super::roster::Window;
use crate::partner::id::PartnerId;

const VENDORS: [&str; 3] = ["codex", "gemini", "grok"];

fn vendor_of(w: &Window) -> Option<&'static str> {
    let runs_here = matches!(w.engine.as_str(), "codex" | "acp");
    VENDORS.into_iter().find(|v| runs_here && w.label() == *v)
}

struct Lost {
    since_fixed: bool,
    gone_at: Option<u64>,
}

#[derive(Default)]
struct Vendor {
    who: HashMap<PartnerId, Lost>,
    win: Option<LoginWin>,
}

#[derive(Default)]
pub struct SharedLogins(HashMap<&'static str, Vendor>);

impl SharedLogins {
    pub fn see(&mut self, now: u64, roster: &[Window]) -> Vec<LoginWin> {
        VENDORS.into_iter().filter_map(|v| self.0.entry(v).or_default().see(now, v, roster)).collect()
    }
}

impl Vendor {
    fn see(&mut self, now: u64, vendor: &'static str, roster: &[Window]) -> Option<LoginWin> {
        let here: Vec<(&PartnerId, &Window)> = roster.iter().filter(|w| vendor_of(w) == Some(vendor)).filter_map(|w| Some((w.id()?, w))).collect();
        let status = |w: &Window| w.status.clone().unwrap_or_default();
        let works = here.iter().any(|(id, w)| !matches!(status(w).as_str(), "login-required" | "stopped") && self.who.get(*id).is_some_and(|l| !l.since_fixed));
        let mut before = std::mem::take(&mut self.who);
        if works {
            before.values_mut().for_each(|l| l.since_fixed = true);
        }
        let mut first = None;
        for (id, w) in &here {
            let was = before.remove(*id);
            match status(w).as_str() {
                "login-required" => {
                    let since_fixed = was.is_some_and(|l| l.since_fixed);
                    if !since_fixed {
                        first = first.or(Some((*id, *w)));
                    }
                    self.who.insert((*id).clone(), Lost { since_fixed, gone_at: None });
                }
                "stopped" => self.who.extend(was.map(|l| ((*id).clone(), l))),
                _ => {}
            }
        }
        for (id, l) in before {
            let gone_at = l.gone_at.unwrap_or(now).min(now);
            if now - gone_at < RELOAD_KEEP_MS {
                self.who.insert(id, Lost { gone_at: Some(gone_at), ..l });
            }
        }
        if let Some((id, w)) = first {
            let users = here.iter().filter(|(_, w)| status(w) != "stopped").count();
            self.win = Some(LoginWin { shared: Some(SharedLogin { vendor, users }), ..LoginWin::new(&w.name, w.session_id.as_deref()).of(Some(id.clone())) });
        }
        if self.who.values().all(|l| l.since_fixed) {
            self.win = None;
        }
        self.win.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::alert_key::test_partner;

    const T: u64 = 1_800_000_000_000;

    fn w(who: &str, engine: &str, label: Option<&str>, status: &str) -> Window {
        Window { engine: engine.into(), engine_label: label.map(String::from), partner_id: Some(test_partner(who)), ..Window::claude(who, Some(status.into()), "/w", 0, T, None) }
    }
    fn codex(who: &str, status: &str) -> Window {
        w(who, "codex", None, status)
    }
    fn told(s: &mut SharedLogins, now: u64, roster: &[Window]) -> Vec<String> {
        s.see(now, roster).iter().map(|w| format!("{} {}", w.name, w.shared.unwrap().users)).collect()
    }

    #[test]
    fn _9185_只看這三家_在這台收信的() {
        let mut s = SharedLogins::default();
        let lost = "login-required";
        let all = [codex("甲", lost), w("乙", "acp", Some("gemini"), lost), w("丙", "acp", Some("grok"), lost)];
        assert_eq!(told(&mut s, T, &all), ["甲 1", "乙 1", "丙 1"]);
        let others = [w("丁", "claude", None, lost), w("戊", "pi", None, lost), w("己", "acp", Some("acp"), lost), w("庚", "agy", Some("gemini"), lost), Window { partner_id: None, ..codex("辛", lost) }];
        assert!(told(&mut SharedLogins::default(), T, &others).is_empty());
    }

    #[test]
    fn _9185_睡醒名單暫時少了他_不算好了_少滿五分鐘才放掉() {
        let mut s = SharedLogins::default();
        let lost = [codex("甲", "login-required")];
        assert_eq!(told(&mut s, T, &lost), ["甲 1"]);
        assert_eq!(told(&mut s, T + 1, &[]), ["甲 1"]);
        assert_eq!(told(&mut s, T + RELOAD_KEEP_MS, &[]), ["甲 1"]);
        assert!(told(&mut s, T + 1 + RELOAD_KEEP_MS, &[]).is_empty());
    }

    #[test]
    fn _9185_被關掉的不算好了也不算人數_一位好了其他沒再試的不再算() {
        let mut s = SharedLogins::default();
        assert_eq!(told(&mut s, T, &[codex("甲", "login-required"), codex("乙", "login-required"), codex("丙", "stopped")]), ["甲 2"]);
        assert_eq!(told(&mut s, T, &[codex("甲", "stopped"), codex("乙", "login-required")]), ["乙 1"]);
        assert_eq!(told(&mut s, T, &[codex("甲", "stopped"), codex("乙", "stopped")]), ["乙 1"], "都關掉，看不出登入好了沒");
        assert!(told(&mut s, T, &[codex("甲", "login-required"), codex("乙", "idle")]).is_empty());
        assert!(told(&mut s, T, &[codex("甲", "login-required"), codex("乙", "busy")]).is_empty());
        assert_eq!(told(&mut s, T, &[codex("甲", "login-required"), codex("乙", "login-required")]), ["乙 2"], "好了之後又失效，是新的一次");
    }

    #[test]
    fn _9185_沒失效過的人在忙_看不出登入好了() {
        let mut s = SharedLogins::default();
        assert_eq!(told(&mut s, T, &[codex("甲", "login-required"), codex("乙", "idle")]), ["甲 2"]);
        assert_eq!(told(&mut s, T, &[codex("甲", "login-required"), codex("乙", "busy")]), ["甲 2"]);
        assert!(told(&mut s, T, &[codex("甲", "limit"), codex("乙", "limit")]).is_empty(), "額度用完就是登得進去");
    }
}
