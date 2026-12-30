//! 主視窗的記錄寫進檔案（#339 收尾）：畫面上 `[ASN]` 開頭的 console 記錄（收信失敗、ack 失敗、連線原因…）以前只進 devtools，
//! 事後查不到。前端（ui/lib/core/ui-log.mjs）每隔幾秒整批送來，這裡附加到機器資料夾的 ui.log（跟 bridge.log 放一起）。
//! 每行限長、拿掉控制字元；檔案超過 1 MB 就輪替：現有的 ui.log 改名成 ui.log.1（舊的 .1 直接覆蓋，只留一份），再開新的 ui.log。
//! 改名失敗才退回舊做法（只留 ui.log 的後半），不讓寫入失敗也不清空記錄。寫不進去不影響畫面，但也不無聲消失：
//! 漏掉的行數記在記憶體，下一次寫成功時先補一行「過去 N 行記錄寫入失敗」（#3201）。
//! 後端的 `elog!`（stderr 輸出）也寫進同一個檔（#2104）：啟動時用 `set_elog_dir` 設好機器資料夾，之前的呼叫只寫 stderr；
//! 每行前綴 `[elog]`，跟前端的 `[ASN]` 分得出來。elog 與前端整批寫入都走 `append`，共用同一把鎖。
use std::path::{Path, PathBuf};

pub const UI_LOG_FILE: &str = "ui.log";
/// 輪替後的舊記錄（只留一份）
pub const UI_LOG_OLD_FILE: &str = "ui.log.1";
const MAX_BYTES: u64 = 1024 * 1024;
/// 一行最多幾個字（前端也會截，這裡再擋一次）
pub const LINE_MAX: usize = 500;
/// 一次最多收幾行（多的丟掉，不讓畫面一次塞爆檔案）
pub const LINES_MAX: usize = 200;

pub fn path(dir: &Path) -> PathBuf {
    dir.join(UI_LOG_FILE)
}

/// 設定頁「檢視記錄」要開的檔：只會是機器資料夾裡的 ui.log（路徑由這裡決定，不接受前端傳入）。
/// 還沒寫過記錄（檔案不存在）或同名的不是檔案，回錯誤，讓畫面退回開記錄資料夾
pub fn existing(dir: &Path) -> Result<PathBuf, String> {
    let p = path(dir);
    if p.is_file() {
        Ok(p)
    } else {
        Err("記錄檔還沒有產生".into())
    }
}

/// 一行記錄：拿掉控制字元（含換行），去頭尾空白，限長；整行空白回 None
pub fn clean_line(s: &str) -> Option<String> {
    let t: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).take(LINE_MAX).collect();
    let t = t.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// 改名失敗時的後備：只留檔案後半（從中間往後第一個換行之後）
fn trim_to_second_half(p: &Path) {
    if let Ok(t) = std::fs::read_to_string(p) {
        // 用位元組找換行（換行一定在字元邊界上）。
        // 以前用 t.get(t.len() / 2..)，中文一個字 3 個位元組，切在字中間會回 None，整個記錄就被清空
        let mid = t.len() / 2;
        let keep = t.as_bytes()[mid..].iter().position(|&b| b == b'\n').map(|i| &t[mid + i + 1..]).unwrap_or("");
        // 刻意不走 settings::atomic（#2162 2c）：這裡是「ui.log 改名失敗」才進來的後備，改名失敗多半是檔案被別的程式開著
        // （Windows 的共用違規）。統一寫入要 rename 蓋掉 ui.log，被占住時一樣會失敗；原地寫入只需要寫入權限，反而是此時唯一可能成功的做法。
        // 代價是中途斷電可能留半截記錄，但這只是除錯日誌、而且整段在 APPEND_LOCK 內，不會和別的寫入交錯。
        let _ = std::fs::write(p, keep);
    }
}

