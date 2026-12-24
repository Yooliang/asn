//! 目錄快照檔：橋每輪把「哪個程序是哪一位夥伴」寫給視窗裡的 asn-cli 唯讀（#2479）。
//!
//! 視窗裡的 asn-cli 認出自己所在的程序（`cli/caller.rs`）之後，要知道自己是哪一位夥伴：節流、查詢都照代號，
//! 不拿名字認人。橋每輪認完人之後，把名單上「有代號、有程序編號」的視窗各寫一份
//! `<橋工作資料夾>/directory/<程序編號>.json`，asn-cli 讀它。檔裡只有代號與來源佐證，沒有任何名字。
//!
//! 它是夥伴目錄的一份副本（#2475 的規則）：
//! - 只由橋經 [`sync`] 這一個函式寫（寫入口）、`cli/caller.rs` 經 [`read`] 讀（讀入口），別處不寫；
//! - 一個程序一份檔：視窗不在了，下一輪就刪；
//! - 讀不到、壞檔、程序編號或代號格式不對，一律當沒有（asn-cli 認不到代號，照沒有代號的路走），不猜；
//! - 寫失敗不影響送達，由呼叫端記 log；
//! - 來源與新鮮度確認：檔裡帶「寫檔的橋的程序編號與啟動時間」「視窗程序的啟動時間」，asn-cli 核對橋還在、視窗程序沒被別的程式重用；
//!   缺欄位、對不上或查不到都當沒有；
//! - 資料夾與檔案只給本機使用者讀寫（Unix 0700／0600；Windows 沿用使用者資料夾的權限）。
use super::roster::Window;
use crate::partner::id::PartnerId;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const DIR: &str = "directory";

/// 一個程序對到的夥伴
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub pid: u32,
    pub partner_id: PartnerId,
    pub bridge_pid: u32,
    pub bridge_started: u64,
    pub window_started: u64,
    pub acp_sender: Option<String>,
    pub ticks: Option<Ticks>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ticks {
    pub bridge: u64,
    pub worker: u64,
}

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
    let mut m = serde_json::Map::new();
    m.insert("bridgePid".into(), json!(e.bridge_pid));
    m.insert("bridgeStarted".into(), json!(e.bridge_started));
    m.insert("partnerId".into(), json!(e.partner_id.to_string()));
    m.insert("pid".into(), json!(e.pid));
    m.insert("windowStarted".into(), json!(e.window_started));
    if let Some(s) = &e.acp_sender {
        m.insert("acpSender".into(), json!(s));
    }
    if let Some(t) = e.ticks {
        m.insert("ticks".into(), json!([t.bridge, t.worker]));
    }
    Value::Object(m).to_string()
}

/// 這一輪名單 → 要寫的快照檔內容：只收有代號、有程序編號的視窗。
/// 同一個程序編號對到不只一個代號時（不該發生）兩邊都不寫：認不出是哪一位，寧可讓 asn-cli 當沒有代號。
/// `bridge` 是寫檔的橋；`created` 查視窗程序的啟動時間（查不到記 0）
pub fn entries_for(windows: &[Window], bridge: Bridge, created: &dyn Fn(u32) -> Option<u64>) -> Vec<Entry> {
    let held = |w: &Window| w.pid != 0 && w.id().is_some();
    windows
        .iter()
        .filter(|w| held(w))
        .filter(|w| !windows.iter().any(|o| held(o) && o.pid == w.pid && o.id() != w.id()))
        .filter_map(|w| {
            let acp_sender = (w.engine == "acp" && crate::bridge::name_gate::is_compliant(&w.name)).then(|| w.name.clone());
            Some(Entry { pid: w.pid, partner_id: w.id()?.clone(), bridge_pid: bridge.pid, bridge_started: bridge.started, window_started: created(w.pid).unwrap_or(0), acp_sender, ticks: None })
        })
        .fold(Vec::new(), |mut out: Vec<Entry>, e| {
            if !out.iter().any(|o| o.pid == e.pid) {
                out.push(e);
            }
            out
        })
}

/// 快照檔只給本機使用者讀寫：檔案走 `private`（Unix 0600）；資料夾 Unix 0700，Windows 沿用使用者資料夾的權限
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

/// 寫入口：讓資料夾裡的快照檔剛好等於 `entries`（內容沒變的不重寫、多的刪掉）。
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
            let file_name = f.file_name().to_string_lossy().to_string();
            // 只管 <程序編號>.json；寫到一半的暫存檔（.tmp）留給寫入的那一方
            let Some(pid) = file_name.strip_suffix(".json").and_then(|s| s.parse::<u32>().ok()) else { continue };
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

