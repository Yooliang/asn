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
    /// 計數用的標記 → （連續暫不上報的輪數，log 要列的視窗名）。標記是程序編號（沒有鍵的視窗只剩它能分辨「同一個視窗」）；
    /// 沒有程序編號的視窗歸成同一個「無程序編號」桶，一輪只算一次，視窗名只當 log 欄位列出（不拿名字當鍵）。
    /// 只給 log 節流用，不拿來認人、不上報
    rounds: HashMap<Mark, (u32, String)>,
    /// 這一輪名單上有可認鍵、而且有程序編號的視窗：用來分辨「缺鍵的視窗有鍵了」與「視窗關了」。
    /// 沒有程序編號的視窗分不出是哪一個，不放進來（桶消失時不寫「有鍵了」）
    pub(super) keyed_now: HashSet<Mark>,
    /// 認人之後還沒記過 log：畫面按「重試」直接同步、中間沒有重新認人時，不重複算一輪（也不把計數清掉）
    pub(super) fresh: bool,
}

/// 計數標記：程序編號；沒有程序編號的全部歸同一桶（不用視窗名當鍵）
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Mark {
    Pid(u32),
    NoPid,
}

pub(super) fn key_for(pid: u32) -> Mark {
    if pid == 0 { Mark::NoPid } else { Mark::Pid(pid) }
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
    /// 沒有程序編號的視窗全歸同一桶（一輪只算一次，視窗名列在 log 欄位裡）；這一桶消失時分不出是哪一個有鍵了，不寫「有鍵了」
    pub(in crate::bridge) fn note_withheld(&mut self) {
        let log = &mut self.identity.withheld;
        if !std::mem::take(&mut log.fresh) {
            return;
        }
        let now = std::mem::take(&mut log.now);
        let mut lines: Vec<String> = Vec::new();
        // 上一輪缺鍵、這一輪不在暫不上報的視窗：還在名單上＝有鍵了，記一行；已經不在名單上＝關了，不記
        let gone: Vec<(Mark, (u32, String))> = log.rounds.iter().filter(|(k, _)| !now.iter().any(|w| key_for(w.pid) == **k)).map(|(k, v)| (*k, v.clone())).collect();
        for (key, (rounds, name)) in gone {
            log.rounds.remove(&key);
            if log.keyed_now.contains(&key) {
                lines.push(format!("partner_sync window has a usable key now, reporting starts: window={name} after_rounds={rounds}"));
            }
        }
        let log = &mut self.identity.withheld;
        let mut counted: HashSet<Mark> = HashSet::new();
        for w in &now {
            let key = key_for(w.pid);
            if !counted.insert(key) {
                continue;
            }
            // 同一桶裡的視窗：名字與缺的鍵都列出來（只當 log 欄位）
            let same: Vec<&Withheld> = now.iter().filter(|o| key_for(o.pid) == key).collect();
            let names = same.iter().map(|o| format!("{:?}", o.name)).collect::<Vec<_>>().join(",");
            let missing = same.iter().map(|o| o.missing.as_str()).collect::<Vec<_>>().join(";");
            let entry = log.rounds.entry(key).or_insert((0, names.clone()));
            entry.0 += 1;
            entry.1 = names.clone();
            let n = entry.0;
            if round_is_logged(n) {
                lines.push(format!("partner_sync withheld unpaired window (no usable key yet): window={names} missing_keys={missing} round={n}"));
            }
        }
        for line in lines {
            self.log.line(&line);
        }
    }

    /// 後台答覆裡出現這台沒送過、目錄也不認得的代號（不是併號的接班者）：記一行（視窗名、後台的代號），**不採用**。
    /// 同一份答覆不重複記；這是診斷用的 log，不是名字對應，不為它建目錄的列、不換名單上的代號
    /// （後台答覆照舊交給 `apply_partner_answer`，收下的編號會進「後台收過」的記錄，下一輪才清）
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
            self.log.line(&format!("partner_sync answer carries a code the directory does not know (no directory row is made for it, window ids unchanged): {line}"));
        }
        self.identity.unknown_told = line;
    }
}