/// 附加一批記錄。回實際寫進去的行數
pub fn append(dir: &Path, lines: &[String]) -> Result<usize, String> {
    use std::io::Write;
    // 指令改成非同步後可能同時寫（todo-next-191）：截半與追加要一次做完，不然截半時會吃掉另一支剛寫的行
    static APPEND_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _g = APPEND_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // 還沒有節點金鑰時工作資料夾是空路徑：寫下去會在目前目錄留 ui.log（#859）
    if dir.as_os_str().is_empty() {
        return Ok(0);
    }
    // 寫檔出口一律遮 email（前端整批寫入與 elog 都經這裡；帳號 email 不留檔），先遮再限長，才不會把 email 切在半截漏出來
    let rows: Vec<String> = lines.iter().take(LINES_MAX).filter_map(|l| clean_line(&mask_emails(l))).collect();
    if rows.is_empty() {
        return Ok(0);
    }
    let p = path(dir);
    if std::fs::metadata(&p).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        // 輪替：ui.log → ui.log.1（已存在就覆蓋），下面再開新的 ui.log。改名失敗才退回只留後半
        if std::fs::rename(&p, dir.join(UI_LOG_OLD_FILE)).is_err() {
            trim_to_second_half(&p);
        }
    }
    // 以前寫不進去的，這次寫成功時先補一行說明漏了幾行（#3201）；說明跟這批在同一次寫入，寫不進去就連它一起留到下次
    let note = missed_note(dir, crate::heartbeat::now_ms() as i64);
    let mut text = note.iter().chain(rows.iter()).cloned().collect::<Vec<_>>().join("\n");
    text.push('\n');
    let wrote = std::fs::OpenOptions::new().create(true).append(true).open(&p).and_then(|mut f| f.write_all(text.as_bytes()));
    match wrote {
        Ok(()) => {
            forget_missed(dir);
            Ok(rows.len())
        }
        Err(e) => {
            count_missed(dir, rows.len(), &e.to_string());
            Err(e.to_string())
        }
    }
}

// ---------- 寫不進去的記錄不能無聲消失（#3201 第 2 點） ----------

/// 這個資料夾的 ui.log 寫不進去而漏掉的記錄：行數與最近一次的原因
#[derive(Default)]
struct Missed {
    lines: u64,
    last: String,
}

/// 依資料夾分開記（正式只有機器資料夾一個；測試各用各的暫存資料夾，互不影響）。只在 append 的鎖內動
static MISSED: std::sync::Mutex<std::collections::BTreeMap<PathBuf, Missed>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

fn count_missed(dir: &Path, lines: usize, why: &str) {
    let mut m = MISSED.lock().unwrap_or_else(|e| e.into_inner());
    let e = m.entry(dir.to_path_buf()).or_default();
    e.lines = e.lines.saturating_add(lines as u64);
    e.last = why.to_string();
}

fn forget_missed(dir: &Path) {
    MISSED.lock().unwrap_or_else(|e| e.into_inner()).remove(dir);
}

/// 補的那一行：漏了幾行、最近一次為什麼寫不進去（給查問題的人看，不上畫面）
pub fn missed_line(now_ms: i64, lines: u64, why: &str) -> String {
    format!("{} warn [ASN] 過去 {lines} 行記錄寫入失敗（最近一次原因：{why}）", crate::auth_notice::iso_secs(now_ms))
}

/// 要補的那一行；沒漏過回 None。先不清掉計數，寫成功了才清
fn missed_note(dir: &Path, now_ms: i64) -> Option<String> {
    let m = MISSED.lock().unwrap_or_else(|e| e.into_inner());
    let e = m.get(dir)?;
    clean_line(&mask_emails(&missed_line(now_ms, e.lines, &e.last)))
}

// ---------- elog! 也寫進 ui.log（#2104） ----------

/// elog! 寫檔用的機器資料夾；啟動時設定一次，之前的 elog! 只寫 stderr
static ELOG_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// 啟動時設定 elog! 寫檔的資料夾；空路徑（還沒有節點金鑰、截圖模式）不設定。只有第一次設定有效
pub fn set_elog_dir(dir: PathBuf) {
    if !dir.as_os_str().is_empty() {
        let _ = ELOG_DIR.set(dir);
    }
}

/// elog 那一行：時間、等級、`[elog]` 前綴、內容（格式同前端 formatUiLogLine，內容的控制字元與限長由 append 的 clean_line 處理）
pub fn elog_line(now_ms: i64, msg: &str) -> String {
    format!("{} info [elog] {msg}", crate::auth_notice::iso_secs(now_ms))
}

/// 把訊息裡的 email 換成 `<email>`（elog 會持久寫進 ui.log，帳號 email 不留檔；stderr 輸出不變）。
/// 規則：`@` 前後各有一串帳號／網域字元，`@` 後面那串含點且不以點開頭或結尾；單獨的 `@`（例如 "x @ y"）不動
pub fn mask_emails(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let local = |ch: char| ch.is_alphanumeric() || "._%+-".contains(ch);
    let dom = |ch: char| ch.is_alphanumeric() || ".-".contains(ch);
    let mut out = String::new();
    let (mut i, mut done) = (0usize, 0usize);
    while i < c.len() {
        if c[i] == '@' {
            let mut l = i;
            while l > done && local(c[l - 1]) {
                l -= 1;
            }
            let mut r = i + 1;
            while r < c.len() && dom(c[r]) {
                r += 1;
            }
            // 網域尾端的點是句點，不算網域
            let mut e = r;
            while e > i + 1 && c[e - 1] == '.' {
                e -= 1;
            }
            let d = &c[i + 1..e];
            if l < i && !d.is_empty() && d[0] != '.' && d.contains(&'.') {
                out.extend(&c[done..l]);
                out.push_str("<email>");
                done = e;
                i = e;
                continue;
            }
        }
        i += 1;
    }
    out.extend(&c[done..]);
    out
}

