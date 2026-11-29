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
//! - 寫失敗不影響送達，由呼叫端記 log；
//! - 來源與新鮮度確認：檔裡帶「寫檔的橋的程序編號與啟動時間」「視窗程序的啟動時間」，asn-cli 核對橋還在、視窗程序沒被別的程式重用；
//!   缺欄位（舊格式）、對不上或查不到都用現名；
//! - 資料夾與檔案只給本機使用者讀寫（Unix 0700／0600；Windows 沿用使用者資料夾的權限）。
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
    /// 寫這份檔的橋的程序編號；0＝沒有（舊格式的檔）
    pub bridge_pid: u32,
    /// 寫檔的橋的程序啟動時間（毫秒）；0＝沒有或查不到
    pub bridge_started: u64,
    /// 這個視窗程序的啟動時間（毫秒）；0＝沒有或查不到
    pub window_started: u64,
}

/// 寫對照檔的橋自己：程序編號與啟動時間（asn-cli 讀檔時核對橋還在、還是同一個）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bridge {
    pub pid: u32,
    /// 查不到＝0
    pub started: u64,
}

impl Bridge {
    /// 現在這個程序；啟動時間用橋自己的 `created`（和視窗的啟動時間同一個來源、同一個單位）
    pub fn this_process(created: &dyn Fn(u32) -> Option<u64>) -> Bridge {
        let pid = std::process::id();
        Bridge { pid, started: created(pid).unwrap_or(0) }
    }
}

fn dir(work_dir: &Path) -> PathBuf {
    work_dir.join(DIR)
}

fn file(work_dir: &Path, pid: u32) -> PathBuf {
    dir(work_dir).join(format!("{pid}.json"))
}

fn body(e: &Entry) -> String {
    json!({
        "pid": e.pid, "sessionId": e.session_id, "raw": e.raw, "effective": e.effective,
        "bridgePid": e.bridge_pid, "bridgeStarted": e.bridge_started, "windowStarted": e.window_started,
    })
    .to_string()
}

/// 這一輪的 Claude 視窗 ＋ 對照表 → 要寫的對照檔內容（現名與 ASN 用的名字相同的不寫）。
/// `bridge` 是寫檔的橋；`created` 查視窗程序的啟動時間（查不到記 0）
pub fn entries_for(windows: &[Window], map: &NameMap, bridge: Bridge, created: &dyn Fn(u32) -> Option<u64>) -> Vec<Entry> {
    windows
        .iter()
        .filter(|w| w.engine == "claude")
        .filter_map(|w| {
            let eff = map.effective_of_raw(&w.name);
            (!same_name(&eff, &w.name)).then(|| Entry {
                pid: w.pid,
                session_id: w.session_id.clone().unwrap_or_default(),
                raw: w.name.clone(),
                effective: eff,
                bridge_pid: bridge.pid,
                bridge_started: bridge.started,
                window_started: created(w.pid).unwrap_or(0),
            })
        })
        .collect()
}

/// 對照檔只給本機使用者讀寫：檔案走 `private`（Unix 0600）；資料夾 Unix 0700，Windows 沿用使用者資料夾的權限
const FILE_OPTS: crate::settings::atomic::Opts = crate::settings::atomic::Opts { fsync: false, private: true, create_dirs: true };

fn private_dir(d: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(d)?;
        if std::fs::metadata(d)?.permissions().mode() & 0o777 != 0o700 {
            std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(d)
    }
}

