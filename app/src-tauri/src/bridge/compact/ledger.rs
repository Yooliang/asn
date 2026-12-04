//! 壓縮 N 次自動交接「試過幾次」的紀錄（#2705）：存在硬碟，ASN 重開前後的行為一致。
//!
//! 以前「這個視窗試過了」只記在記憶體：自動交接失敗後狀態機就不再試，重開 ASN 才又觸發，視窗一路壓縮到十幾次也沒人再叫它交接。
//! 現在失敗後只要又多壓縮、隔夠久、視窗閒置就再試，試的次數沒有上限（`tries` 只拿來決定寄哪一封失敗信）。
//! 現在每個對話記四樣：試了幾次（`tries`）、最後一次開始試的時間（`at`）、那時壓縮了幾次（`count`）、交接成功了沒有（`done`）。
//!
//! 檔案 `compact-handoff.json` 放在機器資料夾，寫法照 `wait-alerts.json`：鍵是 `AlertKey`（`s:<對話編號>`）、帶 `version:2`、原子寫入；
//! 沒有檔案就是空的，壞了也當沒有（回一句要記進 log 的話），頂多多試幾次，不會讓橋起不來。
//! 但「暫時讀不到」（例如防毒軟體鎖著檔）和「壞了」不一樣：那個檔其實是好的，重寫會把試過幾次全蓋掉。
//! 所以暫時讀不到時，這個行程只用記憶體裡的紀錄、不寫檔（`frozen`），重開 ASN 再讀。
//! 「開始試」的當下就記（不是做完才記），所以交接做到一半 ASN 就被關掉，重開後那一次算已經試過一次。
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
    /// 自動交接試了幾次（開始就算一次）
    pub tries: u32,
    /// 最後一次開始試的時間（毫秒）；交接成功時是成功的時間
    pub at: u64,
    /// 最後一次開始試的當下，視窗壓縮了幾次
    pub count: u32,
    /// 交接成功了（舊視窗已關）：名單上又閃出舊視窗也不再觸發
    pub done: bool,
}

#[derive(Debug, Default)]
pub struct Ledger {
    recs: BTreeMap<AlertKey, Rec>,
    /// 有改過、還沒存檔
    dirty: bool,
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

    /// 自動交接開始試：次數加一，記下時間與當下的壓縮次數。
    /// 試的次數沒有上限，所以用飽和加：算到頂也停在最大值，不溢位（溢位會從 0 重算，等於又寄一次第 1 次的信）
    pub fn start_attempt(&mut self, key: AlertKey, now: u64, count: u32) {
        let r = self.recs.entry(key).or_default();
        r.tries = r.tries.saturating_add(1);
        r.at = now;
        r.count = count;
        r.done = false;
        self.dirty = true;
    }

    /// 交接成功（自動或手動）
    pub fn mark_done(&mut self, key: AlertKey, now: u64) {
        let r = self.recs.entry(key).or_default();
        r.done = true;
        r.at = now;
        self.dirty = true;
    }

    /// 壓縮次數比上次試的時候還少＝這個視窗重新算過（接回舊對話時舊的壓縮不算）：把基準降下來，之後多壓縮一次才算「又多壓縮過」
    pub fn rebase(&mut self, key: &AlertKey, count: u32) {
        if let Some(r) = self.recs.get_mut(key) {
            if count < r.count {
                r.count = count;
                self.dirty = true;
            }
        }
    }

    /// 上次試的時間比現在還晚＝時鐘被往回調過：把存的時間拉回現在，從現在起算 30 分鐘就能再試。
    /// 不拉的話要等時鐘走過那個時間、再加 30 分鐘才會再試。只在比較時把它當成不超過現在沒有用（現在減掉它一樣是 0），所以要改存的值
    pub fn rebase_at(&mut self, key: &AlertKey, now: u64) {
        if let Some(r) = self.recs.get_mut(key) {
            if r.at > now {
                r.at = now;
                self.dirty = true;
            }
        }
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
            self.dirty = true;
        }
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty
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
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return (Ledger::default(), Some("「試過幾次」的存檔壞了，當作都還沒試過".to_string())),
            Err(e) => {
                let note = format!("暫時讀不到「試過幾次」的存檔，這次開著 ASN 的期間先只記在記憶體、不覆蓋原本的存檔，重開 ASN 再讀：{e}");
                return (Ledger { frozen: true, ..Ledger::default() }, Some(note));
            }
        };
        let Ok(v) = serde_json::from_str::<Value>(&text) else {
            return (Ledger::default(), Some("「試過幾次」的存檔壞了，當作都還沒試過".to_string()));
        };
        let version = v.get("version").and_then(Value::as_u64);
        let Some(entries) = v.get("entries").and_then(Value::as_object) else {
            return (Ledger::default(), Some("「試過幾次」的存檔格式不對，當作都還沒試過".to_string()));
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
        let note = (skipped > 0).then(|| format!("「試過幾次」的存檔有 {skipped} 筆讀不懂，已略過"));
        (Ledger { recs, dirty: false, frozen: false }, note)
    }

    /// 存檔（原子寫入）。成功才把「有改過」清掉，失敗留著，下一輪再存。開機時暫時讀不到存檔的話一律不寫（回錯誤，呼叫端記 log）
    pub fn save(&mut self, file: &Path) -> Result<(), String> {
        if self.frozen {
            return Err("開機時暫時讀不到原本的存檔，為了不蓋掉它，這次開著 ASN 的期間不寫檔".to_string());
        }
        let entries: serde_json::Map<String, Value> = self.recs.iter().map(|(k, r)| (k.as_str().to_string(), json!({ "tries": r.tries, "at": r.at, "count": r.count, "done": r.done }))).collect();
        let body = json!({ "version": alert_key::FILE_VERSION, "entries": entries });
        crate::settings::atomic::write(file, body.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())?;
        self.dirty = false;
        Ok(())
    }
}

/// 存檔裡的一筆：四個欄位都要在、型別要對，缺一個就整筆略過
fn rec_of(x: &Value) -> Option<Rec> {
    Some(Rec { tries: u32::try_from(x.get("tries")?.as_u64()?).ok()?, at: x.get("at")?.as_u64()?, count: u32::try_from(x.get("count")?.as_u64()?).ok()?, done: x.get("done")?.as_bool()? })
}