/// 寫一行到 `dir` 的 ui.log；`dir` 是 None（還沒設定）就什麼都不做。任何錯誤都吞掉、絕不 panic。email 由 append 統一遮
pub fn elog_to(dir: Option<&Path>, msg: &str) {
    if let Some(d) = dir {
        let _ = append(d, &[elog_line(crate::heartbeat::now_ms() as i64, msg)]);
    }
}

/// elog! 呼叫：寫到啟動時設好的資料夾
pub fn elog_to_file(msg: &str) {
    elog_to(ELOG_DIR.get().map(|p| p.as_path()), msg);
}

// ---------- 程式結束的原因（#1749：10-30 家用機閃退 4 次，panic 訊息沒進任何記錄，查不出是哪一行） ----------

/// panic 訊息裡看起來像權杖的長字串（32 字以上的英數與 `-_.+/=`）換成「…略…」；訊息最多留 200 字。
/// panic 訊息通常是「called `Option::unwrap()` on a `None` value」之類，但 expect 的字串可能帶進變數，保險起見再遮一次
/// 遮罩規則本身在 relay.rs 的 mask_long_tokens（全專案唯一一份，也編進沒有本模組的無頭／手機，#1778）；這裡只多限 200 字
pub fn redact(msg: &str) -> String {
    crate::relay::mask_long_tokens(msg).chars().take(200).collect()
}

/// panic 那一行：時間、執行緒名、檔案行號、遮過的訊息
pub fn panic_line(now_ms: i64, thread: Option<&str>, location: Option<(&str, u32, u32)>, msg: &str) -> String {
    let at = location.map(|(f, l, c)| format!("{f}:{l}:{c}")).unwrap_or_else(|| "不明".into());
    format!(
        "{} error [ASN] 程式錯誤結束（panic）：執行緒={} 位置={} 訊息={}",
        crate::auth_notice::iso_secs(now_ms),
        thread.unwrap_or("未命名"),
        at,
        redact(msg)
    )
}

/// 程式自己結束時寫一行原因；沒有這行就表示是被結束（工作管理員、關機、閃退）
pub fn exit_line(now_ms: i64, reason: &str) -> String {
    format!("{} info [ASN] 程式結束：{}", crate::auth_notice::iso_secs(now_ms), reason)
}

pub fn log_exit(dir: &Path, reason: &str) {
    if dir.as_os_str().is_empty() {
        return;
    }
    let _ = append(dir, &[exit_line(crate::heartbeat::now_ms() as i64, reason)]);
}

/// 寫一行一般記錄；資料夾是空的（截圖模式）不寫
pub fn log_info(dir: &Path, text: &str) {
    if dir.as_os_str().is_empty() {
        return;
    }
    let _ = append(dir, &[format!("{} info [ASN] {text}", crate::auth_notice::iso_secs(crate::heartbeat::now_ms() as i64))]);
}

pub fn relay_logger(dir: PathBuf) -> std::sync::Arc<dyn Fn(&str) + Send + Sync> {
    std::sync::Arc::new(move |line: &str| log_info(&dir, line.strip_prefix("[ASN] ").unwrap_or(line)))
}

pub fn signout_logger(dir: PathBuf) -> Box<dyn Fn(&str) + Send + Sync> {
    Box::new(move |detail| {
        if !dir.as_os_str().is_empty() {
            let line = format!("{} info [ASN] 登入服務拒絕更新憑證，已清掉登入：{}", crate::auth_notice::iso_secs(crate::heartbeat::now_ms() as i64), detail);
            let _ = append(&dir, &[line]);
        }
    })
}

/// 裝 panic hook：把 panic 寫進 ui.log 就好，不再交給預設 hook。預設 hook 會寫 stderr，
/// 10-30 家用機閃退正是 stderr 是斷掉的管線、寫不進去才 panic，再寫一次只會在 hook 裡又失敗（#1767）。panic = "abort"，寫完程式就結束
pub fn install_panic_hook(dir: PathBuf) {
    if dir.as_os_str().is_empty() {
        return;
    }
    std::panic::set_hook(Box::new(move |info| {
        let msg = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_default();
        let loc = info.location().map(|l| (l.file(), l.line(), l.column()));
        let t = std::thread::current();
        let _ = append(&dir, &[panic_line(crate::heartbeat::now_ms() as i64, t.name(), loc, &msg)]);
    }));
}

// ---------- 自己重開（#1771）：新程序的 stdin／stdout／stderr 一律接空，不繼承可能已斷的管線 ----------

