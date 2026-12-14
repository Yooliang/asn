/// 輔助：測試執行檔自己被當成「很快結束的子程序」跑一次，它留下一個繼承了 stdout 的孫程序（ping 約 8 秒）就結束。
/// 沒設環境變數時什麼都不做（平常的測試不會真的跑到）
#[test]
fn 輔助_留下繼承管道的孫程序後結束() {
    if std::env::var_os("ASN_TEST_LEAVE_GRANDCHILD").is_none() {
        return;
    }
    use crate::nowin::NoWindow;
    let _ = std::process::Command::new("ping.exe").no_window().args(["-n", "9", "127.0.0.1"]).stdout(std::process::Stdio::inherit()).stderr(std::process::Stdio::inherit()).spawn();
}

/// 子程序自己很快結束，但留下一個繼承了 stdout 的孫程序（像 cli 自動拉起的 mux-server）：
/// 讀管道的執行緒要等孫程序放掉管道才讀得完，不能因此卡住呼叫端
#[cfg(windows)]
#[test]
fn 子程序留下繼承管道的孫程序_不會卡住呼叫端() {
    let exe = std::env::current_exe().unwrap();
    use crate::nowin::NoWindow;
    let mut cmd = std::process::Command::new(&exe);
    cmd.no_window().args(["--exact", "launch::wezterm::tests::輔助_留下繼承管道的孫程序後結束", "--nocapture"]).env("ASN_TEST_LEAVE_GRANDCHILD", "1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let started = std::time::Instant::now();
    let r = super::exec_with_timeout(cmd, &exe, std::time::Duration::from_secs(30));
    let took = started.elapsed();
    assert!(r.is_ok(), "{r:?}");
    assert!(took < std::time::Duration::from_secs(4), "被孫程序拖住了 {took:?}");
}

/// M1：逾時後結束子程序樹的 taskkill 本身卡住時，最多等一個上限就放棄並收屍，不能無限等（它在排隊位子內，卡住會塞死整個連線檔）
#[test]
fn 等子程序_有上限_等不到就結束並收屍() {
    use crate::nowin::NoWindow;
    let spawn = |slow: bool| {
        #[cfg(windows)]
        let (prog, args): (&str, &[&str]) = if slow { ("ping.exe", &["-n", "30", "127.0.0.1"]) } else { ("cmd.exe", &["/c", "exit", "0"]) };
        #[cfg(not(windows))]
        let (prog, args): (&str, &[&str]) = if slow { ("sleep", &["30"]) } else { ("true", &[]) };
        std::process::Command::new(prog).no_window().args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap()
    };
    let mut fast = spawn(false);
    assert!(super::wait_bounded(&mut fast, std::time::Duration::from_secs(20)), "很快結束的要回 true");
    let mut slow = spawn(true);
    let t0 = std::time::Instant::now();
    assert!(!super::wait_bounded(&mut slow, std::time::Duration::from_millis(300)), "等不到要回 false");
    assert!(t0.elapsed() < std::time::Duration::from_secs(10), "要在上限附近就放棄，不能等到它自己結束：{:?}", t0.elapsed());
    assert!(slow.try_wait().unwrap().is_some(), "放棄時已結束並收屍，不留殭屍");
}

#[test]
fn 窗格結束標記_被舊_mux_的長_hold_訊息擠出最後二十行_讀四百行找得到() {
    use super::{pane_exit_from_screen as f, PANE_PROBE_LINES};
    let n = "0123456789abcdef0123456789abcdef";
    // 標記之後接著 Hold 訊息：整串 base64 約 230 行
    let mut screen = format!("[asn-exit {n} 0]\n");
    for i in 0..230 {
        screen.push_str(&format!("JwAKACQAYwBvAGQAZQAgAD0AIAAwAAoAdAByAHkAIAB7AAoA{i:04}\n"));
    }
    let tail = |k: usize| screen.lines().rev().take(k).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    assert_eq!(f(&tail(20), n), None, "只讀 20 行會漏掉");
    assert_eq!(f(&tail(PANE_PROBE_LINES as usize), n), Some(0));
    assert!(PANE_PROBE_LINES <= 500, "不超過 term 的讀取上限");
}

#[test]
fn 窗格結束標記_nonce_對得上才算_取結束碼() {
    use super::pane_exit_from_screen as f;
    let n = "0123456789abcdef0123456789abcdef";
    let screen = format!("claude 的畫面\n...\n\n[asn-exit {n} 3]\n");
    assert_eq!(f(&screen, n), Some(3));
    assert_eq!(f(&format!("[asn-exit {n} 0]\n"), n), Some(0));
    assert_eq!(f(&format!("[asn-exit {n} -1]\n"), n), Some(-1));
    // 暗號不對、結束碼不是數字、沒有暗號：不算
    assert_eq!(f(&screen, "zzz"), None);
    assert_eq!(f(&format!("[asn-exit {n} x]\n"), n), None);
    assert_eq!(f(&format!("[asn-exit {n} 1"), n), None, "沒收尾");
    assert_eq!(f("Welcome to Claude Code\n> \n", n), None);
    assert_eq!(f(&screen, ""), None);
    // 前後黏著其他字也認得到
    assert_eq!(f(&format!("前面的字[asn-exit {n} 7]後面的字"), n), Some(7));
    // 偽造的在前、真的在最後：取最後一個；最後一個壞掉就退回前一個好的
    assert_eq!(f(&format!("[asn-exit {n} 9]\nxx\n[asn-exit {n} 2]\n"), n), Some(2));
    assert_eq!(f(&format!("[asn-exit {n} 9]\n[asn-exit {n} 屍]\n"), n), Some(9));
}

#[test]
fn 窗格結束標記_被_hold_訊息插進_base64_中間_也認得到() {
    use super::pane_exit_from_screen as f;
    let n = "aabbccddeeff00112233445566778899";
    // 實機：[asn-exit … -1] 後面緊接著 WezTerm 的 Hold 訊息（包裝殼的 -EncodedCommand 整串 base64）
    let screen = format!("[asn-exit {n} -1]JwAKACQAYwBv\n👍 Process \"powershell.exe -EncodedCommand JwAKACQAYwBvAGQAZQ\" in domain \"local\" completed.\nThis message is shown because exit_behavior=\"Hold\"\n");
    assert_eq!(f(&screen, n), Some(-1));
    // 標記被 Hold 訊息插在中間（結束碼之前）：只要整串標記還連在一起就認得到
    let split = format!("[asn-exit {n} 4]\nxxxx");
    assert_eq!(f(&split, n), Some(4));
}

#[test]
fn 窗格結束標記_被八十欄折行拆成兩行_也認得到() {
    use super::pane_exit_from_screen as f;
    let n = "00112233445566778899aabbccddeeff";
    let line = format!("[asn-exit {n} 12]");
    for cut in [3, 10, 20, line.len() - 2, line.len() - 1] {
        let (a, b) = line.split_at(cut);
        let screen = format!("前面的輸出\n{a}\n{b}\n");
        assert_eq!(f(&screen, n), Some(12), "在第 {cut} 個字元折行");
    }
    // 折行時帶 \r\n
    assert_eq!(f(&format!("[asn-exit {n} \r\n5]"), n), Some(5));
}

use super::*;
use std::cell::RefCell;
use std::collections::HashSet;

#[derive(Default)]
struct FakeFs {
    files: RefCell<HashSet<PathBuf>>,
    /// 大小為 0 的檔（存在，但只是占位）
    empty: RefCell<HashSet<PathBuf>>,
    /// 可讀的文字檔（GUI 的 log）
    texts: RefCell<BTreeMap<PathBuf, String>>,
    removed: RefCell<Vec<PathBuf>>,
    modified: RefCell<BTreeMap<PathBuf, u64>>,
}
impl Fs for FakeFs {
    fn modified_ms(&self, p: &Path) -> Option<u64> {
        self.modified.borrow().get(p).copied()
    }
    fn read_text(&self, p: &Path) -> Option<String> {
        self.texts.borrow().get(p).cloned()
    }
    fn remove_file(&self, p: &Path) {
        self.removed.borrow_mut().push(p.to_path_buf());
    }
    fn exists(&self, p: &Path) -> bool {
        self.files.borrow().contains(p) || self.empty.borrow().contains(p)
    }
    fn file_len(&self, p: &Path) -> Option<u64> {
        if self.empty.borrow().contains(p) {
            return Some(0);
        }
        self.files.borrow().contains(p).then_some(1)
    }
}

#[derive(Default)]
struct FakeRunner {
    calls: RefCell<Vec<(Vec<String>, crate::env_table::EnvVars)>>,
    sleeps: RefCell<Vec<Duration>>,
    stdout: RefCell<String>,
    timeout_err: bool,
    killed: RefCell<bool>,
    spawn_pid: u32,
    tree_killed: RefCell<Vec<u32>>,
    started: RefCell<Vec<Option<u64>>>, // 每次 started_ms 依序回傳（用完回 None）
    /// 某個程序編號專屬的 started_ms 佇列（優先於 started）
    pid_started: RefCell<BTreeMap<u32, Vec<Option<u64>>>>,
    descendants: RefCell<Vec<u32>>,
}
impl Runner for FakeRunner {
    fn descendants_of(&self, _pid: u32) -> Vec<u32> {
        self.descendants.borrow().clone()
    }
    fn run(&self, _p: &Path, args: &[String], env: &crate::env_table::EnvVars, timeout: Duration) -> Result<RunOutput, String> {
        self.calls.borrow_mut().push((args.to_vec(), env.clone()));
        if self.timeout_err {
            *self.killed.borrow_mut() = true;
            return Err(format!("WezTerm 指令逾時（{} 秒），已結束該子行程", timeout.as_secs()));
        }
        Ok(RunOutput {
            success: true,
            stdout: self.stdout.borrow().clone(),
            stderr: String::new(),
            code: None,
        })
    }
    fn spawn(&self, _p: &Path, args: &[String], env: &crate::env_table::EnvVars) -> Result<u32, String> {
        self.calls.borrow_mut().push((args.to_vec(), env.clone()));
        Ok(self.spawn_pid)
    }
    fn kill_tree(&self, pid: u32) {
        self.tree_killed.borrow_mut().push(pid);
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        if let Some(q) = self.pid_started.borrow_mut().get_mut(&pid) {
            return if q.is_empty() { None } else { q.remove(0) };
        }
        let mut v = self.started.borrow_mut();
        if v.is_empty() {
            None
        } else {
            v.remove(0)
        }
    }
    fn sleep(&self, d: Duration) {
        self.sleeps.borrow_mut().push(d);
    }
}

fn dirs() -> WezTermDir {
    WezTermDir {
        gui: Some("W/wezterm-gui.exe".into()),
        cli: "W/wezterm.exe".into(),
    }
}
fn sock() -> PathBuf {
    PathBuf::from("H/gui-sock-1")
}
fn wez<'a>(r: &'a FakeRunner, fs: &'a FakeFs) -> WezTerm<'a> {
    let mut w = WezTerm::new(dirs(), "cfg.lua".into(), "H".into(), r, fs);
    w.sock_wait = Duration::from_millis(300);
    w
}
fn fs_with_sock() -> FakeFs {
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert(sock());
    fs
}

#[test]
fn flatten_multiline_becomes_one_space_each() {
    assert_eq!(flatten_line("第一行\n第二行\r\n第三行"), "第一行 第二行 第三行");
}

#[test]
fn flatten_strips_esc_and_controls() {
    assert_eq!(flatten_line("a\x1b[31mb\x07c\td"), "a[31mbc d");
    assert_eq!(flatten_line("\u{1b}[A"), "[A", "往上的控制碼仍要丟掉");
    assert_eq!(flatten_line("\u{1b}[B"), "[B", "往下的控制碼仍要丟掉");
    assert_eq!(flatten_line("\r"), " ", "換行鍵仍要換成空格");
    assert_eq!(flatten_line("\u{1b}"), "", "ESC 本身仍要丟掉");
}

#[test]
fn flatten_keeps_chinese() {
    assert_eq!(flatten_line("你好，世界"), "你好，世界");
}

#[test]
fn flatten_truncates_long() {
    let long = "字".repeat(5000);
    let r = flatten_line(&long);
    assert_eq!(r.chars().count(), MAX_LINE_CHARS + TRUNC_MARK.chars().count());
    assert!(r.ends_with("…（已截斷）"));
    let exact = "a".repeat(4000);
    assert_eq!(flatten_line(&exact), exact);
}

#[test]
fn missing_sock_never_runs_cli() {
    let r = FakeRunner::default();
    let fs = FakeFs::default();
    let w = wez(&r, &fs);
    assert!(w.list(&sock()).is_err());
    assert!(w.send_line(&sock(), 0, "x").is_err());
    assert!(w.send_enter(&sock(), 0).is_err());
    assert!(w.get_text(&sock(), 0, None).is_err());
    assert!(w.set_tab_title(&sock(), 0, "ASN:1").is_err());
    assert!(r.calls.borrow().is_empty(), "sock 不存在時不可執行 cli");
}

#[test]
fn timeout_kills_child_and_reports() {
    let r = FakeRunner { timeout_err: true, ..Default::default() };
    let fs = fs_with_sock();
    let w = wez(&r, &fs);
    let e = w.list(&sock()).unwrap_err();
    assert!(e.contains("逾時"));
    assert!(*r.killed.borrow());
}

#[test]
fn list_parses_json() {
    let json = r#"[{"window_id":0,"tab_id":0,"pane_id":0,"workspace":"default","size":{"rows":30,"cols":120,"pixel_width":1200,"pixel_height":600,"dpi":96},"title":"cmd.exe","cwd":"file:///C:/work","cursor_x":5,"cursor_y":3,"cursor_shape":"Default","cursor_visibility":"Visible","left_col":0,"top_row":0,"tab_title":"","window_title":"cmd.exe","is_active":true,"is_zoomed":false,"tty_name":null}]"#;
    let r = FakeRunner::default();
    *r.stdout.borrow_mut() = json.to_string();
    let fs = fs_with_sock();
    let w = wez(&r, &fs);
    let v = w.list(&sock()).unwrap();
    assert_eq!(v.len(), 1);
    assert_eq!(v[0].pane_id, 0);
    assert_eq!(v[0].title, "cmd.exe");
    assert_eq!(v[0].tab_title, "");
    assert_eq!(v[0].workspace, "default");
    assert_eq!(v[0].cwd, "file:///C:/work");
    assert_eq!((v[0].cursor_x, v[0].cursor_y), (5, 3));
    assert!(v[0].is_active);
    let calls = r.calls.borrow();
    assert_eq!(calls[0].0, vec!["cli", "--no-auto-start", "list", "--format", "json"]);
    assert_eq!(calls[0].1.get("WEZTERM_UNIX_SOCKET").unwrap(), "H/gui-sock-1");
    assert_eq!(calls[0].1.get("WEZTERM_CONFIG_FILE").unwrap(), "cfg.lua");
}

#[test]
fn enter_sent_separately_and_after_text() {
    let r = FakeRunner::default();
    let fs = fs_with_sock();
    let mut w = wez(&r, &fs);
    w.enter_delay = Duration::from_millis(77);
    w.send_line_and_enter(&sock(), 2, "你好\n世界").unwrap();
    let calls = r.calls.borrow();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, vec!["cli", "--no-auto-start", "send-text", "--pane-id", "2", "--no-paste", "你好 世界"]);
    assert_eq!(calls[1].0, vec!["cli", "--no-auto-start", "send-text", "--pane-id", "2", "--no-paste", "\r"]);
    assert_eq!(r.sleeps.borrow().as_slice(), &[Duration::from_millis(77)]);
}