/// 快照檔大小上限（位元組）：正常的檔只有幾百位元組，超過就當讀不懂
pub const MAX_FILE_BYTES: u64 = 64 * 1024;

/// 讀快照檔的文字：只讀一般檔案，不跟符號連結、超過 [`MAX_FILE_BYTES`] 不讀；任何一項不合都回 None
fn read_text_limited(path: &Path) -> Option<String> {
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

/// 讀入口：這個程序編號的快照檔；沒有、讀不到、壞檔、符號連結、超過大小上限、內容的程序編號對不上、代號格式不對都是 None
pub fn read(work_dir: &Path, pid: u32) -> Option<Entry> {
    let v: Value = serde_json::from_str(&read_text_limited(&file(work_dir, pid))?).ok()?;
    if v.get("pid").and_then(Value::as_u64) != Some(u64::from(pid)) {
        return None;
    }
    let partner_id = v.get("partnerId").and_then(Value::as_str)?.parse::<PartnerId>().ok()?;
    let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
    let acp_sender = v.get("acpSender").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && crate::bridge::name_gate::is_compliant(s)).map(str::to_string);
    Some(Entry { pid, partner_id, bridge_pid: u32::try_from(n("bridgePid")).unwrap_or(0), bridge_started: n("bridgeStarted"), window_started: n("windowStarted"), acp_sender, ticks: ticks_in(&v) })
}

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

pub fn add_ticks(entries: &mut [Entry], tick: &dyn Fn(u32) -> Option<u64>) {
    for e in entries {
        e.ticks = tick(e.bridge_pid).zip(tick(e.pid)).map(|(bridge, worker)| Ticks { bridge, worker });
    }
}

fn ticks_in(v: &Value) -> Option<Ticks> {
    let at = |i: usize| v.get("ticks")?.get(i)?.as_u64();
    at(0).zip(at(1)).map(|(bridge, worker)| Ticks { bridge, worker })
}

