//! 剛開、還沒有任何可認鍵的視窗這一輪暫不上報給後台（#2727），以及跟它有關的診斷 log。
//! 上報的做法在 `Core::reportable_windows`：這些視窗整列不放進夥伴同步，等有鍵、代號穩定的那一輪才帶電腦發的代號上報，
//! 後台就不會替沒帶代號的列自己另發一個。這裡只管記 log：哪個視窗、缺哪把鍵、連續第幾輪；後台答覆的代號目錄不認得時也記一行（只記、不採用）。
use super::*;
use crate::bridge::roster::valid_session_id;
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
    /// 程序編號 → 連續暫不上報的輪數。只用程序編號當計數用的標記（沒有鍵的視窗只剩它能分辨「同一個視窗」），不拿來認人、不上報
    rounds: HashMap<u32, u32>,
}

/// 這筆觀察缺哪幾把鍵（對話編號格式不對也算缺）
pub(super) fn missing_keys(o: &Observation) -> String {
    let mut missing: Vec<&str> = Vec::new();
    match &o.session {
        None => missing.push("session"),
        Some(s) if !valid_session_id(&s.to_string()) => missing.push("session(invalid)"),
        Some(_) => {}
    }
    if o.process.is_none_or(|p| p.0 == 0) {
        missing.push("process");
    }
    if o.terminal.as_ref().is_none_or(|t| t.0.is_empty()) {
        missing.push("terminal");
    }
    if o.worker_id.as_ref().is_none_or(|w| w.is_empty()) {
        missing.push("worker_id");
    }
    missing.join(",")
}

impl Core {
    /// 這一輪夥伴同步前：對每個暫不上報的視窗記一行（視窗名、缺哪把鍵、連續第幾輪）
    pub(in crate::bridge::core) fn note_withheld(&mut self) {
        let log = &mut self.identity.withheld;
        let now = std::mem::take(&mut log.now);
        log.rounds.retain(|pid, _| now.iter().any(|w| w.pid == *pid));
        let mut lines: Vec<String> = Vec::new();
        for w in now {
            // 沒有程序編號的視窗分不出是不是同一個，輪數寫不出來就不猜
            let round = if w.pid == 0 {
                "n/a".to_string()
            } else {
                let n = log.rounds.entry(w.pid).or_default();
                *n += 1;
                n.to_string()
            };
            lines.push(format!("partner_sync withheld unpaired window (no usable key yet): window={:?} missing_keys={} round={round}", w.name, w.missing));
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