#[test]
fn file_pointer_validates_path() {
    let r = FakeRunner::default();
    let fs = fs_with_sock();
    let w = wez(&r, &fs);
    assert!(w.send_file_pointer(&sock(), 0, Path::new("C:/a\nb.txt")).is_err());
    assert!(w.send_file_pointer(&sock(), 0, Path::new("C:/a\x1b.txt")).is_err());
    assert!(r.calls.borrow().is_empty());
    w.send_file_pointer(&sock(), 0, Path::new("C:/a/task.md")).unwrap();
    assert_eq!(r.calls.borrow()[0].0.last().unwrap(), "請讀 C:/a/task.md 的內容並照辦");
    assert_eq!(r.calls.borrow().len(), 1, "send_file_pointer 不帶 Enter");
}

#[test]
fn file_pointer_and_enter_sends_enter_separately_after_delay() {
    let r = FakeRunner::default();
    let fs = fs_with_sock();
    let w = wez(&r, &fs);
    w.send_file_pointer_and_enter(&sock(), 0, Path::new("C:/a/task.md")).unwrap();
    let c = r.calls.borrow();
    assert_eq!(c.len(), 2);
    assert_eq!(c[0].0.last().unwrap(), "請讀 C:/a/task.md 的內容並照辦");
    assert_eq!(c[1].0.last().unwrap(), "\r", "Enter 另外單獨送");
    assert_eq!(r.sleeps.borrow().len(), 1, "兩次之間有延遲");
}

