//! 壓縮自動交接「每一輪只叫一次」的紀錄（#2705）：存在硬碟，ASN 重開前後的行為一致。
//!
//! 輪＝已壓縮次數＋1（開窗到第 1 次壓縮是第 1 輪）。每個對話記四樣：最後一次叫夥伴交接是在第幾輪（`round`）、
//! 那一刻的時間（`at`，只給清舊紀錄用）、交接成功了沒有（`done`）、最後一次寄「額度不夠／讀不到額度／設定沒勾」提醒信是在第幾輪（`mailed`，
//! 存檔裡可以沒有這一欄：舊版存檔讀回來當 0）。同一輪叫過就不再叫、提醒信同一輪最多一封；壓縮進下一輪，才有下一次機會。
//! 輪數倒退（新開窗、喚醒舊對話，壓縮次數從 0 重來）＝這個視窗重新算過，上面四樣全部作廢（`forget_if_ahead`）。
//!
//! 檔案 `compact-handoff.json` 放在機器資料夾，寫法照 `wait-alerts.json`：鍵是 `AlertKey`（`s:<對話編號>`）、帶 `version:2`、原子寫入；
//! 沒有檔案就是空的，壞了也當沒有（回一句要記進 log 的話），頂多多叫一次，不會讓橋起不來。
//! 但「暫時讀不到」（例如防毒軟體鎖著檔）和「壞了」不一樣：那個檔其實是好的，重寫會把叫過哪一輪全蓋掉。
//! 所以暫時讀不到時，這個行程只用記憶體裡的紀錄、不寫檔（`frozen`），重開 ASN 再讀。
//! 「叫」的當下就記（不是做完才記），所以交接做到一半 ASN 就被關掉，重開後那一輪算已經叫過。
use crate::bridge::alert_key::{self, AlertKey};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

/// 紀錄檔的檔名（在機器資料夾）
pub const LEDGER_FILE: &str = "compact-handoff.json";
/// 不在名單上（視窗已關）的紀錄最多留多久（毫秒）：對話不會回來了，留著只會讓檔案越長越大
const KEEP_MS: u64 = 30 * 86_400_000;
/// 不在名單上的紀錄最多留幾筆；名單上還開著的視窗不受限（每一筆都要留）
const KEEP_MAX: usize = 200;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rec {
    /// 最後一次叫夥伴交接是在第幾輪（0＝還沒叫過）
    pub round: u32,
    /// 最後一次叫的時間（毫秒）；交接成功時是成功的時間。只用來清舊紀錄
    pub at: u64,
    /// 交接成功了（舊視窗已關）：名單上又閃出舊視窗也不再觸發
    pub done: bool,
    /// 最後一次寄提醒信（額度不夠、讀不到額度、設定沒勾）是在第幾輪（0＝沒寄過）：每一輪最多寄一封，重開 ASN 也一樣
    pub mailed: u32,
}

/// 鎖內取好、放鎖後才寫檔的存檔內容（見 `Ledger::snapshot`）
#[derive(Clone, Debug)]
pub struct Snapshot {
    /// 這份內容是紀錄改到第幾版時取的；寫完拿它回報「這一版存好了」（`Ledger::saved`）
    pub rev: u64,
    pub body: String,
}

#[derive(Debug, Default)]
pub struct Ledger {
    recs: BTreeMap<AlertKey, Rec>,
    /// 紀錄每改一次加一版；和 `saved_rev` 不同就是有改過、還沒存檔
    rev: u64,
    /// 已經寫進檔案的最新一版
    saved_rev: u64,
    /// 開機時暫時讀不到存檔（檔案其實是好的）：這個行程不寫檔，免得把好檔蓋掉；只用記憶體裡的紀錄
    frozen: bool,
}

impl Ledger {
    pub fn get(&self, key: &AlertKey) -> Option<Rec> {
        self.recs.get(key).copied()
    }

    pub fn len(&self) -> usize {
        self.recs.len()
    }

    /// 這一輪（或更後面的輪）已經叫過了
    pub fn called(&self, key: &AlertKey, round: u32) -> bool {
        self.recs.get(key).is_some_and(|r| r.round >= round)
    }

    /// 這一輪（或更後面的輪）已經寄過提醒信了
    pub fn mailed(&self, key: &AlertKey, round: u32) -> bool {
        self.recs.get(key).is_some_and(|r| r.mailed >= round)
    }

