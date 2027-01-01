//! 夥伴視窗停在「登入逾時」畫面時通知本人（#1792）：什麼時候該通知。只有判斷，不碰畫面、不連後台。
//! 訊號是讀畫面判出的 login 代號（launch/term.rs 的 partner_notices）。同一扇視窗每次停住只通知一次，
//! 畫面離開 login 才重新算；同一扇視窗兩次通知至少隔 30 分鐘。通知過的紀錄存檔（LOGIN_FILE），重開不重寄。
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

use super::alert_key::{self, AlertKey, Windowed};
use super::roster::Window;
use crate::partner::id::{DisplayName, PartnerId};

pub const LOGIN_FILE: &str = "login-alerts.json";
pub const LOGIN_GAP_MS: u64 = 30 * 60_000;
pub(super) const RELOAD_KEEP_MS: u64 = 5 * 60_000;
const WINDOW_MAX: usize = 60;

pub fn login_window_text(shown: &DisplayName) -> String {
    let clean: String = shown.to_string().chars().filter(|c| !c.is_control()).collect();
    clean.trim().chars().take(WINDOW_MAX).collect()
}

/// 一扇停在登入畫面的視窗：名字只拿來顯示與送後台；記錄照對話編號或夥伴代號
#[derive(Debug, Clone)]
pub struct LoginWin {
    pub name: String,
    pub session_id: Option<String>,
    pub partner: Option<PartnerId>,
    pub pi: Option<String>,
    pub shared: Option<SharedLogin>,
}

#[derive(Debug, Clone, Copy)]
pub struct SharedLogin {
    pub vendor: &'static str,
    pub users: usize,
}

impl PartialEq for LoginWin {
    fn eq(&self, other: &LoginWin) -> bool {
        (&self.name, &self.session_id) == (&other.name, &other.session_id)
    }
}

impl LoginWin {
    pub fn new(name: &str, session_id: Option<&str>) -> LoginWin {
        LoginWin { name: name.to_string(), session_id: session_id.map(String::from), partner: None, pi: None, shared: None }
    }
    pub fn of(self, partner: Option<PartnerId>) -> LoginWin {
        LoginWin { partner, ..self }
    }
    pub fn body(&self) -> Value {
        let window = login_window_text(&DisplayName::new(&self.name));
        let (tool, detail) = match (&self.pi, &self.shared) {
            (Some(provider), _) => ("pi", provider.clone()),
            (None, Some(s)) => (s.vendor, s.users.to_string()),
            (None, None) => return json!({ "window": window, "kind": "login", "detail": Value::Null, "tool": Value::Null }),
        };
        let mut body = json!({ "window": window, "kind": "login", "detail": detail, "tool": tool });
        if let Some(id) = &self.partner {
            body["partner_id"] = json!(id);
        }
        body
    }
}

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

impl Windowed for LoginWin {
    fn identity(&self) -> (Option<&PartnerId>, Option<&str>) {
        (self.partner.as_ref(), self.session_id.as_deref())
    }

    fn alert_key(&self) -> Option<AlertKey> {
        if let Some(s) = &self.shared {
            return Some(AlertKey::of_vendor(s.vendor));
        }
        let key = AlertKey::of(self.partner.as_ref(), self.session_id.as_deref())?;
        Some(self.pi.as_deref().map_or(key.clone(), |p| key.about(p)))
    }
}

#[derive(Default)]
pub struct LoginAlerts {
    /// 這一次停在登入畫面、已經通知過的視窗（鍵見 alert_key）
    told: HashSet<AlertKey>,
    /// 鍵 → 上次通知的時間
    last_sent: HashMap<AlertKey, u64>,
    keep_until: u64,
}

