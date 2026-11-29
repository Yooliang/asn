//! 視窗自己寄信用的「名字對照檔」（#2498 PR-3b-2）。
//!
//! 名單顯示開關（[`super::name_gate::display_effective`]）打開後，一個視窗的現名（raw）可能不是 ASN 用的名字（effective）。
//! 視窗裡的 asn-cli 認出自己是誰時（`cli/caller.rs`）要用 ASN 用的名字當寄件人／收件人，才對得上橋內全用 effective 的各張表。
//! 橋每輪重掃之後把「現名 ≠ ASN 用的名字」的視窗各寫一份 `<橋工作資料夾>/names/<程序編號>.json`，asn-cli 讀它。
//!
//! 它是「名字的一個存放處」（副本，#2475 的規則）：
//! - 只由橋經 [`sync`] 這一個函式寫（寫入口）、`cli/caller.rs` 經 [`read`] 讀（讀入口），別處不寫；
//! - 一個視窗一份檔：視窗不在了或名字回到一致，下一輪就刪；開關關著時整個資料夾清掉，不留殘檔；
//! - 讀不到、壞檔、現名或對話編號對不上，一律當沒有（asn-cli 照現況用現名），不猜；
//! - 寫失敗不影響送達，由呼叫端記 log。
use super::name_gate::same_name;
use super::name_map::NameMap;
use super::roster::Window;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const DIR: &str = "names";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub pid: u32,
    /// 對話編號（sessions 檔的 sessionId）；沒有就是空字串
    pub session_id: String,
    /// 視窗現名
    pub raw: String,
    /// ASN 用的名字
    pub effective: String,
}

fn dir(work_dir: &Path) -> PathBuf {
    work_dir.join(DIR)
}

fn file(work_dir: &Path, pid: u32) -> PathBuf {
    dir(work_dir).join(format!("{pid}.json"))
}

fn body(e: &Entry) -> String {
    json!({"pid": e.pid, "sessionId": e.session_id, "raw": e.raw, "effective": e.effective}).to_string()
}

/// 這一輪的 Claude 視窗 ＋ 對照表 → 要寫的對照檔內容（現名與 ASN 用的名字相同的不寫）
pub fn entries_for(windows: &[Window], map: &NameMap) -> Vec<Entry> {
    windows
        .iter()
        .filter(|w| w.engine == "claude")
        .filter_map(|w| {
            let eff = map.effective_of_raw(&w.name);
            (!same_name(&eff, &w.name)).then(|| Entry { pid: w.pid, session_id: w.session_id.clone().unwrap_or_default(), raw: w.name.clone(), effective: eff })
        })
        .collect()
}

/// 寫入口：讓資料夾裡的對照檔剛好等於 `entries`（內容沒變的不重寫、多的刪掉）。
/// 資料夾不存在而且沒有要寫的就什麼都不做。回傳錯誤字串（全部試完才回，一份失敗不擋其他份）
pub fn sync(work_dir: &Path, entries: &[Entry]) -> Result<(), String> {
    let mut errs: Vec<String> = Vec::new();
    for e in entries {
        let path = file(work_dir, e.pid);
        let want = body(e);
        if std::fs::read_to_string(&path).is_ok_and(|have| have == want) {
            continue;
        }
        if let Err(err) = crate::settings::atomic::write(&path, want.as_bytes(), crate::settings::atomic::STATE) {
            errs.push(format!("{}：{err}", path.display()));
        }
    }
    if let Ok(rd) = std::fs::read_dir(dir(work_dir)) {
        for f in rd.flatten() {
            let name = f.file_name().to_string_lossy().to_string();
            // 只管 <程序編號>.json；寫到一半的暫存檔（.tmp）留給寫入的那一方
            let Some(pid) = name.strip_suffix(".json").and_then(|s| s.parse::<u32>().ok()) else { continue };
            if !entries.iter().any(|e| e.pid == pid) {
                if let Err(err) = std::fs::remove_file(f.path()) {
                    errs.push(format!("{}：{err}", f.path().display()));
                }
            }
        }
    }
    if errs.is_empty() {
        Ok(())
    } else {
        Err(errs.join("；"))
    }
}

/// 讀入口：這個程序編號的對照檔；沒有、讀不到、壞檔、內容的程序編號對不上都是 None
pub fn read(work_dir: &Path, pid: u32) -> Option<Entry> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file(work_dir, pid)).ok()?).ok()?;
    if v.get("pid").and_then(Value::as_u64) != Some(u64::from(pid)) {
        return None;
    }
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    Some(Entry { pid, session_id: s("sessionId").unwrap_or_default(), raw: s("raw")?, effective: s("effective")? })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(pid: u32) -> Entry {
        Entry { pid, session_id: "sid".into(), raw: "my partner".into(), effective: "T-甲".into() }
    }

    #[test]
    fn 寫了讀得回來_內容沒變不重寫() {
        let d = tempfile::tempdir().unwrap();
        sync(d.path(), &[entry(5)]).unwrap();
        assert_eq!(read(d.path(), 5), Some(entry(5)));
        let p = d.path().join(DIR).join("5.json");
        let t0 = std::fs::metadata(&p).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        sync(d.path(), &[entry(5)]).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().modified().unwrap(), t0, "沒變就不重寫");
    }

    #[test]
    fn 不在清單上的刪掉_清單空了整批清掉_沒有資料夾也不報錯() {
        let d = tempfile::tempdir().unwrap();
        sync(d.path(), &[]).unwrap();
        assert!(!d.path().join(DIR).exists(), "沒有要寫的不建資料夾");
        sync(d.path(), &[entry(5), entry(6)]).unwrap();
        sync(d.path(), &[entry(6)]).unwrap();
        assert!(read(d.path(), 5).is_none() && read(d.path(), 6).is_some());
        sync(d.path(), &[]).unwrap();
        assert!(read(d.path(), 6).is_none());
    }

    #[test]
    fn 壞檔與程序編號對不上都讀不到() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        std::fs::write(d.path().join(DIR).join("7.json"), "不是 json").unwrap();
        assert!(read(d.path(), 7).is_none());
        std::fs::write(d.path().join(DIR).join("8.json"), json!({"pid": 9, "raw": "a b", "effective": "T-甲"}).to_string()).unwrap();
        assert!(read(d.path(), 8).is_none(), "檔名與內容的 pid 不同");
        std::fs::write(d.path().join(DIR).join("10.json"), json!({"pid": 10, "raw": "a b"}).to_string()).unwrap();
        assert!(read(d.path(), 10).is_none(), "少欄位");
    }

    #[test]
    fn 寫失敗回錯誤_不丟例外() {
        let d = tempfile::tempdir().unwrap();
        // names 是個檔案，資料夾建不起來
        std::fs::write(d.path().join(DIR), "x").unwrap();
        assert!(sync(d.path(), &[entry(5)]).is_err());
    }

    #[test]
    fn 只有現名與asn用的名字不同的視窗才有檔() {
        let mut m = NameMap::default();
        m.replace(vec![("T-甲".into(), "my partner".into())]);
        let ws = [Window::claude("my partner", None, "", 1, 0, Some("s1".into())), Window::claude("T-乙", None, "", 2, 0, None)];
        let es = entries_for(&ws, &m);
        assert_eq!(es, vec![Entry { pid: 1, session_id: "s1".into(), raw: "my partner".into(), effective: "T-甲".into() }]);
    }
}