    /// 在第 `round` 輪叫夥伴交接：記下輪數與時間
    pub fn mark_called(&mut self, key: AlertKey, round: u32, now: u64) {
        let r = self.recs.entry(key).or_default();
        r.round = round;
        r.at = now;
        r.done = false;
        self.touch();
    }

    /// 叫了卻沒動手：輪數改回叫之前的，同一輪之後可以再叫
    pub fn unmark_called(&mut self, key: &AlertKey, before: u32) {
        if let Some(r) = self.recs.get_mut(key) {
            r.round = before;
            self.touch();
        }
    }

    /// 在第 `round` 輪寄了提醒信：記下輪數（同一輪不再寄）。時間也更新，免得關窗後被當成很舊的紀錄清掉
    pub fn mark_mailed(&mut self, key: AlertKey, round: u32, now: u64) {
        let r = self.recs.entry(key).or_default();
        r.mailed = round;
        r.at = now;
        self.touch();
    }

    /// 交接成功（自動或手動）。`round`＝成功當時的輪數：輪數也記下來（只往大記），
    /// 這樣這段對話日後被喚醒、輪數從頭算時才看得出倒退（手動交接沒有叫過的輪數可比）
    pub fn mark_done(&mut self, key: AlertKey, round: u32, now: u64) {
        let r = self.recs.entry(key).or_default();
        r.done = true;
        r.round = r.round.max(round);
        r.at = now;
        self.touch();
    }

    /// 現在的輪數比紀錄裡記過的（叫過、寄過提醒信）還小＝這個視窗重新算過（新開窗、接回舊對話，舊的壓縮不算，輪數從 1 重來）：
    /// 叫過、寄過信、已交接成功的紀錄全部作廢，不然要等輪數追過舊的才會再叫，交接成功過的舊對話被喚醒後更是永遠不再叫
    pub fn forget_if_ahead(&mut self, key: &AlertKey, round: u32) {
        if let Some(r) = self.recs.get_mut(key) {
            if r.round.max(r.mailed) > round {
                r.round = 0;
                r.mailed = 0;
                r.done = false;
                self.touch();
            }
        }
    }

    /// 紀錄改過一次：版本加一，存檔要重寫
    fn touch(&mut self) {
        self.rev += 1;
    }

    /// 不在名單上的舊紀錄清掉：超過 `KEEP_MS` 的，以及超過 `KEEP_MAX` 筆時最舊的。名單上還開著的視窗一筆都不動
    pub fn prune(&mut self, now: u64, live: &HashSet<AlertKey>) {
        let before = self.recs.len();
        self.recs.retain(|k, r| live.contains(k) || now.saturating_sub(r.at) <= KEEP_MS);
        let mut closed: Vec<(u64, AlertKey)> = self.recs.iter().filter(|(k, _)| !live.contains(*k)).map(|(k, r)| (r.at, k.clone())).collect();
        closed.sort();
        let extra = closed.len().saturating_sub(KEEP_MAX);
        for (_, k) in closed.into_iter().take(extra) {
            self.recs.remove(&k);
        }
        if self.recs.len() != before {
            self.touch();
        }
    }

    pub fn is_dirty(&self) -> bool {
        self.rev != self.saved_rev
    }

    /// 讀上次存的紀錄；第二項是要記進 log 的話（檔案壞了、暫時讀不到、有幾筆讀不懂）。沒有檔案是正常的，不說話。
    /// 暫時讀不到（防毒鎖檔、權限等，檔案其實是好的）當空的用，但這個行程不寫檔；壞檔、空檔、版本不符照舊當沒有、重寫一份好的
    pub fn load(file: &Path) -> (Ledger, Option<String>) {
        Self::load_with(file, &|p| std::fs::read_to_string(p))
    }