/// 寫入口：讓資料夾裡的對照檔剛好等於 `entries`（內容沒變的不重寫、多的刪掉）。
/// 資料夾不存在而且沒有要寫的就什麼都不做。回傳錯誤字串（全部試完才回，一份失敗不擋其他份）
pub fn sync(work_dir: &Path, entries: &[Entry]) -> Result<(), String> {
    let mut errs: Vec<String> = Vec::new();
    if !entries.is_empty() {
        if let Err(err) = private_dir(&dir(work_dir)) {
            return Err(format!("{}：{err}", dir(work_dir).display()));
        }
    }
    for e in entries {
        let path = file(work_dir, e.pid);
        let want = body(e);
        if std::fs::read_to_string(&path).is_ok_and(|have| have == want) {
            continue;
        }
        if let Err(err) = crate::settings::atomic::write(&path, want.as_bytes(), FILE_OPTS) {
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
    // 來源欄位：舊格式的檔沒有，一律記 0（讀的一方當作確認不了）
    let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
    Some(Entry {
        pid,
        session_id: s("sessionId").unwrap_or_default(),
        raw: s("raw")?,
        effective: s("effective")?,
        bridge_pid: u32::try_from(n("bridgePid")).unwrap_or(0),
        bridge_started: n("bridgeStarted"),
        window_started: n("windowStarted"),
    })
}

/// 這個資料夾裡所有讀得懂的對照檔（程序編號, 內容）；資料夾不存在＝空，讀不了資料夾＝Err（呼叫端當作判斷不了）
pub fn all(work_dir: &Path) -> Result<Vec<Entry>, std::io::Error> {
    let rd = match std::fs::read_dir(dir(work_dir)) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut out = Vec::new();
    for f in rd.flatten() {
        let name = f.file_name().to_string_lossy().to_string();
        if let Some(pid) = name.strip_suffix(".json").and_then(|s| s.parse::<u32>().ok()) {
            out.extend(read(work_dir, pid));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(pid: u32) -> Entry {
        Entry { pid, session_id: "sid".into(), raw: "my partner".into(), effective: "T-甲".into(), bridge_pid: 77, bridge_started: 1_700_000_000_000, window_started: 1_700_000_100_000 }
    }

    #[test]
    fn 舊格式的檔讀得回來_來源欄位都是零() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        std::fs::write(d.path().join(DIR).join("5.json"), json!({"pid": 5, "sessionId": "sid", "raw": "my partner", "effective": "T-甲"}).to_string()).unwrap();
        let e = read(d.path(), 5).unwrap();
        assert_eq!((e.bridge_pid, e.bridge_started, e.window_started), (0, 0, 0), "沒有來源欄位＝確認不了");
        // 欄位型別不對也當沒有
        std::fs::write(d.path().join(DIR).join("6.json"), json!({"pid": 6, "raw": "a b", "effective": "T-甲", "bridgePid": "x", "bridgeStarted": -1, "windowStarted": 1.5}).to_string()).unwrap();
        let e = read(d.path(), 6).unwrap();
        assert_eq!((e.bridge_pid, e.bridge_started, e.window_started), (0, 0, 0));
    }

    #[test]
    fn 寫了讀得回來_新欄位往返相等_內容裡有來源欄位() {
        let d = tempfile::tempdir().unwrap();
        sync(d.path(), &[entry(5)]).unwrap();
        let text = std::fs::read_to_string(d.path().join(DIR).join("5.json")).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!((v["bridgePid"].as_u64(), v["bridgeStarted"].as_u64(), v["windowStarted"].as_u64()), (Some(77), Some(1_700_000_000_000), Some(1_700_000_100_000)));
        assert_eq!(read(d.path(), 5), Some(entry(5)));
    }

    #[test]
    fn all_只列讀得懂的檔_沒有資料夾是空_資料夾讀不了是錯誤() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(all(d.path()).unwrap(), vec![]);
        sync(d.path(), &[entry(5), entry(6)]).unwrap();
        std::fs::write(d.path().join(DIR).join("7.json"), "壞掉").unwrap();
        std::fs::write(d.path().join(DIR).join("x.json"), "{}").unwrap();
        let mut pids: Vec<u32> = all(d.path()).unwrap().iter().map(|e| e.pid).collect();
        pids.sort_unstable();
        assert_eq!(pids, vec![5, 6]);
        // names 是個檔案：讀不了資料夾，不能當成「沒有別人」
        let d2 = tempfile::tempdir().unwrap();
        std::fs::write(d2.path().join(DIR), "x").unwrap();
        assert!(all(d2.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn 資料夾與檔案只有本人可讀寫() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        // 先有一個權限太鬆的資料夾：寫的時候收緊
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        std::fs::set_permissions(d.path().join(DIR), std::fs::Permissions::from_mode(0o755)).unwrap();
        sync(d.path(), &[entry(5)]).unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&d.path().join(DIR)), 0o700);
        assert_eq!(mode(&d.path().join(DIR).join("5.json")), 0o600);
        // 全新建的資料夾也一樣
        let d2 = tempfile::tempdir().unwrap();
        sync(d2.path(), &[entry(6)]).unwrap();
        assert_eq!(mode(&d2.path().join(DIR)), 0o700);
        assert_eq!(mode(&d2.path().join(DIR).join("6.json")), 0o600);
    }

    #[test]
    fn 橋自己的程序編號與啟動時間用橋的_created_算() {
        let b = Bridge::this_process(&|p| (p == std::process::id()).then_some(42));
        assert_eq!(b, Bridge { pid: std::process::id(), started: 42 });
        assert_eq!(Bridge::this_process(&|_| None).started, 0, "查不到記 0＝讀的一方確認不了");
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
        let es = entries_for(&ws, &m, Bridge { pid: 77, started: 5 }, &|p| (p == 1).then_some(9));
        assert_eq!(es, vec![Entry { pid: 1, session_id: "s1".into(), raw: "my partner".into(), effective: "T-甲".into(), bridge_pid: 77, bridge_started: 5, window_started: 9 }]);
        // 視窗啟動時間查不到記 0
        assert_eq!(entries_for(&ws, &m, Bridge { pid: 77, started: 5 }, &|_| None)[0].window_started, 0);
    }
}
