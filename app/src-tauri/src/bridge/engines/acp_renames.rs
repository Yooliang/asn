//! 內建通道工作者改名後的「舊名 → 固定編號鍵」對照：工作資料夾的 acp-former-names.json
//! （{"version":1,"renamed":[{from,worker_id,at}]}）。
//! 後台會把寄給舊名的信轉投 7 天，但舊名在名單上還會留幾分鐘、改名前已排在後台的信也還寫著舊名；
//! 這裡記 7 天補那段空窗（`AcpEngine::canonical_name` 照記下的鍵找到那一位，換成現在的名字）。
//! 認人照固定編號鍵（#2479）：連續改名記的是同一把鍵，不用串。ASN 重開後照樣讀得到。
//! 壞檔當沒有、之後蓋掉；暫時讀不到的不寫（回錯誤讓改名整個還原）；較新版本寫的不用也不寫。寫檔一律原子寫入。
use super::acp_config::WorkerKey;
use serde_json::{json, Value};
use std::path::Path;

pub const RENAMES_FILE: &str = "acp-former-names.json";
const VERSION: u64 = 1;

/// 對照只記這麼久（毫秒）：和後台轉投舊名的期限一樣是 7 天
pub const KEEP_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq)]
pub struct Renamed {
    /// 改名前的名字（收件位址上寫的字）
    pub from: String,
    /// 是哪一位
    pub key: WorkerKey,
    pub at: u64,
}

/// 讀到的內容；None＝較新版本寫的。Err＝暫時讀不到
fn load(file: &Path, now_ms: u64) -> Result<Option<Vec<Renamed>>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        // 沒有檔、內容不是合法文字（壞檔）當沒有
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidData) => return Ok(Some(vec![])),
        Err(e) => return Err(format!("{} 暫時讀不到：{e}", file.display())),
    };
    let Ok(v) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return Ok(Some(vec![])) };
    if v.get("version").and_then(Value::as_u64).is_some_and(|n| n != VERSION) {
        return Ok(None);
    }
    let rows = v.get("renamed").and_then(Value::as_array).into_iter().flatten().filter_map(|e| {
        let from = e.get("from").and_then(Value::as_str).filter(|x| !x.is_empty())?.to_string();
        Some(Renamed { from, key: WorkerKey::of_row(e)?, at: e.get("at").and_then(Value::as_u64)? })
    });
    Ok(Some(rows.filter(|r| now_ms.saturating_sub(r.at) < KEEP_MS).collect()))
}

/// 查詢用：讀不到、讀不懂、較新版本寫的都當沒有；超過 7 天的不算
pub fn read(file: &Path, now_ms: u64) -> Vec<Renamed> {
    load(file, now_ms).ok().flatten().unwrap_or_default()
}

/// 收件位址上寫的舊名是哪一位（同一個舊名有好幾筆時取最後記的）。不在對照裡回 None
pub fn resolve<'a>(list: &'a [Renamed], address: &str) -> Option<&'a WorkerKey> {
    list.iter().filter(|r| r.from == address).max_by_key(|r| r.at).map(|r| &r.key)
}

/// 記一筆：`key` 這一位從 `from` 改成 `to`。新名字現在是活的名字，所以以它當舊名的舊紀錄一併拿掉
/// （改回原名 B→A 時，寫給 A 的不再被轉走）；過期的順手清掉。回 false＝檔案是較新版本寫的，沒有寫
pub fn record(file: &Path, key: &WorkerKey, from: &str, to: &str, now_ms: u64) -> Result<bool, String> {
    let Some(mut list) = load(file, now_ms)? else { return Ok(false) };
    list.retain(|r| r.from != from && !r.from.eq_ignore_ascii_case(to));
    list.push(Renamed { from: from.to_string(), key: key.clone(), at: now_ms });
    let arr: Vec<Value> = list.iter().map(|r| json!({ "from": r.from, "worker_id": r.key.as_str(), "at": r.at })).collect();
    let text = json!({ "version": VERSION, "renamed": arr }).to_string();
    crate::settings::atomic::write(file, text.as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("{}：{e}", file.display()))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;
    const DAY: u64 = 24 * 60 * 60 * 1000;

    fn key(k: &str) -> WorkerKey {
        WorkerKey::new(k).unwrap()
    }

    #[test]
    fn 記下的對照_連續改名指到同一把鍵_改回原名不再轉走() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(RENAMES_FILE);
        assert!(read(&f, NOW).is_empty(), "沒有檔案＝沒有對照");
        let k = key("k1");
        record(&f, &k, "甲", "乙", NOW).unwrap();
        record(&f, &k, "乙", "丙", NOW + 1).unwrap();
        let l = read(&f, NOW + 2);
        assert_eq!((resolve(&l, "甲"), resolve(&l, "乙")), (Some(&k), Some(&k)));
        assert_eq!(resolve(&l, "丙"), None, "現在的名字不用換");
        assert_eq!(resolve(&l, "別人"), None);
        // 改回原名：丙 → 甲，甲是活的名字了，不能再被轉走
        record(&f, &k, "丙", "甲", NOW + 3).unwrap();
        let l = read(&f, NOW + 4);
        assert_eq!(resolve(&l, "甲"), None);
        assert_eq!((resolve(&l, "乙"), resolve(&l, "丙")), (Some(&k), Some(&k)));
        // 同一個舊名換另一位用過再改掉：指到後來那一位
        let other = key("k2");
        record(&f, &other, "乙", "丁", NOW + 5).unwrap();
        assert_eq!(resolve(&read(&f, NOW + 6), "乙"), Some(&other));
    }

    #[test]
    fn 七天後自動忘_壞檔當沒有_之後蓋掉() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(RENAMES_FILE);
        let k = key("k1");
        record(&f, &k, "甲", "乙", NOW).unwrap();
        assert_eq!(resolve(&read(&f, NOW + 7 * DAY - 1), "甲"), Some(&k), "7 天內還記得");
        assert!(read(&f, NOW + 7 * DAY).is_empty(), "滿 7 天就忘");
        // 再記一筆時把過期的清掉
        record(&f, &k, "丙", "丁", NOW + 8 * DAY).unwrap();
        assert_eq!(read(&f, NOW + 8 * DAY).len(), 1);
        assert!(!std::fs::read_to_string(&f).unwrap().contains("甲"), "過期的不留在檔案裡");
        std::fs::write(&f, "{壞").unwrap();
        assert!(read(&f, NOW).is_empty());
        assert_eq!(record(&f, &k, "甲", "乙", NOW), Ok(true));
        assert_eq!(read(&f, NOW).len(), 1);
    }

    #[test]
    fn _2479_暫時讀不到回錯不寫_較新版本不用也不覆寫() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(RENAMES_FILE);
        std::fs::create_dir_all(&f).unwrap(); // 同名資料夾：讀不到、但不是沒有檔
        assert!(read(&f, NOW).is_empty());
        assert!(record(&f, &key("k1"), "甲", "乙", NOW).is_err());
        assert!(f.is_dir());
        std::fs::remove_dir(&f).unwrap();
        let newer = r#"{"version":2,"renamed":[{"from":"甲","worker_id":"k1","at":1800000000000}]}"#;
        std::fs::write(&f, newer).unwrap();
        assert!(read(&f, NOW).is_empty());
        assert_eq!(record(&f, &key("k1"), "丙", "丁", NOW), Ok(false));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), newer);
    }
}
