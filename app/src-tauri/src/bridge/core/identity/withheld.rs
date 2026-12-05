//! 剛開、還沒有任何可認鍵的視窗這一輪暫不上報給後台（#2727），以及跟它有關的診斷 log。
//! 上報的做法在 `Core::reportable_windows`：這些視窗整列不放進夥伴同步，等有鍵、代號穩定的那一輪才帶電腦發的代號上報，
//! 後台就不會替沒帶代號的列自己另發一個。這裡只管記 log：哪個視窗、缺哪把鍵、連續第幾輪；後台答覆的代號目錄不認得時也記一行（只記、不採用）。
use super::*;
use crate::bridge::roster::valid_session_id;
use crate::partner::bind::{KEY_PROCESS, KEY_SESSION, KEY_TERMINAL, KEY_WORKER};
use serde_json::Value;

/// 這一輪暫不上報的一個視窗
pub(super) struct Withheld {
    pub(super) pid: u32,
    pub(super) name: String,
    /// 缺哪幾把鍵（給 log 看的英文鍵值）
    pub(super) missing: String,
}

/// 暫不上報的視窗與連續輪數（掛在 `Identity`；視窗有鍵之後那一輪不再出現在 `now`，它的輪數就清掉）
#[derive(Default)]
pub(super) struct WithheldLog {
    pub(super) now: Vec<Withheld>,
    /// 計數用的標記 → （連續暫不上報的輪數，視窗名）。標記是程序編號（沒有鍵的視窗只剩它能分辨「同一個視窗」）；
    /// 沒有程序編號的視窗退而用視窗名（標記是 `(0, 視窗名)`）。只給 log 節流用，不拿來認人、不上報
    rounds: HashMap<(u32, String), (u32, String)>,
    /// 這一輪名單上有可認鍵的視窗（同一種計數標記）：用來分辨「缺鍵的視窗有鍵了」與「視窗關了」
    pub(super) keyed_now: HashSet<(u32, String)>,
}

/// 計數標記：有程序編號用程序編號；沒有就退而用視窗名
pub(super) fn key_for(pid: u32, shown: &str) -> (u32, String) {
    if pid == 0 { (0, shown.to_string()) } else { (pid, String::new()) }
}

/// 連續缺鍵時每幾輪才記一行（第 1 輪一定記，之後第 21、41… 輪再記）
const LOG_EVERY: u32 = 20;

fn round_is_logged(n: u32) -> bool {
    n == 1 || (n - 1) % LOG_EVERY == 0
}

/// 這筆觀察缺哪幾把鍵（對話編號格式不對也算缺）
pub(super) fn missing_keys(o: &Observation) -> String {
    let mut missing: Vec<&str> = Vec::new();
    match &o.session {
        None => missing.push(KEY_SESSION),
        Some(s) if !valid_session_id(&s.to_string()) => missing.push("session(invalid)"),
        Some(_) => {}
    }
    if o.process.is_none_or(|p| p.0 == 0) {
        missing.push(KEY_PROCESS);
    }
    if o.terminal.as_ref().is_none_or(|t| t.0.is_empty()) {
        missing.push(KEY_TERMINAL);
    }
    if o.worker_id.as_ref().is_none_or(|w| w.is_empty()) {
        missing.push(KEY_WORKER);
    }
    missing.join(",")
}

impl Core {
    /// 這一輪夥伴同步前：暫不上報的視窗記 log（視窗名、缺哪把鍵、連續第幾輪），但同一個視窗連續缺鍵時只記第 1 輪，之後每 20 輪才記一行。
    /// 鍵出現的那一輪（上一輪缺鍵、這一輪還在名單上卻不缺了）一定記一行；又變成缺鍵的那一輪從第 1 輪重新算、一定記。
    /// 沒有程序編號的視窗用視窗名當計數標記（同名的算同一個、每輪只算一次）
    pub(in crate::bridge::core) fn note_withheld(&mut self) {
        let log = &mut self.identity.withheld;
        let now = std::mem::take(&mut log.now);
        let key_of = |w: &Withheld| key_for(w.pid, &w.name);
        let mut lines: Vec<String> = Vec::new();
        // 上一輪缺鍵、這一輪不在暫不上報的視窗：還在名單上＝有鍵了，記一行；已經不在名單上＝關了，不記
        let gone: Vec<((u32, String), (u32, String))> = log.rounds.iter().filter(|(k, _)| !now.iter().any(|w| key_of(w) == **k)).map(|(k, v)| (k.clone(), v.clone())).collect();
        for (key, (rounds, name)) in gone {
            log.rounds.remove(&key);
            if log.keyed_now.contains(&key) {
                lines.push(format!("partner_sync window has a usable key now, reporting starts: window={name:?} after_rounds={rounds}"));
            }
        }
        let log = &mut self.identity.withheld;
        let mut counted: HashSet<(u32, String)> = HashSet::new();
        for w in now {
            let key = key_of(&w);
            if !counted.insert(key.clone()) {
                continue;
            }
            let entry = log.rounds.entry(key).or_insert((0, w.name.clone()));
            entry.0 += 1;
            let n = entry.0;
            if round_is_logged(n) {
                lines.push(format!("partner_sync withheld unpaired window (no usable key yet): window={:?} missing_keys={} round={n}", w.name, w.missing));
            }
        }
        for line in lines {
            self.log.line(&line);
        }
    }

    /// 後台答覆裡出現這台沒送過、目錄也不認得的代號（不是併號的接班者）：記一行（視窗名、後台的代號），**不採用**。
    /// 同一份答覆不重複記；這是診斷用的 log，不是名字對應，也不拿來改目錄
    pub(in crate::bridge::core) fn note_unknown_answer_codes(&mut self, resp: &Value, sent: &HashSet<PartnerId>) {
        let mut found: Vec<String> = Vec::new();
        for p in resp.get("partners").and_then(Value::as_array).into_iter().flatten() {
            let Some(code) = p.get("partner_id").and_then(Value::as_str).and_then(|s| s.parse::<PartnerId>().ok()) else { continue };
            if p.get("replaced").is_some() || sent.contains(&code) || self.identity.directory.get(&code).is_some() {
                continue;
            }
            let name = p.get("name").and_then(Value::as_str).unwrap_or("?");
            found.push(format!("window={name:?} backend_code={code}"));
        }
        let line = found.join("; ");
        if line == self.identity.unknown_told {
            return;
        }
        if !found.is_empty() {
            self.log.line(&format!("partner_sync answer carries a code the directory does not know (not adopted): {line}"));
        }
        self.identity.unknown_told = line;
    }
}
