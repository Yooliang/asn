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

/// 對照檔大小上限（位元組）：正常的檔只有幾百位元組，超過就當讀不懂
pub const MAX_FILE_BYTES: u64 = 64 * 1024;

/// 讀對照檔的文字：只讀一般檔案，不跟符號連結、超過 [`MAX_FILE_BYTES`] 不讀；任何一項不合都回 None
pub(crate) fn read_text_limited(path: &Path) -> Option<String> {
    use std::io::Read;
    let meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    // 檢查之後檔案才變大也不多讀：最多讀上限加一個位元組，多出來就是太大
    let mut buf = Vec::new();
    std::fs::File::open(path).ok()?.take(MAX_FILE_BYTES + 1).read_to_end(&mut buf).ok()?;
    if buf.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    String::from_utf8(buf).ok()
}

/// 讀入口：這個程序編號的對照檔；沒有、讀不到、壞檔、符號連結、超過大小上限、內容的程序編號對不上都是 None
pub fn read(work_dir: &Path, pid: u32) -> Option<Entry> {
    let v: Value = serde_json::from_str(&read_text_limited(&file(work_dir, pid))?).ok()?;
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

/// 掃資料夾的結果：讀得懂的檔，加上「檔名是 <程序編號>.json 卻讀不懂」的份數
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Scan {
    pub entries: Vec<Entry>,
    /// 讀不懂的份數（壞檔、欄位型別不對、符號連結、超過大小上限、檔名與內容的程序編號不同）
    pub unreadable: usize,
}

/// 掃這個資料夾：資料夾不存在＝空，讀不了資料夾（或其中一項讀不了）＝Err（呼叫端當作判斷不了）。
/// 只看檔名是 `<程序編號>.json` 的項目；讀不懂的不丟掉，記進 `unreadable` 讓呼叫端知道
pub fn scan(work_dir: &Path) -> Result<Scan, std::io::Error> {
    let rd = match std::fs::read_dir(dir(work_dir)) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Scan::default()),
        Err(e) => return Err(e),
    };
    let mut out = Scan::default();
    for f in rd {
        let f = f?;
        let name = f.file_name().to_string_lossy().to_string();
        if let Some(pid) = name.strip_suffix(".json").and_then(|s| s.parse::<u32>().ok()) {
            match read(work_dir, pid) {
                Some(e) => out.entries.push(e),
                None => out.unreadable += 1,
            }
        }
    }
    Ok(out)
}

/// 這個資料夾裡所有讀得懂的對照檔；資料夾不存在＝空，讀不了資料夾＝Err。讀不懂的檔只是不列，要知道有幾份讀不懂用 [`scan`]
pub fn all(work_dir: &Path) -> Result<Vec<Entry>, std::io::Error> {
    scan(work_dir).map(|s| s.entries)
}

/// 工作資料夾不在使用者家目錄底下嗎（兩邊任一邊是空的＝確認不了，不提醒）。
/// 對照檔放在多人共用的位置時，別的使用者也寫得進去，所以建議放在家目錄內
pub fn work_dir_outside_home(work_dir: &Path, home: &Path) -> bool {
    !work_dir.as_os_str().is_empty() && !home.as_os_str().is_empty() && !work_dir.starts_with(home)
}

/// 橋啟動時呼叫：工作資料夾不在使用者家目錄底下就記一行 log（只記 log，不改行為）
pub fn log_if_work_dir_outside_home(work_dir: &Path) {
    let home = crate::identity::home_dir();
    if work_dir_outside_home(work_dir, &home) {
        elog!("[ASN] 工作資料夾不在使用者家目錄底下：{}，建議放在家目錄內", work_dir.display());
    }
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

    /// 建符號連結；這個環境建不起來（例如 Windows 沒有權限）回 false，呼叫端跳過那一段
    fn try_symlink(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        let r = std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        let r = std::os::windows::fs::symlink_file(target, link);
        #[cfg(not(any(unix, windows)))]
        let r: std::io::Result<()> = Err(std::io::Error::other("不支援"));
        r.is_ok()
    }

    /// 內容合法、補空白補到剛好 `total` 位元組的對照檔文字
    fn padded(pid: u32, total: usize) -> String {
        let base = json!({"pid": pid, "sessionId": "s", "raw": "a b", "effective": "T-甲"}).to_string();
        assert!(base.len() <= total);
        format!("{base}{}", " ".repeat(total - base.len()))
    }

    #[test]
    fn 對照檔超過大小上限讀不懂_剛好在上限內讀得懂() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        let max = MAX_FILE_BYTES as usize;
        std::fs::write(d.path().join(DIR).join("5.json"), padded(5, max)).unwrap();
        assert!(read(d.path(), 5).is_some(), "剛好等於上限還讀得懂");
        std::fs::write(d.path().join(DIR).join("6.json"), padded(6, max + 1)).unwrap();
        assert!(read(d.path(), 6).is_none(), "多一個位元組就讀不懂");
        std::fs::write(d.path().join(DIR).join("7.json"), padded(7, max * 4)).unwrap();
        assert!(read(d.path(), 7).is_none());
        let s = scan(d.path()).unwrap();
        assert_eq!((s.entries.len(), s.unreadable), (1, 2), "太大的算讀不懂");
    }

    #[test]
    fn 對照檔是符號連結讀不懂_不跟連結() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        // 連結指到的檔本身內容完全合法
        let real = d.path().join("real.json");
        std::fs::write(&real, padded(5, 200)).unwrap();
        if !try_symlink(&real, &d.path().join(DIR).join("5.json")) {
            eprintln!("這個環境建不了符號連結（Windows 要開發人員模式或系統管理員權限），跳過；Linux CI 會跑");
            return;
        }
        assert!(read(d.path(), 5).is_none(), "不跟符號連結");
        let s = scan(d.path()).unwrap();
        assert_eq!((s.entries.len(), s.unreadable), (0, 1));
    }

    #[test]
    fn scan_算出讀不懂的份數_不是程序編號的檔名不算_沒有資料夾是空() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(scan(d.path()).unwrap(), Scan::default(), "資料夾還沒建不算讀不懂");
        sync(d.path(), &[entry(5)]).unwrap();
        std::fs::write(d.path().join(DIR).join("7.json"), "壞掉").unwrap();
        std::fs::write(d.path().join(DIR).join("8.json"), json!({"pid": 8, "raw": 3, "effective": "T-甲"}).to_string()).unwrap();
        std::fs::write(d.path().join(DIR).join("x.json"), "壞掉").unwrap();
        let s = scan(d.path()).unwrap();
        assert_eq!((s.entries.iter().map(|e| e.pid).collect::<Vec<_>>(), s.unreadable), (vec![5], 2), "壞檔與欄位型別錯各算一份，x.json 不是對照檔");
        // all 照舊只列讀得懂的
        assert_eq!(all(d.path()).unwrap().len(), 1);
    }

    #[test]
    fn 工作資料夾不在家目錄底下才提醒() {
        let home = Path::new("/home/u");
        assert!(!work_dir_outside_home(Path::new("/home/u/.asn/machine-T"), home), "在家目錄內不提醒");
        assert!(work_dir_outside_home(Path::new("/srv/shared/asn/machine-T"), home), "共用位置要提醒");
        assert!(work_dir_outside_home(Path::new("/home/u2/.asn"), home), "只是名字開頭相同不算在家目錄內");
        assert!(!work_dir_outside_home(Path::new(""), home), "工作資料夾是空的確認不了，不提醒");
        assert!(!work_dir_outside_home(Path::new("/srv/x"), Path::new("")), "家目錄查不到確認不了，不提醒");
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