#[test]
fn stop_kills_only_when_creation_time_matches() {
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert(sock_path(Path::new("H"), 1));
    // 啟動時量到 1000，結束時還是 1000 → 結束
    let r = FakeRunner {
        spawn_pid: 1,
        started: RefCell::new(vec![Some(1000), Some(1000)]),
        ..Default::default()
    };
    let w = wez(&r, &fs);
    let win = w.start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap();
    assert_eq!(win.started_ms, Some(1000));
    w.stop(&win).unwrap();
    assert_eq!(*r.tree_killed.borrow(), vec![1]);
    // 編號被別的程式回收（建立時間不同）→ 拒絕，且不動它
    let r2 = FakeRunner {
        spawn_pid: 1,
        started: RefCell::new(vec![Some(1000), Some(2000)]),
        ..Default::default()
    };
    let w2 = wez(&r2, &fs);
    let win2 = w2.start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap();
    assert!(w2.stop(&win2).unwrap_err().contains("別的程序"));
    assert!(r2.tree_killed.borrow().is_empty(), "建立時間不同絕不能結束");
    // 視窗早就沒了（查不到）→ 視為完成，不用動手
    let r3 = FakeRunner {
        spawn_pid: 1,
        started: RefCell::new(vec![Some(1000), None]),
        ..Default::default()
    };
    let w3 = wez(&r3, &fs);
    let win3 = w3.start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap();
    w3.stop(&win3).unwrap();
    assert!(r3.tree_killed.borrow().is_empty());
    // 啟動時沒量到建立時間 → 拒絕
    let r4 = FakeRunner { spawn_pid: 1, ..Default::default() };
    let w4 = wez(&r4, &fs);
    let win4 = w4.start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap();
    assert_eq!(win4.started_ms, None);
    assert!(w4.stop(&win4).is_err());
    assert!(r4.tree_killed.borrow().is_empty());
}