impl LoginAlerts {
    /// 讀上次存的紀錄。沒有檔案或壞了就是空的（頂多多寄一封）
    pub fn load(file: &Path, now: u64) -> LoginAlerts {
        let mut a = LoginAlerts { keep_until: now + RELOAD_KEEP_MS, ..Default::default() };
        let Some(v) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return a };
        let version = v.get("version").and_then(Value::as_u64);
        a.told = v.get("told").and_then(Value::as_array).into_iter().flatten().filter_map(|x| AlertKey::from_file(version, x.as_str()?)).collect();
        a.last_sent = alert_key::read_keyed_u64s(&v, "last_sent", version);
        a.last_sent.retain(|_, t| now.saturating_sub(*t) < LOGIN_GAP_MS);
        a.clock_back(now);
        a
    }

    pub fn clock_back(&mut self, now: u64) {
        self.last_sent.values_mut().for_each(|at| *at = (*at).min(now));
        self.keep_until = self.keep_until.min(now + RELOAD_KEEP_MS);
    }

    pub fn rekey(&mut self, from: &PartnerId, to: &PartnerId) {
        self.told = std::mem::take(&mut self.told).into_iter().map(|k| k.rekeyed(from, to)).collect();
        alert_key::rekey_map(&mut self.last_sent, from, to);
    }

    pub fn save(&self, file: &Path) -> Result<(), String> {
        let mut told: Vec<&AlertKey> = self.told.iter().collect();
        told.sort();
        let body = json!({ "version": alert_key::FILE_VERSION, "told": told, "last_sent": self.last_sent });
        crate::settings::atomic::write(file, body.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }

    /// `current`＝這一輪停在登入畫面的視窗。回傳該通知的
    pub fn due(&mut self, now: u64, current: &[LoginWin]) -> Vec<LoginWin> {
        let keys: Vec<Option<AlertKey>> = current.iter().map(LoginWin::alert_key).collect();
        if now >= self.keep_until {
            self.told.retain(|k| keys.iter().flatten().any(|here| here == k));
        }
        self.last_sent.retain(|_, t| now.saturating_sub(*t) < LOGIN_GAP_MS);
        let mut out: Vec<LoginWin> = Vec::new();
        for (w, k) in current.iter().zip(&keys) {
            let Some(k) = k else { continue };
            if !self.told.contains(k) && !self.last_sent.contains_key(k) && !out.iter().any(|o| o.alert_key().as_ref() == Some(k)) {
                out.push(w.clone());
            }
        }
        out
    }

    /// 後台收到了（或查不到擁有者、再試也寄不到）：這次停住不再通知
    pub fn mark_sent(&mut self, w: &LoginWin, now: u64) {
        alert_key::mark_sent(w, &mut self.last_sent, now, |key| {
            self.told.insert(key);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: u64 = 1_800_000_000_000;

    const S1: &str = "sess-0001-aaaa";

    fn win(label: &str, sid: Option<&str>) -> LoginWin {
        LoginWin::new(label, sid).of(Some(alert_key::test_partner(label)))
    }
    fn names(v: &[&str]) -> Vec<LoginWin> {
        v.iter().map(|s| win(s, None)).collect()
    }
    fn due(a: &mut LoginAlerts, now: u64, cur: &[&str]) -> Vec<String> {
        let d = a.due(now, &names(cur));
        d.iter().for_each(|w| a.mark_sent(w, now));
        d.into_iter().map(|w| w.name).collect()
    }
    fn due_w(a: &mut LoginAlerts, now: u64, cur: &[LoginWin]) -> Vec<String> {
        let d = a.due(now, cur);
        d.iter().for_each(|w| a.mark_sent(w, now));
        d.into_iter().map(|w| w.name).collect()
    }

    #[test]
    fn _2479_存檔鍵是對話編號或代號_改名後不重複_名字鍵丟掉() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(LOGIN_FILE);
        let mut a = LoginAlerts::load(&f, T);
        assert_eq!(due_w(&mut a, T, &[win("舊名", Some(S1)), win("舊名二", None)]), ["舊名", "舊名二"]);
        a.save(&f).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["version"], json!(2));
        let told = v["told"].as_array().unwrap();
        let second = format!("p:{}", alert_key::test_partner("舊名二"));
        assert!(told.contains(&json!(format!("s:{S1}"))) && told.contains(&json!(second)), "{v}");
        assert!(v["last_sent"].get(format!("s:{S1}")).is_some());
        // 重開加改名、過了間隔：同一位照舊算通知過
        let later = T + LOGIN_GAP_MS + 1000;
        let mut b = LoginAlerts::load(&f, later);
        let renamed = |label: &str, sid: Option<&str>, before: &str| LoginWin::new(label, sid).of(Some(alert_key::test_partner(before)));
        assert!(due_w(&mut b, later, &[renamed("新名", Some(S1), "舊名"), renamed("新名二", None, "舊名二")]).is_empty());
        // 以前用名字當鍵的紀錄丟掉：多通知一次
        std::fs::write(&f, json!({ "told": ["甲"], "last_sent": { "甲": T } }).to_string()).unwrap();
        let mut c = LoginAlerts::load(&f, later);
        assert_eq!(due_w(&mut c, later, &[win("甲", Some(S1))]), ["甲"]);
    }

    #[test]
    fn _8734_時間往回調或重開_下一次停住隔滿三十分鐘就通知_不等時鐘追上() {
        const H8: u64 = 8 * 3_600_000;
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(LOGIN_FILE);
        let mut a = LoginAlerts::load(&f, T + H8);
        assert_eq!(due(&mut a, T + H8, &["甲"]), ["甲"]);
        a.save(&f).unwrap();
        a.clock_back(T);
        for mut a in [a, LoginAlerts::load(&f, T)] {
            assert!(due(&mut a, T + RELOAD_KEEP_MS, &[]).is_empty());
            assert!(due(&mut a, T + LOGIN_GAP_MS - 1, &["甲"]).is_empty());
            assert_eq!(due(&mut a, T + LOGIN_GAP_MS, &["甲"]), ["甲"]);
        }
    }

    #[test]
    fn 同一次停住只通知一次_離開登入畫面後隔滿三十分鐘才重新算() {
        let mut a = LoginAlerts::default();
        assert_eq!(due(&mut a, T, &["甲"]), ["甲"]);
        assert!(due(&mut a, T + 3 * LOGIN_GAP_MS, &["甲"]).is_empty(), "同一次停住再久也不重複");
        // 離開後馬上又停住：間隔沒過不通知
        let mut b = LoginAlerts { keep_until: 0, ..Default::default() };
        assert_eq!(due(&mut b, T, &["甲"]), ["甲"]);
        assert!(due(&mut b, T + 1000, &[]).is_empty());
        assert!(due(&mut b, T + 2000, &["甲"]).is_empty(), "三十分鐘內不再推");
        // 間隔過了又是新的一次：通知
        assert!(due(&mut b, T + LOGIN_GAP_MS - 1, &["甲"]).is_empty());
        assert_eq!(due(&mut b, T + LOGIN_GAP_MS + 5000, &["甲"]), ["甲"]);
    }

    #[test]
    fn 多扇視窗各算各的_重複的名字只通知一次() {
        let mut a = LoginAlerts::default();
        assert_eq!(due(&mut a, T, &["甲", "乙", "甲"]), ["甲", "乙"]);
        assert_eq!(due(&mut a, T + 1, &["甲", "乙", "丙"]), ["丙"]);
    }

    #[test]
    fn 重開不重寄_壞檔當沒有() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(LOGIN_FILE);
        let mut a = LoginAlerts::load(&f, T);
        assert_eq!(due(&mut a, T, &["甲"]), ["甲"]);
        a.save(&f).unwrap();
        // 重開：同一次停住，即使已過間隔也不重寄
        let later = T + LOGIN_GAP_MS + 1000;
        let mut b = LoginAlerts::load(&f, later);
        assert!(due(&mut b, later, &["甲"]).is_empty());
        // 重開後第一輪讀畫面還沒結果：紀錄不能掉
        let mut c = LoginAlerts::load(&f, later);
        assert!(due(&mut c, later, &[]).is_empty());
        assert!(due(&mut c, later + 1000, &["甲"]).is_empty());
        // 重開後間隔還沒過、離開又回來：照間隔不通知
        let soon = T + 1000;
        let mut e = LoginAlerts::load(&f, soon);
        e.keep_until = 0;
        assert!(due(&mut e, soon, &[]).is_empty());
        assert!(due(&mut e, soon + 1, &["甲"]).is_empty());
        std::fs::write(&f, "壞").unwrap();
        assert_eq!(due(&mut LoginAlerts::load(&f, T), T, &["乙"]), ["乙"]);
    }

    #[test]
    fn 送給後台的視窗名_乾淨且不超過後台上限() {
        assert_eq!(login_window_text(&DisplayName::new("asn雯")), "asn雯");
        assert_eq!(login_window_text(&DisplayName::new(&"長".repeat(100))).chars().count(), WINDOW_MAX);
        assert_eq!(login_window_text(&DisplayName::new(" a
b ")), "ab");
    }
}