/// 重開用的指令：同一個執行檔、同樣的參數，三個標準輸入輸出都接空、不開主控台視窗
pub fn relaunch_command(exe: &Path, args: &[std::ffi::OsString]) -> std::process::Command {
    use crate::nowin::NoWindow;
    let mut c = std::process::Command::new(exe);
    c.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).no_window();
    c
}

/// 新程序等舊程序結束用的參數：`--after-pid <舊 pid>`（不然舊的心跳還新鮮，新的會被判成「同名已在跑」自己退出）
pub const AFTER_PID_FLAG: &str = "--after-pid";
/// 舊程序最多等多久
pub const AFTER_PID_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// 重開時給新程序的參數：拿掉舊的 `--after-pid <x>`，最後補上本程序的 pid
pub fn relaunch_args(old: &[std::ffi::OsString], my_pid: u32) -> Vec<std::ffi::OsString> {
    let mut out = Vec::new();
    let mut it = old.iter();
    while let Some(a) = it.next() {
        if a == AFTER_PID_FLAG {
            it.next();
            continue;
        }
        out.push(a.clone());
    }
    out.push(AFTER_PID_FLAG.into());
    out.push(my_pid.to_string().into());
    out
}

/// 從參數取 `--after-pid` 後面那個數字；沒有或不是數字回 None
pub fn after_pid(args: &[String]) -> Option<u32> {
    let i = args.iter().position(|a| a == AFTER_PID_FLAG)?;
    let v = args.get(i + 1)?;
    (!v.is_empty() && v.chars().all(|c| c.is_ascii_digit())).then(|| v.parse().ok()).flatten()
}