#[test]
fn flatten_tab_becomes_space_not_glued() {
    assert_eq!(flatten_line("ls	-la"), "ls -la");
    assert_eq!(
        flatten_line(
            "a		b
	c"
        ),
        "a b c"
    );
}

#[test]
fn locate_errors_clearly() {
    let fs = FakeFs::default();
    let e = locate_from(None, &fs).unwrap_err();
    assert!(e.contains("找不到 WezTerm") && e.contains("ASN_WEZTERM_DIR"));
    assert!(locate_from(Some("W".into()), &fs).is_err());
    fs.files.borrow_mut().insert("W/wezterm.exe".into());
    assert!(locate_from(Some("W".into()), &fs).is_err());
    fs.files.borrow_mut().insert("W/wezterm-gui.exe".into());
    assert!(locate_from(Some("W".into()), &fs).is_ok());
}

#[test]
fn locate_用安裝檔附帶的_環境變數有設就只認它() {
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert("B/wezterm.exe".into());
    fs.files.borrow_mut().insert("B/wezterm-gui.exe".into());
    assert!(locate_with(None, Some("B".into()), &fs).is_ok(), "沒設環境變數就用附帶的");
    assert!(locate_with(Some("".into()), Some("B".into()), &fs).is_ok(), "空字串當沒設");
    assert!(locate_with(Some("E".into()), Some("B".into()), &fs).is_err(), "環境變數指到沒有的地方不能悄悄換成附帶的");
    fs.files.borrow_mut().insert("E/wezterm.exe".into());
    fs.files.borrow_mut().insert("E/wezterm-gui.exe".into());
    assert_eq!(locate_with(Some("E".into()), Some("B".into()), &fs).unwrap().cli, PathBuf::from("E/wezterm.exe"));
    assert!(locate_with(None, None, &fs).is_err());
    assert!(bundled_dir().is_some_and(|d| d.ends_with("wezterm")), "附帶的在安裝資料夾的 wezterm 底下");
}