    /// `load` 的本體；怎麼讀檔由呼叫端給（測試用它造出「暫時讀不到」，不靠各平台的鎖檔）
    pub fn load_with(file: &Path, read: &dyn Fn(&Path) -> std::io::Result<String>) -> (Ledger, Option<String>) {
        let text = match read(file) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Ledger::default(), None),
            // 內容不是合法文字＝壞檔，跟下面 JSON 壞掉一樣處理
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return (Ledger::default(), Some(BROKEN.to_string())),
            Err(e) => {
                let note = format!("暫時讀不到「自動交接叫過哪一輪」的存檔，這次開著 ASN 的期間先只記在記憶體、不覆蓋原本的存檔，重開 ASN 再讀：{e}");
                return (Ledger { frozen: true, ..Ledger::default() }, Some(note));
            }
        };
        let Ok(v) = serde_json::from_str::<Value>(&text) else {
            return (Ledger::default(), Some(BROKEN.to_string()));
        };
        let version = v.get("version").and_then(Value::as_u64);
        let Some(entries) = v.get("entries").and_then(Value::as_object) else {
            return (Ledger::default(), Some("「自動交接叫過哪一輪」的存檔格式不對，當作都還沒叫過".to_string()));
        };
        let mut recs = BTreeMap::new();
        let mut skipped = 0usize;
        for (k, x) in entries {
            match (AlertKey::from_file(version, k), rec_of(x)) {
                (Some(key), Some(rec)) => {
                    recs.insert(key, rec);
                }
                _ => skipped += 1,
            }
        }
        let note = (skipped > 0).then(|| format!("「自動交接叫過哪一輪」的存檔有 {skipped} 筆讀不懂，已略過"));
        (Ledger { recs, ..Ledger::default() }, note)
    }

    /// 鎖內取好要寫的內容；寫檔本身放到鎖外做（防毒軟體鎖檔時寫檔會卡好幾百毫秒，不能在持鎖時發生），寫完呼叫 `saved`。
    /// 沒有改過回 `Ok(None)`；開機時暫時讀不到存檔（`frozen`）一律不寫，回錯誤（呼叫端記 log）
    pub fn snapshot(&self) -> Result<Option<Snapshot>, String> {
        if !self.is_dirty() {
            return Ok(None);
        }
        if self.frozen {
            return Err("開機時暫時讀不到原本的存檔，為了不蓋掉它，這次開著 ASN 的期間不寫檔".to_string());
        }
        let entries: serde_json::Map<String, Value> = self.recs.iter().map(|(k, r)| (k.as_str().to_string(), rec_json(r))).collect();
        let body = json!({ "version": alert_key::FILE_VERSION, "entries": entries });
        Ok(Some(Snapshot { rev: self.rev, body: body.to_string() }))
    }

    /// 這一版已經寫進檔案了。寫的期間紀錄又改過的話（版本比 `rev` 新），仍然算沒存完，下一次再存。
    /// 版本不會超過現在的版本：換掉整份紀錄（`set_compact_store_with`）之後才抵達的舊回報，不能把「已存」設得比現在的版本大——
    /// 「有改過」是看兩個版本相不相等，設大了之後版本追上來的那一刻會誤判成「已存」，少存一次
    pub fn saved(&mut self, rev: u64) {
        self.saved_rev = self.saved_rev.max(rev.min(self.rev));
    }

    /// 取快照＋寫檔＋回報一氣呵成（原子寫入）。只有測試用（正式程式走 `snapshot`、鎖外寫、`saved`，見 `PartnerOps::write_flush`）。
    /// 成功才把「有改過」清掉，失敗留著，下一輪再存
    #[cfg(test)]
    pub fn save(&mut self, file: &Path) -> Result<(), String> {
        let Some(snap) = self.snapshot()? else { return Ok(()) };
        write_body(file, &snap.body)?;
        self.saved(snap.rev);
        Ok(())
    }
}

/// 把存檔內容原子寫入檔案（會建上層資料夾）
pub fn write_body(file: &Path, body: &str) -> Result<(), String> {
    crate::settings::atomic::write(file, body.as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
}

const BROKEN: &str = "「自動交接叫過哪一輪」的存檔壞了，當作都還沒叫過";

/// 存檔裡的一筆。`mailed` 沒寫就是 0（舊版存檔沒有這一欄，不能因為缺它丟掉整筆）；寫 0 的時候也不寫出去，檔案的樣子和以前一樣
fn rec_json(r: &Rec) -> Value {
    let mut v = json!({ "round": r.round, "at": r.at, "done": r.done });
    if r.mailed > 0 {
        v["mailed"] = json!(r.mailed);
    }
    v
}

/// 存檔裡的一筆：`round`、`at`、`done` 三個欄位都要在、型別要對，缺一個就整筆略過；
/// `mailed` 可有可無，沒有或讀不懂都當 0（附加的欄位不能害整筆叫過的紀錄被丟掉，頂多多寄一封提醒信）
fn rec_of(x: &Value) -> Option<Rec> {
    let mailed = x.get("mailed").and_then(Value::as_u64).and_then(|m| u32::try_from(m).ok()).unwrap_or(0);
    Some(Rec { round: u32::try_from(x.get("round")?.as_u64()?).ok()?, at: x.get("at")?.as_u64()?, done: x.get("done")?.as_bool()?, mailed })
}