/// 等 pid 結束：只在它確定是 asn 時才等，最多 `timeout`。回傳是否已結束（不是 asn、本來就不在都算結束）
pub fn wait_gone(pid: u32, timeout: std::time::Duration, alive: impl Fn(u32) -> bool, is_asn: impl Fn(u32) -> Option<bool>) -> bool {
    if is_asn(pid) != Some(true) {
        return true;
    }
    let end = std::time::Instant::now() + timeout;
    while alive(pid) {
        if std::time::Instant::now() >= end {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    true
}

/// 舊程序 10 秒還沒結束時，新程序再多等的時間（共 2 分鐘）。
/// 舊程序已經開好新程序、正在收尾（回報離線、清心跳）準備結束，等不到只會是它卡住；
/// 這時新程序若直接往下走，會因為舊心跳還新鮮判成「同名已在跑」自己退出，之後舊程序一結束就兩邊都沒了（#2204）
pub const AFTER_PID_EXTRA_WAIT: std::time::Duration = std::time::Duration::from_secs(110);

/// 等舊程序結束的結果
#[derive(Debug, PartialEq, Eq)]
pub enum AfterPid {
    /// 舊程序已經不在（或本來就不是 asn）：可以往下走
    Gone,
    /// 等到上限舊程序還活著：新程序往下走時會被同名檢查擋下（舊的還在跑，所以不會兩邊都沒、也不會兩個同時跑）
    StillAlive,
}

/// 新程序等舊程序結束：先等 `first`，等不到就寫 log 再多等 `extra`。不管結果都不讓新程序和舊程序同時往下走：
/// 還活著時由同名檢查（舊心跳新鮮）擋下新程序，舊的那個仍在跑
pub fn settle_after_pid(pid: u32, first: std::time::Duration, extra: std::time::Duration, alive: impl Fn(u32) -> bool, is_asn: impl Fn(u32) -> Option<bool>, mut log: impl FnMut(&str)) -> AfterPid {
    if wait_gone(pid, first, &alive, &is_asn) {
        return AfterPid::Gone;
    }
    log(&format!("重新啟動：舊程序（pid {pid}）{} 秒後還沒結束，再多等 {} 秒", first.as_secs(), extra.as_secs()));
    if wait_gone(pid, extra, &alive, &is_asn) {
        return AfterPid::Gone;
    }
    log(&format!("重新啟動：舊程序（pid {pid}）一共等了 {} 秒還沒結束，這個新的不接手（舊的仍在跑）", (first + extra).as_secs()));
    AfterPid::StillAlive
}

pub fn relaunch_self() -> Result<(), String> {
    let exe = crate::appimage::app_file().map_err(|e| e.to_string())?;
    let old: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    relaunch_command(&exe, &relaunch_args(&old, std::process::id())).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[path = "ui_log/missed_tests.rs"]
#[cfg(test)]
mod missed_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 手機路徑也走同一個_append_輪替與遮_email() {
        // 手機的 ui_log 指令與 auth_notice 的記錄器都落到 append，工作資料夾＝App 自己的資料夾（#2129 ①）
        let d = std::env::temp_dir().join(format!("asn-uilog-mobile-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let log = crate::auth_notice::file_signout_logger(d.clone());
        log("a@b.com 狀態 401");
        let t = std::fs::read_to_string(path(&d)).unwrap();
        assert!(t.contains("<email>") && !t.contains("a@b.com"), "{t}");
        assert!(t.contains("Z info [ASN]"), "{t}");
        std::fs::write(path(&d), vec![b'x'; (MAX_BYTES + 1) as usize]).unwrap();
        assert_eq!(append(&d, &["新的一行".to_string()]), Ok(1));
        assert_eq!(std::fs::metadata(d.join(UI_LOG_OLD_FILE)).unwrap().len(), MAX_BYTES + 1);
        assert_eq!(std::fs::read_to_string(path(&d)).unwrap(), "新的一行
");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn 沒有工作資料夾_不寫_也不在目前目錄留檔() {
        let stray = std::env::current_dir().unwrap().join(path(Path::new("")));
        let before = stray.exists();
        assert_eq!(append(Path::new(""), &["一行".to_string()]), Ok(0));
        assert_eq!(stray.exists(), before);
    }

    #[test]
    fn panic_那一行_有執行緒_檔案行號_訊息() {
        let l = panic_line(0, Some("tokio-runtime-worker"), Some(("src/bridge/core.rs", 12, 5)), "called `Option::unwrap()` on a `None` value");
        assert_eq!(l, "1970-01-01T00:00:00Z error [ASN] 程式錯誤結束（panic）：執行緒=tokio-runtime-worker 位置=src/bridge/core.rs:12:5 訊息=called `Option::unwrap()` on a `None` value");
        assert!(panic_line(0, None, None, "x").contains("執行緒=未命名 位置=不明"));
    }

    #[test]
    fn panic_訊息裡像權杖的長字串要遮掉_而且限長() {
        let tok = format!("sk-ant-oat01-{}", "A".repeat(40));
        let r = redact(&format!("bad token {tok} here"));
        assert_eq!(r, "bad token …略… here");
        assert!(!r.contains("AAAA"));
        assert!(!panic_line(0, None, None, &tok).contains("AAAA"), "寫進記錄的那一行也要遮");
        assert_eq!(redact("短字 abc123 不遮"), "短字 abc123 不遮");
        assert_eq!(redact(&"字".repeat(300)).chars().count(), 200);
    }

    #[test]
    fn panic_hook_真的寫進_ui_log() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().to_path_buf();
        let h = std::thread::Builder::new()
            .name("測試執行緒".into())
            .spawn(move || {
                install_panic_hook(dir);
                let v: Option<u8> = None;
                v.expect("測試用的 panic");
            })
            .unwrap();
        assert!(h.join().is_err());
        let _ = std::panic::take_hook(); // 拆掉，別影響其他測試
        let t = std::fs::read_to_string(path(d.path())).unwrap();
        assert!(t.contains("程式錯誤結束（panic）") && t.contains("執行緒=測試執行緒") && t.contains("ui_log.rs:") && t.contains("訊息=測試用的 panic"), "{t}");
    }

    #[test]
    fn panic_hook_寫完_ui_log_不再交給預設_hook() {
        // 預設 hook 會寫 stderr；stderr 是斷掉的管線時會在 hook 裡再失敗一次（#1767）
        let src = include_str!("ui_log.rs");
        let hook = src.split("pub fn install_panic_hook").nth(1).unwrap().split("
}").next().unwrap();
        assert!(!hook.contains("take_hook") && !hook.contains("prev(info)"), "hook 不該再呼叫原本的 hook");
    }

    #[test]
    fn 重開自己_三個標準輸入輸出都接空_而且不再用_tauri_的_restart() {
        let src = include_str!("ui_log.rs");
        let f = src.split("pub fn relaunch_command").nth(1).unwrap().split("
}").next().unwrap();
        for k in [".stdin(std::process::Stdio::null())", ".stdout(std::process::Stdio::null())", ".stderr(std::process::Stdio::null())"] {
            assert!(f.contains(k), "缺 {k}");
        }
        let acct = include_str!("../accounts/account.rs");
        let re = include_str!("../shell/relaunch.rs");
        assert!(!acct.contains("handle.restart()") && re.contains("crate::ui_log::relaunch_self,"), "重開要走 relaunch_self（由 relaunch.rs 統一呼叫）");
    }

    #[test]
    fn 重開的新程序真的開得起來_輸出不接到本程序() {
        // 用系統內建的指令試：會往 stdout／stderr 寫字，接空也能正常結束
        #[cfg(windows)]
        let (exe, args) = (std::path::PathBuf::from(std::env::var("ComSpec").unwrap_or_else(|_| r"C:\Windows\System32\cmd.exe".into())), vec!["/c".into(), "echo out & echo err 1>&2".into()]);
        #[cfg(not(windows))]
        let (exe, args) = (std::path::PathBuf::from("/bin/sh"), vec!["-c".into(), "echo out; echo err 1>&2".into()]);
        let st = relaunch_command(&exe, &args).status().unwrap();
        assert!(st.success());
    }

    #[test]
    fn 重開參數_換掉舊的_after_pid_補上本程序() {
        let a: Vec<std::ffi::OsString> = ["--background", "--after-pid", "11", "asn://invite/x"].iter().map(|s| s.into()).collect();
        let out: Vec<String> = relaunch_args(&a, 42).into_iter().map(|s| s.into_string().unwrap()).collect();
        assert_eq!(out, ["--background", "asn://invite/x", "--after-pid", "42"]);
    }

    #[test]
    fn _2204_舊程序超過第一段等待才結束_新程序繼續等而不是放棄() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        // 舊程序活到 300 毫秒；第一段只等 50 毫秒、再多等 3 秒
        let alive = move |_| t0.elapsed() < Duration::from_millis(300);
        let mut logs = vec![];
        let r = settle_after_pid(7, Duration::from_millis(50), Duration::from_secs(3), alive, |_| Some(true), |l| logs.push(l.to_string()));
        assert_eq!(r, AfterPid::Gone, "多等一段就等到了，不該直接當成等不到");
        assert!(logs.len() == 1 && logs[0].contains("再多等"), "第一段等不到要寫 log：{logs:?}");
    }

    #[test]
    fn _2204_舊程序一直不結束_回_still_alive_並寫_log_不當成已結束() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let mut logs = vec![];
        let r = settle_after_pid(7, Duration::from_millis(30), Duration::from_millis(60), |_| true, |_| Some(true), |l| logs.push(l.to_string()));
        assert_eq!(r, AfterPid::StillAlive);
        assert!(t0.elapsed() >= Duration::from_millis(90), "兩段都要等滿");
        assert_eq!(logs.len(), 2, "{logs:?}");
    }

    #[test]
    fn _2204_舊程序本來就不在或不是_asn_馬上往下走() {
        use std::time::Duration;
        let mut logs = vec![];
        let r = settle_after_pid(7, Duration::from_secs(30), Duration::from_secs(30), |_| true, |_| Some(false), |l| logs.push(l.to_string()));
        assert_eq!(r, AfterPid::Gone);
        assert!(logs.is_empty());
    }

    #[test]
    fn _2204_等待上限_第一段_10_秒維持不變_合計_2_分鐘() {
        assert_eq!(AFTER_PID_WAIT, std::time::Duration::from_secs(10));
        assert_eq!((AFTER_PID_WAIT + AFTER_PID_EXTRA_WAIT).as_secs(), 120);
        let lib = crate::settings::src_scan::module_source("lib.rs");
        assert!(lib.contains("ui_log::settle_after_pid(old, ui_log::AFTER_PID_WAIT, ui_log::AFTER_PID_EXTRA_WAIT"), "lib.rs 要走 settle_after_pid，不能把 wait_gone 的結果丟掉");
    }

    #[test]
    fn after_pid_只收數字() {
        let v = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(after_pid(&v(&["asn.exe", "--after-pid", "1234"])), Some(1234));
        assert_eq!(after_pid(&v(&["asn.exe", "--after-pid", "12a"])), None);
        assert_eq!(after_pid(&v(&["asn.exe", "--after-pid", "-5"])), None);
        assert_eq!(after_pid(&v(&["asn.exe", "--after-pid", "+5"])), None, "u32 的 parse 收 +5，這裡不收");
        assert_eq!(after_pid(&v(&["asn.exe", "--after-pid"])), None);
        assert_eq!(after_pid(&v(&["asn.exe"])), None);
    }

    #[test]
    fn 舊的還活著先等_結束後才往下_不是_asn_不等() {
        use std::sync::atomic::{AtomicU32, Ordering};
        let n = AtomicU32::new(0);
        // 前 3 次問都還活著，第 4 次結束
        let gone = wait_gone(7, std::time::Duration::from_secs(5), |_| n.fetch_add(1, Ordering::SeqCst) < 3, |_| Some(true));
        assert!(gone && n.load(Ordering::SeqCst) >= 4, "要等到舊的結束才回");
        // 一直活著：等到逾時回 false（照原規則判斷同名）
        assert!(!wait_gone(7, std::time::Duration::from_millis(250), |_| true, |_| Some(true)));
        // 那個 pid 不是 asn（被別的程式重用）或查不到：不等
        let t = std::time::Instant::now();
        assert!(wait_gone(7, std::time::Duration::from_secs(5), |_| true, |_| Some(false)));
        assert!(wait_gone(7, std::time::Duration::from_secs(5), |_| true, |_| None));
        assert!(t.elapsed() < std::time::Duration::from_secs(1));
    }

    #[test]
    fn 啟動時同名檢查之前先等_after_pid() {
        let src = crate::settings::src_scan::module_source("lib.rs");
        let wait = src.find("ui_log::settle_after_pid(").expect("run() 要等 --after-pid");
        let check = src.find("heartbeat::other_instance(&work_dir").unwrap();
        assert!(wait < check, "要在同名檢查之前等");
    }

    #[test]
    fn 自己結束寫一行原因_沒有資料夾就不寫() {
        let d = tempfile::tempdir().unwrap();
        log_exit(d.path(), "同一個視窗名已經有 ASN 在跑");
        assert!(std::fs::read_to_string(path(d.path())).unwrap().contains("info [ASN] 程式結束：同一個視窗名已經有 ASN 在跑"));
        log_exit(Path::new(""), "x"); // 不會 panic、不會寫到奇怪的地方
    }

    #[test]
    fn 每行拿掉控制字元_限長_空白行不寫() {
        assert_eq!(clean_line("  [ASN] pull failed\nx\t y  ").as_deref(), Some("[ASN] pull failed x  y"));
        assert_eq!(clean_line(" \n\t ").as_deref(), None);
        assert_eq!(clean_line(&"字".repeat(LINE_MAX + 50)).unwrap().chars().count(), LINE_MAX);
    }

    #[test]
    fn 改名失敗退回修剪時_中文不會把整個記錄清空_開頭是一整行() {
        // asn真 審 #432：用位元組位置切，切在中文字中間 get 會回 None，整個檔案就被清空
        let d = tempfile::tempdir().unwrap();
        // 讓輪替的改名一定失敗：ui.log.1 是個資料夾
        std::fs::create_dir(d.path().join(UI_LOG_OLD_FILE)).unwrap();
        let line = "中".repeat(100);
        let mut text = String::new();
        while (text.len() as u64) <= MAX_BYTES {
            text.push_str(&line);
            text.push('\n');
        }
        // 確定中點落在字的中間（舊寫法會清空的情形）
        while text.is_char_boundary(text.len() / 2) {
            text.insert(0, 'a');
        }
        std::fs::write(path(d.path()), &text).unwrap();
        append(d.path(), &["最後一行".into()]).unwrap();
        let after = std::fs::read_to_string(path(d.path())).unwrap();
        assert!(after.len() > 1000, "修剪後不能是空的：{} bytes", after.len());
        assert!((after.len() as u64) < MAX_BYTES);
        assert_eq!(after.lines().next().unwrap(), line, "開頭是一整行，不留半個字");
        assert!(after.ends_with("最後一行\n"));
    }

    #[test]
    fn 檢視記錄_只開機器資料夾裡的_ui_log_沒有檔案就回錯誤() {
        let d = tempfile::tempdir().unwrap();
        assert!(existing(d.path()).is_err(), "還沒寫過記錄");
        std::fs::create_dir(path(d.path())).unwrap();
        assert!(existing(d.path()).is_err(), "同名的是資料夾也不開");
        std::fs::remove_dir(path(d.path())).unwrap();
        append(d.path(), &["[ASN] pull failed".into()]).unwrap();
        assert_eq!(existing(d.path()).unwrap(), d.path().join("ui.log"));
    }

    #[test]
    fn 超過上限就輪替_舊的進_ui_log_1_新的_ui_log_從新的一行開始() {
        let d = tempfile::tempdir().unwrap();
        let big = "x".repeat(LINE_MAX);
        while std::fs::metadata(path(d.path())).map(|m| m.len()).unwrap_or(0) <= MAX_BYTES {
            append(d.path(), &vec![big.clone(); 100]).unwrap();
        }
        let old_text = std::fs::read_to_string(path(d.path())).unwrap();
        // 已有舊的 .1 要被覆蓋
        append(d.path(), &["新的第一行".into()]).unwrap();
        let rotated = std::fs::read_to_string(d.path().join(UI_LOG_OLD_FILE)).unwrap();
        assert_eq!(rotated, old_text, "ui.log.1 是輪替前的整份舊記錄");
        assert_eq!(std::fs::read_to_string(path(d.path())).unwrap(), "新的第一行\n", "ui.log 從新的一行開始");
        // 再灌到超過：.1 被換成較新的，總量不超過約 2 MB
        while std::fs::metadata(path(d.path())).unwrap().len() <= MAX_BYTES {
            append(d.path(), &vec![big.clone(); 100]).unwrap();
        }
        append(d.path(), &["第二輪".into()]).unwrap();
        let r2 = std::fs::read_to_string(d.path().join(UI_LOG_OLD_FILE)).unwrap();
        assert!(r2.starts_with("新的第一行\n"), "舊的 .1 被覆蓋成上一份 ui.log");
        let total = std::fs::metadata(path(d.path())).unwrap().len() + std::fs::metadata(d.path().join(UI_LOG_OLD_FILE)).unwrap().len();
        assert!(total < 2 * MAX_BYTES + 100_000, "{total}");
        let n = std::fs::read_dir(d.path()).unwrap().count();
        assert_eq!(n, 2, "只有 ui.log 與 ui.log.1 兩份");
    }

    #[test]
    fn elog_設定資料夾後寫進_ui_log_有前綴_沒設定不會_panic() {
        // 沒設定（None）：什麼都不做、不 panic
        elog_to(None, "沒有資料夾");
        elog_to(Some(Path::new("")), "空路徑也不寫");
        let d = tempfile::tempdir().unwrap();
        elog_to(Some(d.path()), "[claude-mod] 外掛\n壞掉了");
        let t = std::fs::read_to_string(path(d.path())).unwrap();
        assert!(t.contains(" info [elog] [claude-mod] 外掛 壞掉了\n"), "{t}");
        assert!(t.starts_with("20"), "開頭是時間：{t}");
    }

    #[test]
    fn elog_寫檔前遮掉_email_普通的_at_不誤遮() {
        let d = tempfile::tempdir().unwrap();
        elog_to(Some(d.path()), "登入 a.b@example.com 失敗；(x_y+z@mail.example.co.jp), 再試 user=q@r.tw. 另外 x @ y 與 a@b 與 @abc 不動");
        let t = std::fs::read_to_string(path(d.path())).unwrap();
        assert!(!t.contains("example.com") && !t.contains("mail.example") && !t.contains("q@r.tw"), "{t}");
        assert!(t.contains("登入 <email> 失敗；(<email>), 再試 user=<email>. 另外 x @ y 與 a@b 與 @abc 不動"), "{t}");
        assert_eq!(mask_emails("沒有 email 的一行"), "沒有 email 的一行");
    }

    #[test]
    fn 前端整批寫入的_asn_行含_email_也遮成_email() {
        let d = tempfile::tempdir().unwrap();
        append(d.path(), &["2026-11-22T10:00:00Z warn [ASN] 帳號切換失敗：user.name+x@example.com 登入逾時；(a@b.co.jp)".into(), "沒有 email 的一行 x @ y".into()]).unwrap();
        let t = std::fs::read_to_string(path(d.path())).unwrap();
        assert!(!t.contains("example.com") && !t.contains("a@b.co.jp"), "{t}");
        assert!(t.contains("[ASN] 帳號切換失敗：<email> 登入逾時；(<email>)
"), "{t}");
        assert!(t.contains("沒有 email 的一行 x @ y
"), "{t}");
    }

    #[test]
    fn elog_巨集真的寫進設好的資料夾() {
        // 全域只能設一次：資料夾刻意不刪（其他測試的 elog! 也會寫進來，所以只查 contains）
        let dir = std::env::temp_dir().join(format!("asn-elog-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_elog_dir(PathBuf::new()); // 空路徑不算設定
        set_elog_dir(dir.clone());
        elog!("測試行 {}", 2104);
        let t = std::fs::read_to_string(path(&dir)).unwrap();
        assert!(t.contains(" info [elog] 測試行 2104"), "{t}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn 附加到_ui_log_一次最多收_lines_max_行_超過一_mb_輪替() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(append(d.path(), &["a".into(), " ".into(), "b".into()]).unwrap(), 2);
        assert_eq!(append(d.path(), &[]).unwrap(), 0);
        assert_eq!(std::fs::read_to_string(path(d.path())).unwrap(), "a\nb\n");
        let many: Vec<String> = (0..LINES_MAX + 30).map(|i| format!("line{i}")).collect();
        assert_eq!(append(d.path(), &many).unwrap(), LINES_MAX);
        // 灌到超過上限：下一次寫入前先輪替，ui.log 不會一直長大
        let big = "x".repeat(LINE_MAX);
        while std::fs::metadata(path(d.path())).unwrap().len() <= MAX_BYTES {
            append(d.path(), &vec![big.clone(); 100]).unwrap();
        }
        append(d.path(), &["最後一行".into()]).unwrap();
        let after = std::fs::read_to_string(path(d.path())).unwrap();
        assert!((after.len() as u64) < MAX_BYTES, "{}", after.len());
        assert!(after.ends_with("最後一行\n"));
        assert!(!after.starts_with('x') || after.lines().next().unwrap().len() == LINE_MAX, "砍在行尾，不留半行");
    }
}