#[test]
fn locate_其他平台從_path_找_只認絕對路徑() {
    let fs = FakeFs::default();
    for f in ["/opt/w/wezterm", "/opt/w/wezterm-gui", "./wezterm", "./wezterm-gui", "rel/wezterm", "rel/wezterm-gui", "/usr/bin/wezterm"] {
        fs.files.borrow_mut().insert(f.into());
    }
    let d = locate_unix(None, Some(".::rel:/usr/bin:/opt/w"), &fs).unwrap();
    assert_eq!((d.gui, d.cli), (Some(PathBuf::from("/opt/w/wezterm-gui")), PathBuf::from("/opt/w/wezterm")), "跳過 .、空字串、相對路徑，也跳過只有其中一支的");
    assert_eq!(locate_unix(None, Some(".:rel:"), &fs).unwrap_err(), NOT_FOUND_UNIX, "只有相對路徑：找不到");
    assert_eq!(locate_unix(None, None, &fs).unwrap_err(), NOT_FOUND_UNIX);
    assert!(locate_unix(Some("/opt/w".into()), Some(""), &fs).is_ok(), "環境變數有設就只認它");
    assert!(locate_unix(Some("/nope".into()), Some("/opt/w"), &fs).is_err(), "環境變數指到沒有的地方不能悄悄改用 PATH 的");
    fs.empty.borrow_mut().insert("/opt/e/wezterm".into());
    fs.files.borrow_mut().insert("/opt/e/wezterm-gui".into());
    assert_eq!(locate_unix(None, Some("/opt/e:/opt/w"), &fs).unwrap().cli, PathBuf::from("/opt/w/wezterm"), "空檔當找不到");
    assert!(NOT_FOUND_UNIX.contains("安裝 wezterm"));
}

#[test]
fn locate_無畫面主機只有_cli_和_mux_server_也找得到() {
    let fs = FakeFs::default();
    for f in ["/h/bin/wezterm", "/h/bin/wezterm-mux-server", "/g/bin/wezterm-mux-server"] {
        fs.files.borrow_mut().insert(f.into());
    }
    let d = locate_unix(None, Some("/g/bin:/h/bin"), &fs).unwrap();
    assert_eq!(d.cli, PathBuf::from("/h/bin/wezterm"), "沒有 cli 的資料夾跳過");
    assert_eq!(d.cli.with_file_name(UNIX_MUX), PathBuf::from("/h/bin/wezterm-mux-server"));
    assert_eq!(d.gui, None, "沒有桌面版就是 None，不填一個不存在的路徑");
    assert_eq!(d.gui_path().unwrap_err(), NO_GUI);
}

#[test]
fn _4087_windows_安裝檔不附視窗程式_有指令工具和服務程式就找得到() {
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert("B/wezterm.exe".into());
    fs.files.borrow_mut().insert("B/wezterm-mux-server.exe".into());
    let d = locate_with(None, Some("B".into()), &fs).expect("附帶的沒有視窗程式也要找得到");
    assert_eq!((d.gui.clone(), d.cli.clone()), (None, PathBuf::from("B/wezterm.exe")));
    assert_eq!(d.gui_path().unwrap_err(), NO_GUI);
    fs.files.borrow_mut().remove(Path::new("B/wezterm.exe"));
    assert!(locate_with(None, Some("B".into()), &fs).is_err(), "沒有指令工具不算找到");
}

