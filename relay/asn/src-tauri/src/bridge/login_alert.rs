//! 夥伴視窗停在「登入逾時」畫面時通知本人（#1792）：什麼時候該通知。只有判斷，不碰畫面、不連後台。
//! 訊號是讀畫面判出的 login 代號（launch/term.rs 的 partner_notices）。同一扇視窗每次停住只通知一次，
//! 畫面離開 login 才重新算；同一扇視窗兩次通知至少隔 30 分鐘。通知過的紀錄存檔（LOGIN_FILE），重開不重寄。
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

use super::alert_key;

/// 通知紀錄的檔名（在機器資料夾）。只有對話編號（或視窗名）和時間；鍵的規則見 alert_key
pub const LOGIN_FILE: &str = "login-alerts.json";
/// 同一扇視窗兩次通知至少隔這麼久
pub const LOGIN_GAP_MS: u64 = 30 * 60_000;
/// 重開後讀畫面還沒讀完前，視窗不在名單上不代表恢復了：這段時間內不清掉「已通知」
const RELOAD_KEEP_MS: u64 = 5 * 60_000;
/// 後台收的視窗名上限（字元數）
const WINDOW_MAX: usize = 60;

/// 送給後台的視窗名：去掉控制字元、頭尾空白，最長 60 字（後台超過會拒收）。內文由後台寫：「<設備名>：「<視窗名>」Claude 登入過期，要重新登入。」
pub fn login_window_text(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).collect();
    clean.trim().chars().take(WINDOW_MAX).collect()
}

/// 一扇停在登入畫面的視窗：名字（顯示與送後台用）加對話編號（記錄的鍵，沒有才退回名字）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginWin {
    pub name: String,
    pub session_id: Option<String>,
}

impl LoginWin {
    pub fn new(name: &str, session_id: Option<&str>) -> LoginWin {
        LoginWin { name: name.to_string(), session_id: session_id.map(String::from) }
    }
    fn alert_key(&self) -> String {
        alert_key::of(&self.name, self.session_id.as_deref())
    }
}

#[derive(Default)]
pub struct LoginAlerts {
    /// 這一次停在登入畫面、已經通知過的視窗（鍵：對話編號，沒有才用名字，見 alert_key）
    told: HashSet<String>,
    /// 鍵 → 上次通知的時間
    last_sent: HashMap<String, u64>,
    keep_until: u64,
}

impl LoginAlerts {
    /// 讀上次存的紀錄。沒有檔案或壞了就是空的（頂多多寄一封）。舊檔（沒有版本欄，鍵是視窗名）照用，之後對回對話編號
    pub fn load(file: &Path, now: u64) -> LoginAlerts {
        let mut a = LoginAlerts { keep_until: now + RELOAD_KEEP_MS, ..Default::default() };
        let Some(v) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return a };
        let version = v.get("version").and_then(Value::as_u64);
        a.told = v.get("told").and_then(Value::as_array).into_iter().flatten().filter_map(|x| x.as_str().map(|k| alert_key::from_file(version, k))).collect();
        a.last_sent = v.get("last_sent").and_then(Value::as_object).into_iter().flatten().filter_map(|(n, x)| Some((alert_key::from_file(version, n), x.as_u64()?))).collect();
        a.last_sent.retain(|_, t| now.saturating_sub(*t) < LOGIN_GAP_MS);
        a
    }

    pub fn save(&self, file: &Path) -> Result<(), String> {
        let mut told: Vec<&String> = self.told.iter().collect();
        told.sort();
        let body = json!({ "version": alert_key::FILE_VERSION, "told": told, "last_sent": self.last_sent });
        crate::settings::atomic::write(file, body.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }

    /// `current`＝這一輪停在登入畫面的視窗。回傳該通知的
    pub fn due(&mut self, now: u64, current: &[LoginWin]) -> Vec<LoginWin> {
        // 舊檔以名字為鍵的紀錄，能對回對話編號的先對回（要在清理之前）
        for w in current {
            alert_key::upgrade_set(&mut self.told, &w.name, w.session_id.as_deref());
            alert_key::upgrade(&mut self.last_sent, &w.name, w.session_id.as_deref());
        }
        let keys: Vec<String> = current.iter().map(LoginWin::alert_key).collect();
        if now >= self.keep_until {
            self.told.retain(|k| keys.contains(k));
        }
        self.last_sent.retain(|_, t| now.saturating_sub(*t) < LOGIN_GAP_MS);
        let mut out: Vec<LoginWin> = Vec::new();
        for (w, k) in current.iter().zip(&keys) {
            if !self.told.contains(k) && !self.last_sent.contains_key(k) && !out.iter().any(|o| o.alert_key() == *k) {
                out.push(w.clone());
            }
        }
        out
    }

    /// 後台收到了（或查不到擁有者、再試也寄不到）：這次停住不再通知
    pub fn mark_sent(&mut self, w: &LoginWin, now: u64) {
        self.told.insert(w.alert_key());
        self.last_sent.insert(w.alert_key(), now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: u64 = 1_800_000_000_000;

    const S1: &str = "sess-0001-aaaa";

    fn names(v: &[&str]) -> Vec<LoginWin> {
        v.iter().map(|s| LoginWin::new(s, None)).collect()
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
    fn _2479_新格式讀寫_舊格式讀入_改名後不重複_沒有編號退回名字() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(LOGIN_FILE);
        // 新格式讀寫
        let mut a = LoginAlerts::load(&f, T);
        assert_eq!(due_w(&mut a, T, &[LoginWin::new("舊名", Some(S1)), LoginWin::new("舊名二", None)]), ["舊名", "舊名二"]);
        a.save(&f).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["version"], json!(2));
        assert!(v["told"].as_array().unwrap().contains(&json!(format!("s:{S1}"))) && v["told"].as_array().unwrap().contains(&json!("n:舊名二")), "{v}");
        assert!(v["last_sent"].get(format!("s:{S1}")).is_some());
        // 重開加改名、過了間隔：有編號的延續；沒有編號的多通知一次（可接受）
        let later = T + LOGIN_GAP_MS + 1000;
        let mut b = LoginAlerts::load(&f, later);
        assert_eq!(due_w(&mut b, later, &[LoginWin::new("新名", Some(S1)), LoginWin::new("新名二", None)]), ["新名二"]);
        // 舊格式（沒有版本、鍵是名字）：對得回編號的對回，寫回用新格式
        std::fs::write(&f, json!({ "told": ["甲", "乙"], "last_sent": { "甲": T } }).to_string()).unwrap();
        let mut c = LoginAlerts::load(&f, later);
        assert!(due_w(&mut c, later, &[LoginWin::new("甲", Some(S1)), LoginWin::new("乙", None)]).is_empty(), "舊檔的紀錄照用");
        c.save(&f).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["version"], json!(2));
        let told = v["told"].as_array().unwrap();
        assert!(told.contains(&json!(format!("s:{S1}"))) && told.contains(&json!("n:乙")) && !told.contains(&json!("n:甲")), "{v}");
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
        assert_eq!(login_window_text("asn雯"), "asn雯");
        assert_eq!(login_window_text(&"長".repeat(100)).chars().count(), WINDOW_MAX);
        assert_eq!(login_window_text(" a
b "), "ab");
    }
}