pub fn same_ticks(e: &Entry, tick: &dyn Fn(u32) -> Option<u64>) -> bool {
    e.ticks.is_some_and(|t| tick(e.bridge_pid) == Some(t.bridge) && tick(e.pid) == Some(t.worker))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> PartnerId {
        format!("p_{n:02x}{}", "0".repeat(18)).parse().unwrap()
    }

    fn entry(pid: u32) -> Entry {
        Entry { pid, partner_id: id(pid as u8), bridge_pid: 77, bridge_started: 1_700_000_000_000, window_started: 1_700_000_100_000, acp_sender: None, ticks: None }
    }

    fn window(pid: u32, partner: Option<PartnerId>) -> Window {
        let mut w = Window::claude("同名", None, "", pid, 1, None);
        w.partner_id = partner;
        w
    }

    #[test]
    fn 缺來源欄位的檔讀得回來_來源欄位都是零() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        std::fs::write(d.path().join(DIR).join("5.json"), json!({"pid": 5, "partnerId": id(5).to_string()}).to_string()).unwrap();
        let e = read(d.path(), 5).unwrap();
        assert_eq!((e.bridge_pid, e.bridge_started, e.window_started), (0, 0, 0), "沒有來源欄位＝確認不了");
        // 欄位型別不對也當沒有
        std::fs::write(d.path().join(DIR).join("6.json"), json!({"pid": 6, "partnerId": id(6).to_string(), "bridgePid": "x", "bridgeStarted": -1, "windowStarted": 1.5}).to_string()).unwrap();
        let e = read(d.path(), 6).unwrap();
        assert_eq!((e.bridge_pid, e.bridge_started, e.window_started), (0, 0, 0));
    }

    #[test]
    fn 寫了讀得回來_內容沒變不重寫_檔裡沒有名字欄位() {
        let d = tempfile::tempdir().unwrap();
        sync(d.path(), &[entry(5)]).unwrap();
        assert_eq!(read(d.path(), 5), Some(entry(5)));
        let p = d.path().join(DIR).join("5.json");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["bridgePid", "bridgeStarted", "partnerId", "pid", "windowStarted"], "快照檔只有代號與來源佐證");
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
    fn 壞檔_程序編號對不上_代號格式不對都讀不到() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        std::fs::write(d.path().join(DIR).join("7.json"), "不是 json").unwrap();
        assert!(read(d.path(), 7).is_none());
        std::fs::write(d.path().join(DIR).join("8.json"), json!({"pid": 9, "partnerId": id(8).to_string()}).to_string()).unwrap();
        assert!(read(d.path(), 8).is_none(), "檔名與內容的 pid 不同");
        std::fs::write(d.path().join(DIR).join("10.json"), json!({"pid": 10}).to_string()).unwrap();
        assert!(read(d.path(), 10).is_none(), "少代號");
        std::fs::write(d.path().join(DIR).join("11.json"), json!({"pid": 11, "partnerId": "T-甲"}).to_string()).unwrap();
        assert!(read(d.path(), 11).is_none(), "名字不是代號：不認，也不退回拿名字猜");
    }

    #[test]
    fn 名單轉快照_只收有代號有程序編號的視窗_同一個程序對到兩個代號就都不寫() {
        let bridge = Bridge { pid: 77, started: 5 };
        let created = |p: u32| (p != 3).then_some(1000 + u64::from(p));
        let list = vec![window(1, Some(id(1))), window(2, None), window(0, Some(id(9))), window(3, Some(id(3)))];
        let got = entries_for(&list, bridge, &created);
        assert_eq!(got.iter().map(|e| e.pid).collect::<Vec<_>>(), vec![1, 3], "沒代號、沒程序編號的不寫");
        assert_eq!((got[0].window_started, got[1].window_started), (1001, 0), "查不到啟動時間記 0");
        assert!(got.iter().all(|e| (e.bridge_pid, e.bridge_started) == (77, 5)));
        // 同名的兩個視窗各寫各的代號
        let same = vec![window(10, Some(id(10))), window(11, Some(id(11)))];
        let got = entries_for(&same, bridge, &created);
        assert_eq!(got.iter().map(|e| (e.pid, e.partner_id.clone())).collect::<Vec<_>>(), vec![(10, id(10)), (11, id(11))]);
        // 一個程序編號兩個代號：認不出是誰，都不寫
        let clash = vec![window(20, Some(id(20))), window(20, Some(id(21))), window(21, Some(id(22)))];
        assert_eq!(entries_for(&clash, bridge, &created).iter().map(|e| e.pid).collect::<Vec<_>>(), vec![21]);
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

    /// 內容合法、補空白補到剛好 `total` 位元組的快照檔文字
    fn padded(pid: u32, total: usize) -> String {
        let base = json!({"pid": pid, "partnerId": id(pid as u8).to_string()}).to_string();
        assert!(base.len() <= total);
        format!("{base}{}", " ".repeat(total - base.len()))
    }

    #[test]
    fn 快照檔超過大小上限讀不懂_剛好在上限內讀得懂() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(DIR)).unwrap();
        let max = MAX_FILE_BYTES as usize;
        std::fs::write(d.path().join(DIR).join("5.json"), padded(5, max)).unwrap();
        assert!(read(d.path(), 5).is_some(), "剛好等於上限還讀得懂");
        std::fs::write(d.path().join(DIR).join("6.json"), padded(6, max + 1)).unwrap();
        assert!(read(d.path(), 6).is_none(), "多一個位元組就讀不懂");
        std::fs::write(d.path().join(DIR).join("7.json"), padded(7, max * 4)).unwrap();
        assert!(read(d.path(), 7).is_none());
    }

    #[test]
    fn 快照檔是符號連結讀不懂_不跟連結() {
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
        // directory 是個檔案，資料夾建不起來
        std::fs::write(d.path().join(DIR), "x").unwrap();
        assert!(sync(d.path(), &[entry(5)]).is_err());
    }

    #[test]
    fn _3372_acp視窗快照帶_acp_sender_非acp不帶_非法值忽略() {
        let d = tempfile::tempdir().unwrap();
        let mut acp = window(11, Some(id(11)));
        acp.engine = "acp".into();
        acp.name = "Gemini".into();
        let claude = window(12, Some(id(12)));
        let bridge = Bridge { pid: 77, started: 1_700_000_000_000 };
        let entries = entries_for(&[acp, claude], bridge, &|p| Some(1_700_000_000_000 + u64::from(p)));
        sync(d.path(), &entries).unwrap();
        let r11 = read(d.path(), 11).unwrap();
        assert_eq!(r11.acp_sender.as_deref(), Some("Gemini"));
        let r12 = read(d.path(), 12).unwrap();
        assert_eq!(r12.acp_sender, None);
        let raw12: Value = serde_json::from_str(&std::fs::read_to_string(d.path().join(DIR).join("12.json")).unwrap()).unwrap();
        assert!(raw12.get("acpSender").is_none());
        std::fs::write(d.path().join(DIR).join("13.json"), json!({"pid": 13, "partnerId": id(13).to_string(), "bridgePid": 77, "bridgeStarted": 1, "windowStarted": 2, "acpSender": "bad/name"}).to_string()).unwrap();
        assert_eq!(read(d.path(), 13).unwrap().acp_sender, None);
    }
}