#[test]
fn locate_大小為0的占位檔當找不到() {
    let fs = FakeFs::default();
    fs.empty.borrow_mut().insert("B/wezterm.exe".into());
    fs.empty.borrow_mut().insert("B/wezterm-gui.exe".into());
    assert!(locate_with(None, Some("B".into()), &fs).is_err(), "兩個都是空檔");
    fs.empty.borrow_mut().remove(Path::new("B/wezterm.exe"));
    fs.files.borrow_mut().insert("B/wezterm.exe".into());
    assert!(locate_with(None, Some("B".into()), &fs).is_err(), "GUI 是空檔也不行");
    fs.empty.borrow_mut().clear();
    fs.files.borrow_mut().insert("B/wezterm-gui.exe".into());
    assert!(locate_with(None, Some("B".into()), &fs).is_ok(), "都有內容才算找得到");
}

#[test]
fn 真的檔案系統_空檔大小是0_資料夾不算檔案() {
    let d = tempfile::tempdir().unwrap();
    let empty = d.path().join("e.exe");
    std::fs::write(&empty, b"").unwrap();
    let full = d.path().join("f.exe");
    std::fs::write(&full, b"MZ").unwrap();
    assert_eq!(RealFs.file_len(&empty), Some(0));
    assert_eq!(RealFs.file_len(&full), Some(2));
    assert_eq!(RealFs.file_len(d.path()), None);
    assert_eq!(RealFs.file_len(&d.path().join("沒有")), None);
}

#[test]
fn start_in_workspace_puts_name_before_command_and_rejects_bad_names() {
    let r = FakeRunner { spawn_pid: 1, ..Default::default() };
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert(sock_path(Path::new("H"), 1));
    let w = wez(&r, &fs);
    w.start_in_workspace(Path::new("C:/work"), "asn-1", &["agy.exe".to_string()]).unwrap();
    assert_eq!(r.calls.borrow()[0].0, vec!["start", "--always-new-process", "--cwd", "C:/work", "--workspace", "asn-1", "--", "agy.exe"]);
    for bad in ["", "asn 1", "asn\n1", "a\tb"] {
        let err = w.start_in_workspace(Path::new("C:/work"), bad, &["agy.exe".to_string()]).unwrap_err();
        assert!(err.contains("不合法"), "{bad:?}: {err}");
    }
    assert_eq!(r.calls.borrow().len(), 1, "不合法的 workspace 不可啟動");
}

#[test]
fn set_tab_title_uses_pane_and_refuses_without_sock_or_controls() {
    let r = FakeRunner::default();
    let fs = FakeFs::default();
    let w = wez(&r, &fs);
    assert!(w.set_tab_title(&sock(), 7, "ASN:1").is_err());
    assert!(r.calls.borrow().is_empty(), "通訊檔不在就不可執行 cli");
    let fs = fs_with_sock();
    let w = wez(&r, &fs);
    assert!(w.set_tab_title(&sock(), 7, "").is_err());
    assert!(w.set_tab_title(&sock(), 7, "A\nB").is_err());
    assert!(r.calls.borrow().is_empty(), "空標題或控制字元不可執行 cli");
    w.set_tab_title(&sock(), 7, "ASN:1 名稱").unwrap();
    assert_eq!(r.calls.borrow()[0].0, vec!["cli", "--no-auto-start", "set-tab-title", "--pane-id", "7", "ASN:1 名稱"]);
    assert_eq!(r.calls.borrow()[0].1.get("WEZTERM_UNIX_SOCKET").unwrap(), "H/gui-sock-1");
}

#[test]
fn start_returns_sock_when_present_else_times_out() {
    // 第一次 start 量一次；第二次 start 量一次、逾時再量一次（相符才結束）
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), Some(5), Some(5)]), ..Default::default() };
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert(sock_path(Path::new("H"), 1));
    let w = wez(&r, &fs);
    let win = w.start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap();
    assert_eq!(win.gui_pid, 1);
    assert_eq!(win.sock, sock_path(Path::new("H"), 1));
    let calls = r.calls.borrow();
    assert_eq!(calls[0].0, vec!["start", "--always-new-process", "--cwd", "C:/work", "--", "agy.exe"]);
    assert_eq!(calls[0].1.get("WEZTERM_CONFIG_FILE").unwrap(), "cfg.lua");
    drop(calls);

    let fs2 = FakeFs::default();
    let w2 = wez(&r, &fs2);
    let e = w2.start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap_err();
    assert!(e.contains("通訊檔仍未出現"));
    assert_eq!(*r.tree_killed.borrow(), vec![1], "逾時要把剛啟動的視窗連子行程一起結束，不留孤兒視窗");
}

#[test]
fn 等不到通訊檔_建立時間不符或量不到就不結束() {
    let fs = FakeFs::default();
    // 剛開時量到 5，逾時時變成 6：編號被別的程序拿去用了
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), Some(6)]), ..Default::default() };
    let e = wez(&r, &fs).start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap_err();
    assert!(e.contains("沒有結束它"), "{e}");
    assert!(r.tree_killed.borrow().is_empty());
    // 剛開時就量不到
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![None, Some(5)]), ..Default::default() };
    assert!(wez(&r, &fs).start(Path::new("C:/work"), &["agy.exe".to_string()]).is_err());
    assert!(r.tree_killed.borrow().is_empty());
    // 逾時時已經不在
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    assert!(wez(&r, &fs).start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap_err().contains("已經不在"));
    assert!(r.tree_killed.borrow().is_empty());
}

fn gui_log(pid: u32) -> PathBuf {
    PathBuf::from(format!("H/.local/share/wezterm/wezterm-gui.exe-log-{pid}.txt"))
}

#[test]
fn 建不起視窗_gui_退出且_log_有那句_回_no_window_不結束任何程序() {
    let fs = FakeFs::default();
    fs.texts.borrow_mut().insert(gui_log(1), "09:31:12  ERROR  Failed to create window: The OpenGL implementation is too old to work with glium
".into());
    // 剛開時量到 5，之後量不到：GUI 已經退出
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    let e = wez(&r, &fs).start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap_err();
    assert_eq!(e, NO_WINDOW_MSG, "給人看的一句話，不含英文原文");
    assert!(r.tree_killed.borrow().is_empty(), "已經退出的程序不再結束");
    assert_eq!(*fs.removed.borrow(), vec![sock_path(Path::new("H"), 1)], "只清自己這個程序編號的通訊檔");
}

#[test]
fn 建不起視窗的判斷_三件缺一不可() {
    // log 沒有那句：維持逾時處理
    let fs = FakeFs::default();
    fs.texts.borrow_mut().insert(gui_log(1), "別的訊息
".into());
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), Some(5), None]), ..Default::default() };
    let e = wez(&r, &fs).start(Path::new("C:/work"), &["agy.exe".to_string()]).unwrap_err();
    assert!(e.contains("通訊檔仍未出現"), "{e}");
    // 剛開時量不到建立時間：無從確認 GUI 退出，不下結論
    let fs = FakeFs::default();
    fs.texts.borrow_mut().insert(gui_log(1), "Failed to create window".into());
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![None, None]), ..Default::default() };
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert!(matches!(&e, SockFail::Other(m) if m.contains("通訊檔仍未出現")), "{e:?}");
    assert!(fs.removed.borrow().is_empty());
}

fn observe_all() {
    OBSERVE_TICKS.with(|c| c.set(full_observe_ticks()));
}
fn fs_sock_then_log(log: &str) -> FakeFs {
    let fs = FakeFs::default();
    fs.files.borrow_mut().insert(sock_path(Path::new("H"), 1));
    fs.texts.borrow_mut().insert(gui_log(1), log.into());
    fs
}

#[test]
fn 通訊檔先出現_之後才崩潰_log_有那句_走_no_window_並清掉通訊檔和子程序() {
    observe_all();
    let fs = fs_sock_then_log("Failed to create window");
    // 剛開 5；第一次核對還在，第二次已經不在
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), Some(5), None]), ..Default::default() };
    *r.descendants.borrow_mut() = vec![7];
    r.pid_started.borrow_mut().insert(7, vec![Some(6), None]);
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert_eq!(e, SockFail::NoWindow(NO_WINDOW_MSG.to_string()));
    assert_eq!(*r.tree_killed.borrow(), vec![7]);
    assert_eq!(*fs.removed.borrow(), vec![sock_path(Path::new("H"), 1)], "要刪的是這個 GUI 的通訊檔");
}

#[test]
fn 通訊檔先出現_之後退出但_log_沒有那句_回_other_不重開不刪() {
    observe_all();
    let fs = fs_sock_then_log("別的訊息");
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert!(matches!(e, SockFail::Other(_)), "{e:?}");
    assert!(r.tree_killed.borrow().is_empty());
    assert!(fs.removed.borrow().is_empty());
}

#[test]
fn 通訊檔先出現_退出但_log_是這個_gui_之前留下的_回_other() {
    observe_all();
    let fs = fs_sock_then_log("Failed to create window");
    fs.modified.borrow_mut().insert(gui_log(1), 4); // 早於 GUI 建立時間 5
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert!(matches!(e, SockFail::Other(_)), "{e:?}");
    assert!(fs.removed.borrow().is_empty());
}

#[test]
fn 通訊檔出現後活過兩秒才算成功_只等兩秒() {
    observe_all();
    let fs = fs_sock_then_log("Failed to create window");
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5); 12]), ..Default::default() };
    let w = wez(&r, &fs).wait_sock_classified(1).unwrap();
    assert_eq!(w.gui_pid, 1);
    let total: Duration = r.sleeps.borrow().iter().sum();
    assert_eq!(total, Duration::from_secs(2), "只等 2 秒");
    assert!(r.sleeps.borrow().iter().all(|d| *d == Duration::from_millis(200)), "每 0.2 秒核對一次");
    assert!(r.tree_killed.borrow().is_empty());
}

#[test]
fn 通訊檔出現但量不到建立時間_沒法觀察_照舊算成功() {
    observe_all();
    let fs = fs_sock_then_log("Failed to create window");
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![None]), ..Default::default() };
    assert!(wez(&r, &fs).wait_sock_classified(1).is_ok());
    assert!(r.sleeps.borrow().is_empty());
}

fn no_window_fs() -> FakeFs {
    let fs = FakeFs::default();
    fs.texts.borrow_mut().insert(gui_log(1), "Failed to create window".into());
    fs
}

#[test]
fn 建不起視窗_gui_底下留下的子程序先結束_成功才回_no_window() {
    let fs = no_window_fs();
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    *r.descendants.borrow_mut() = vec![7, 8];
    // 7：比 GUI 晚建立、殺得掉；8：建立時間比 GUI 早（編號被重用，不是它的子孫）
    r.pid_started.borrow_mut().insert(7, vec![Some(6), None]);
    r.pid_started.borrow_mut().insert(8, vec![Some(4)]);
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert_eq!(e, SockFail::NoWindow(NO_WINDOW_MSG.to_string()));
    assert_eq!(*r.tree_killed.borrow(), vec![7], "只結束確定是 GUI 底下的；建立時間比 GUI 早的不動");
}

#[test]
fn 建不起視窗_底下的程序結束不了或確認不了_回_other_不重開() {
    // 殺了還在
    let fs = no_window_fs();
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    *r.descendants.borrow_mut() = vec![7];
    r.pid_started.borrow_mut().insert(7, vec![Some(6), Some(6)]);
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert!(matches!(&e, SockFail::Other(m) if m.contains("沒有重開")), "{e:?}");
    assert!(fs.removed.borrow().is_empty());
    // 量不到建立時間：確認不了
    let fs = no_window_fs();
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    *r.descendants.borrow_mut() = vec![7];
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert!(matches!(e, SockFail::Other(_)), "{e:?}");
    assert!(r.tree_killed.borrow().is_empty(), "確認不了的不亂殺");
}

#[test]
fn 舊的_log_不算_修改時間早於_gui_建立時間() {
    let fs = no_window_fs();
    fs.modified.borrow_mut().insert(gui_log(1), 4); // GUI 建立於 5，log 是更早的舊檔（編號被重用）
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    let e = wez(&r, &fs).wait_sock_classified(1).unwrap_err();
    assert!(matches!(&e, SockFail::Other(m) if m.contains("通訊檔仍未出現")), "{e:?}");
    fs.modified.borrow_mut().insert(gui_log(1), 6);
    let r = FakeRunner { spawn_pid: 1, started: RefCell::new(vec![Some(5), None]), ..Default::default() };
    assert!(matches!(wez(&r, &fs).wait_sock_classified(1), Err(SockFail::NoWindow(_))));
}

/// 真的 WezTerm 實測（預設不跑，會在桌面開一個視窗）：
/// ASN_WEZTERM_DIR=<隔離副本資料夾> cargo test --lib wezterm::tests::live -- --ignored --nocapture
/// 開 cmd.exe 視窗 → list → 單行注入加 Enter → get_text 讀回 → 開第二個 pane → 只結束自己記下的視窗程序。
#[test]
#[ignore]
fn live_start_inject_read_and_cleanup() {
    let fs = RealFs;
    let dir = locate(&fs).expect("請設定 ASN_WEZTERM_DIR");
    let tmp = std::env::temp_dir().join(format!("asn-wez-live-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let cfg = tmp.join("wezterm.lua");
    std::fs::write(&cfg, "return {}").unwrap();
    let runner = RealRunner;
    let w = WezTerm::with_default_home(dir, cfg, &runner, &fs);
    let win = w.start(&tmp, &["cmd.exe".to_string()]).expect("啟動");
    let result = (|| -> Result<(), String> {
        std::thread::sleep(Duration::from_millis(1500));
        let panes = w.list(&win.sock)?;
        assert!(!panes.is_empty(), "list 應該有 pane");
        let pid0 = panes[0].pane_id;
        w.send_line_and_enter(
            &win.sock,
            pid0,
            "echo live-ok
第二行",
        )?;
        std::thread::sleep(Duration::from_millis(1200));
        let t = w.get_text(&win.sock, pid0, None)?;
        println!(
            "--- get_text ---
{t}"
        );
        assert!(t.contains("live-ok"), "讀回應該含 live-ok：{t}");
        let p2 = w.spawn(&win.sock, &tmp, &["cmd.exe".to_string()])?;
        assert!(p2 != pid0, "新 pane 編號應不同");
        Ok(())
    })();
    // 只結束自己啟動並記下的視窗程序（含它帶起的子行程樹）
    let stopped = w.stop(&win); // 真的走 stop：核對建立時間後才結束
    println!("stop 結果：{stopped:?}");
    let _ = stopped;
    let _ = std::fs::remove_dir_all(&tmp);
    result.expect("實測失敗");
}
