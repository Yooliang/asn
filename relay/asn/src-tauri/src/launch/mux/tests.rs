use super::*;
use std::cell::{Cell, RefCell};

/// 假的執行器：`alive_after`＝第幾次試連開始連得上（None＝永遠連不上）；記下每條指令與環境
struct Fake {
    calls: RefCell<Vec<(String, Vec<String>, BTreeMap<String, String>)>>,
    tries: Cell<usize>,
    alive_after: Cell<Option<usize>>,
    /// 起了 mux 之後才連得上
    alive_once_started: bool,
    started: RefCell<Vec<u32>>,
    killed: RefCell<Vec<u32>>,
    birth: RefCell<BTreeMap<u32, u64>>,
    list_json: String,
    /// 起完之後查不到建立時間
    no_birth: bool,
    /// 起完之後這個編號被別的程式拿走（第二次查建立時間就變了）
    reborn: bool,
    birth_queries: Cell<usize>,
    exe: RefCell<BTreeMap<u32, PathBuf>>,
    /// 拿鎖時（鎖會查 ASN 自己的建立時間）才出現的檔：開窗的一方剛好在這之前逾時
    appears_at_lock: RefCell<Option<PathBuf>>,
    /// 真＝kill_tree 之後程序還活著（模擬 taskkill 啟動失敗，#596）；預設假＝結束之後查不到建立時間
    survive_kill: Cell<bool>,
    /// 已經結束、但還有人握著 handle 所以建立時間照樣查得到的程序（#1818）
    exited: RefCell<Vec<u32>>,
    /// 心跳檔：spawn 時先記下「這時檔案在不在」，再當作新 mux 寫出檔案（#1897）
    hb_file: RefCell<Option<PathBuf>>,
    hb_before_spawn: RefCell<Vec<bool>>,
    /// 卡死處置（#1897 ④）：mux 底下的子孫編號（建立時間記在 birth）；kill_tree 時一起消失，`stay` 裡的除外
    kids: RefCell<Vec<u32>>,
    stay: RefCell<Vec<u32>>,
    /// kill_tree 時順手做的事（例如把 pid 檔換成新 mux）
    on_kill: RefCell<Option<Box<dyn Fn()>>>,
    /// ASN 自己的祖先（self_ancestors 回的）
    anc: RefCell<Vec<u32>>,
    /// 真＝cli 跑不起來（缺檔、被擋）；`run_err`＝cli 回別的錯（例如逾時）
    cannot_run: Cell<bool>,
    run_err: RefCell<Option<String>>,
    /// 每次下 cli 時順手做的事（模擬連線測試那 10 秒裡，世界變了）
    on_run: RefCell<Option<Box<dyn Fn(&Fake)>>>,
    /// 程序表：None＝照預設（可信）；Some(None)＝讀取失敗；Some(Some(list))＝讀到這些程序編號
    table: RefCell<Option<Option<Vec<u32>>>>,
}
impl Fake {
    fn new() -> Self {
        Fake { calls: RefCell::new(vec![]), tries: Cell::new(0), alive_after: Cell::new(None), alive_once_started: true, started: RefCell::new(vec![]), killed: RefCell::new(vec![]), birth: RefCell::new(BTreeMap::new()), list_json: "[]".into(), no_birth: false, reborn: false, birth_queries: Cell::new(0), exe: RefCell::new(BTreeMap::new()), appears_at_lock: RefCell::new(None), survive_kill: Cell::new(false), exited: RefCell::new(vec![]), hb_file: RefCell::new(None), hb_before_spawn: RefCell::new(vec![]), kids: RefCell::new(vec![]), stay: RefCell::new(vec![]), on_kill: RefCell::new(None), anc: RefCell::new(vec![]), cannot_run: Cell::new(false), run_err: RefCell::new(None), on_run: RefCell::new(None), table: RefCell::new(None) }
    }
    fn cli_calls(&self) -> Vec<Vec<String>> {
        self.calls.borrow().iter().filter(|c| c.0.ends_with("wezterm.exe")).map(|c| c.1.clone()).collect()
    }
}
impl Runner for Fake {
    fn run(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>, _t: Duration) -> Result<RunOutput, String> {
        self.calls.borrow_mut().push((program.to_string_lossy().into(), args.to_vec(), env.clone()));
        if let Some(f) = self.on_run.borrow().as_ref() {
            f(self);
        }
        if self.cannot_run.get() {
            return Err(format!("{} {}：拒絕存取", crate::launch::wezterm::CANNOT_RUN, program.display()));
        }
        if let Some(e) = self.run_err.borrow().clone() {
            return Err(e);
        }
        let n = self.tries.get();
        self.tries.set(n + 1);
        let up = self.alive_after.get().is_some_and(|k| n >= k) || (self.alive_once_started && !self.started.borrow().is_empty());
        Ok(RunOutput { success: up, stdout: if up { self.list_json.clone() } else { String::new() }, stderr: String::new(), code: None })
    }
    fn spawn(&self, _p: &Path, _a: &[String], _e: &BTreeMap<String, String>) -> Result<u32, String> {
        unreachable!("mux 一律用 spawn_detached 起")
    }
    fn spawn_detached(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {
        self.calls.borrow_mut().push((program.to_string_lossy().into(), args.to_vec(), env.clone()));
        if let Some(f) = self.hb_file.borrow().as_ref() {
            self.hb_before_spawn.borrow_mut().push(f.exists());
            std::fs::write(f, "{}").unwrap();
        }
        let pid = 4000 + self.started.borrow().len() as u32;
        self.started.borrow_mut().push(pid);
        if !self.no_birth {
            self.birth.borrow_mut().insert(pid, 777);
        }
        Ok(pid)
    }
    fn kill_tree(&self, pid: u32) {
        self.killed.borrow_mut().push(pid);
        if let Some(f) = self.on_kill.borrow().as_ref() {
            f();
        }
        if !self.survive_kill.get() {
            self.birth.borrow_mut().remove(&pid);
            for k in self.kids.borrow().iter().filter(|k| !self.stay.borrow().contains(k)) {
                self.birth.borrow_mut().remove(k);
            }
        }
    }
    fn descendants_of(&self, _pid: u32) -> Vec<u32> {
        self.kids.borrow().clone()
    }
    fn check_process_table(&self, mux: u32) -> Result<(), String> {
        match self.table.borrow().as_ref() {
            None => Ok(()),
            Some(t) => crate::launch::wezterm::table_check(t.as_deref(), std::process::id(), mux),
        }
    }
    fn self_ancestors(&self) -> Vec<u32> {
        let mut v = vec![std::process::id()];
        v.extend(self.anc.borrow().iter().copied());
        v
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        if pid == std::process::id() {
            if let Some(f) = self.appears_at_lock.borrow_mut().take() {
                std::fs::write(f, "").unwrap();
            }
        }
        // 只數剛起的那些編號被查的次數（啟動鎖也會查 ASN 自己的編號，不算）
        if self.started.borrow().contains(&pid) {
            let n = self.birth_queries.get();
            self.birth_queries.set(n + 1);
            if self.reborn && n > 0 {
                return Some(888);
            }
        }
        self.birth.borrow().get(&pid).copied()
    }
    fn sleep(&self, _d: Duration) {}
    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        self.exe.borrow().get(&pid).cloned()
    }
    fn alive(&self, pid: u32) -> bool {
        !self.exited.borrow().contains(&pid)
    }
}

fn base() -> BTreeMap<String, String> {
    [("PATH".to_string(), "C:\\bin".to_string())].into_iter().collect()
}
fn mux<'a>(r: &'a Fake, d: &Path) -> Mux<'a> {
    Mux { runner: r, cli: PathBuf::from("W\\wezterm.exe"), server: PathBuf::from(SERVER), paths: paths(d).unwrap(), base_env: base() }
}

#[test]
fn socket_放短路徑_太長就拒絕() {
    let base = Path::new(r"C:\Users\u\AppData\Local");
    let p = paths(base).unwrap();
    assert_eq!(p.sock, base.join("ASN").join("m").join("sock"), "跟平台無關的寫法（CI 在 Linux 上跑）");
    assert!(p.sock.as_os_str().len() < SOCK_MAX);
    let long = format!(r"C:\Users\{}\AppData\Local", "x".repeat(80));
    let e = paths(Path::new(&long)).unwrap_err();
    assert!(e.contains("路徑太長"), "{e}");
    assert!(SOCK_MAX <= 108, "AF_UNIX 的 sun_path 上限");
}

#[test]
fn 每條_cli_都帶_no_auto_start_與_socket() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    r.alive_after.set(Some(0));
    let m = mux(&r, d.path());
    assert!(m.alive());
    m.pane_count().unwrap();
    m.ensure().unwrap();
    let calls = r.calls.borrow();
    assert!(!calls.is_empty());
    for (prog, args, env) in calls.iter() {
        assert!(prog.ends_with("wezterm.exe"));
        assert_eq!(&args[..2], ["cli", "--no-auto-start"], "{args:?}");
        assert_eq!(env.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(m.paths.sock.to_string_lossy().as_ref()));
        assert_eq!(env.get("PATH").map(String::as_str), Some("C:\\bin"), "其餘只有白名單");
        assert_eq!(env.len(), 2);
    }
}

#[test]
fn 連得上就沿用_不起新的() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    r.alive_after.set(Some(0));
    assert_eq!(mux(&r, d.path()).ensure(), Ok(Ensure::Reused));
    assert!(r.started.borrow().is_empty());
}

/// #2424 H1／X1：排隊等不到位子（指令沒送出）不是「連不上」：不起新服務、不殺剛起的服務，也不長時間空等
#[test]
fn t2424_ensure_指令沒送出_不誤報_不起新的_不殺() {
    let busy = format!("{}，排隊 20 秒仍輪不到，這次沒有送出", crate::launch::cli_gate::QUEUE_TIMEOUT);
    // 一開始就排不到
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    *r.run_err.borrow_mut() = Some(busy.clone());
    let e = mux(&r, d.path()).ensure().unwrap_err();
    assert!(e.contains("暫時忙碌"), "{e}");
    assert!(r.started.borrow().is_empty() && r.killed.borrow().is_empty(), "沒測成不能起新的、不能殺");
    // 記錄的服務還在起、一直排不到：回錯，試連次數有上限（不是每次都等滿），不起新的、不殺
    let mut r2 = Fake::new();
    r2.alive_once_started = false;
    let m2 = mux(&r2, d.path());
    std::fs::create_dir_all(&m2.paths.dir).unwrap();
    std::fs::write(&m2.paths.pid, "3000 555").unwrap();
    r2.birth.borrow_mut().insert(3000, 555);
    r2.on_run.replace(Some(Box::new({
        let busy = busy.clone();
        move |f: &Fake| {
            // 第一次（ensure 開頭、拿鎖後）正常答「連不上」，之後一律排不到
            if f.calls.borrow().len() > 2 {
                *f.run_err.borrow_mut() = Some(busy.clone());
            }
        }
    })));
    let e2 = m2.ensure().unwrap_err();
    assert!(e2.contains("暫時忙碌"), "{e2}");
    assert!(r2.cli_calls().len() <= 2 + super::UNSURE_MAX as usize, "沒測成的試連次數要有上限：{}", r2.cli_calls().len());
    assert!(r2.started.borrow().is_empty() && r2.killed.borrow().is_empty());
    // 剛起好的服務、等連線時一直排不到：不結束它，記錄留著
    let mut r3 = Fake::new();
    r3.alive_once_started = false;
    let m3 = mux(&r3, d.path());
    std::fs::remove_file(&m3.paths.pid).ok();
    r3.on_run.replace(Some(Box::new({
        let busy = busy.clone();
        move |f: &Fake| {
            if !f.started.borrow().is_empty() {
                *f.run_err.borrow_mut() = Some(busy.clone());
            }
        }
    })));
    let e3 = m3.ensure().unwrap_err();
    assert!(e3.contains("暫時忙碌"), "{e3}");
    assert!(r3.killed.borrow().is_empty(), "不能因為沒測成就結束剛起的服務");
    assert!(m3.paths.pid.exists(), "記錄留著，下次可以接手");
}

#[test]
fn 連不上才起_用脫離方式_窗格_0_立刻結束_設定檔只設_socket() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }));
    let calls = r.calls.borrow();
    let (prog, args, env) = calls.iter().find(|c| c.0.ends_with(MUX_EXE)).unwrap();
    assert!(prog.ends_with(MUX_EXE));
    assert_eq!(args[0], "--config-file");
    #[cfg(windows)]
    assert_eq!(&args[2..], ["--", "cmd.exe", "/c", "exit"], "窗格 0 不常駐");
    #[cfg(not(windows))]
    assert_eq!(&args[2..], ["--", "/bin/sh", "-c", "exit 0"], "窗格 0 不常駐");
    assert_eq!(env, &server_env(&base(), &m.paths.dir), "mux 的環境只有白名單加心跳檔位置");
    let cfg = std::fs::read_to_string(&m.paths.config).unwrap();
    assert!(cfg.contains(&format!("socket_path = [[{}]]", m.paths.sock.display())), "{cfg}");
    assert_eq!(std::fs::read_to_string(&m.paths.pid).unwrap(), "4000 777");
    assert!(!m.paths.lock.exists(), "啟動鎖用完就刪");
}

#[test]
fn pid_檔記的_mux_還在起_就等它_絕不起第二個() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.alive_once_started = false;
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(&m.paths.pid, "3000 555").unwrap();
    r.birth.borrow_mut().insert(3000, 555);
    r.alive_after.set(Some(3)); // 第三次試連才連得上
    assert_eq!(m.ensure(), Ok(Ensure::Reused));
    assert!(r.started.borrow().is_empty(), "不起第二個");
    // 那個一直連不上：回錯誤，也不起第二個、不殺它
    let mut r2 = Fake::new();
    r2.alive_once_started = false;
    let m2 = mux(&r2, d.path());
    r2.birth.borrow_mut().insert(3000, 555);
    assert!(m2.ensure().is_err());
    assert!(r2.started.borrow().is_empty() && r2.killed.borrow().is_empty());
}

#[test]
fn pid_檔的程式編號被回收_建立時間對不上_當作沒有在跑() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(&m.paths.pid, "3000 555").unwrap();
    r.birth.borrow_mut().insert(3000, 999);
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }));
    assert!(r.killed.borrow().is_empty(), "不殺編號被回收後的別人");
    assert_eq!(m.stop(), Ok(()));
    assert_eq!(*r.killed.borrow(), vec![4000]);
}

#[test]
fn 拿到鎖之後再試連一次_別的_ASN_剛起好就沿用() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    r.alive_after.set(Some(1)); // 第一次連不上，拿到鎖後第二次連得上
    assert_eq!(mux(&r, d.path()).ensure(), Ok(Ensure::Reused));
    assert!(r.started.borrow().is_empty());
}

#[test]
fn 起了卻一直連不上_只清自己剛起的那一個() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.alive_once_started = false;
    let m = mux(&r, d.path());
    assert!(m.ensure().unwrap_err().contains("起不來"));
    assert_eq!(*r.killed.borrow(), vec![4000]);
    assert!(!m.paths.pid.exists());
}

#[test]
fn 別的_ASN_拿著啟動鎖_等它_過期的鎖會清掉() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(&m.paths.lock, "").unwrap();
    // 新的鎖：等到上限就放棄，不起任何東西
    assert!(m.ensure().unwrap_err().contains("另一個 ASN 正在啟動"));
    assert!(r.started.borrow().is_empty());
    let old = std::time::SystemTime::now() - Duration::from_secs(120);
    let f = std::fs::File::options().write(true).open(&m.paths.lock).unwrap();
    f.set_modified(old).unwrap();
    drop(f);
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }), "過期的鎖當作上一個 ASN 起到一半當掉");
}

#[test]
fn 停之前數得出有幾個窗格_停只停_pid_檔記的那一個() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    // 窗格 0（workspace default，Hold 留著的畫面）不算夥伴
    r.list_json = r#"[{"pane_id":0,"workspace":"default"},{"pane_id":1,"workspace":"asn-1"},{"pane_id":2,"workspace":"asn-2"}]"#.into();
    r.alive_after.set(Some(0));
    let m = mux(&r, d.path());
    assert_eq!(m.pane_count(), Ok(2));
    assert_eq!(m.stop(), Err(super::super::mux_restart::STOP_NOT_RUNNING.to_string()), "沒有 pid 檔：不是 ASN 起的就不停；字樣固定，重啟靠它分辨「已經沒有服務」");
    assert!(r.killed.borrow().is_empty());
    assert!(stopped_mark(&m.paths.dir).is_none(), "根本沒停就不留記號");
}

#[test]
fn lua_長字串避開收尾記號() {
    assert_eq!(config_text(Path::new(r"C:\a\sock")).lines().nth(1).unwrap(), r#"return { automatically_reload_config = false, exit_behavior = "Hold", exit_behavior_messaging = "None", scrollback_lines = 3500, unix_domains = { { name = 'asn', socket_path = [[C:\a\sock]], no_serve_automatically = true } } }"#, "看畫面的 GUI 連不上時不能自己起 mux");
    let t = config_text(Path::new(r"C:\a]]b\sock"));
    assert!(t.contains(r"[=[C:\a]]b\sock]=]"), "{t}");
}

#[test]
fn 設定檔關掉自動重讀_心跳檔與連線檔變動不觸發重讀() {
    let t = config_text(Path::new(r"C:\a\sock"));
    assert!(t.contains("automatically_reload_config = false"), "設定檔所在資料夾的心跳檔、連線檔一變動就會觸發重讀並留下控制代碼（#2427）：{t}");
}

#[test]
fn 只清更新留下的舊檔_而且只在_wezterm_資料夾這一層() {
    let d = tempfile::tempdir().unwrap();
    let w = d.path();
    for f in ["wezterm-mux-server.exe.old", "conpty.dll.old3", "wezterm-mux-server.exe", "notes.old", "conpty.dll.oldx"] {
        std::fs::write(w.join(f), "x").unwrap();
    }
    std::fs::create_dir_all(w.join("sub")).unwrap();
    std::fs::write(w.join("sub").join("conpty.dll.old"), "x").unwrap();
    assert_eq!(clean_old(w, &["wezterm-mux-server.exe", "conpty.dll"]), 2);
    let left: Vec<String> = std::fs::read_dir(w).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    for keep in ["wezterm-mux-server.exe", "notes.old", "conpty.dll.oldx", "sub"] {
        assert!(left.contains(&keep.to_string()), "{keep} 要留著：{left:?}");
    }
    assert!(w.join("sub").join("conpty.dll.old").exists());
}

#[test]
fn 守門_脫離啟動的旗標_不繼承控制代碼_不帶_socket_進白名單() {
    let src = crate::settings::src_scan::module_source("launch/wezterm.rs").replace("\r\n", "\n");
    let det = &src[src.find("    fn spawn_detached(&self, program: &Path, args: &[String], env: &BTreeMap<String, String>) -> Result<u32, String> {\n        const").unwrap()..];
    assert!(det.contains("BREAKAWAY_FROM_JOB: u32 = 0x0100_0000") && det.contains("NEW_PROCESS_GROUP: u32 = 0x0000_0200"));
    let cp = &src[src.find("fn create_detached(").unwrap()..];
    assert!(cp.contains("0, // 不繼承控制代碼"), "std 的 Command 一律繼承控制代碼，mux 會一直握著 ASN 的輸出管道");
    assert!(cp.contains("CREATE_UNICODE_ENVIRONMENT") && cp.contains("env_block(env)"), "環境只有給的那些");
    let cfg = include_str!("../config.rs");
    assert!(!cfg.contains("WEZTERM_UNIX_SOCKET"), "socket 位置不進窗格白名單（接受的風險見 mux.rs 檔頭）");
}

/// 實測（要真的 WezTerm，預設不跑）：`ASN_MUX_REAL=<含 wezterm-mux-server.exe 的資料夾>` 才跑。
/// 從一個中介程序脫離啟動 mux、讓中介程序結束，mux 還在；最後只停自己起的那一個
#[test]
#[ignore]
fn 實測_起_mux_的程序結束後_mux_還在() {
    let Some(w) = std::env::var_os("ASN_MUX_REAL").map(PathBuf::from) else { return };
    let d = tempfile::tempdir().unwrap();
    let r = super::super::wezterm::RealRunner;
    let m = Mux { runner: &r, cli: w.join("wezterm.exe"), server: w.join(MUX_EXE), paths: paths(d.path()).unwrap(), base_env: super::super::config::child_env().into_iter().collect() };
    let Ensure::Started { pid } = m.ensure().unwrap() else { panic!("暫存資料夾裡不該已經有 mux") };
    assert_eq!(m.pane_count().unwrap(), 0, "窗格 0 已經結束");
    assert!(m.alive(), "窗格 0 結束後 mux 還活著");
    if let Some(f) = std::env::var_os("ASN_MUX_LEAVE") {
        // 留著讓外面在這個測試程序結束後確認 mux 還在（等於 ASN 結束），外面確認完照這個編號自己停
        std::fs::write(f, format!("{pid} {}", m.paths.dir.display())).unwrap();
        std::mem::forget(d);
        return;
    }
    m.stop().unwrap();
    std::thread::sleep(Duration::from_secs(1));
    assert!(!crate::heartbeat::pid_alive(pid));
}

#[cfg(windows)]
#[test]
fn 命令列引號_用_Windows_自己的拆法拆回來一字不差() {
    use super::super::wezterm::quote_arg;
    use windows_sys::Win32::UI::Shell::CommandLineToArgvW;
    let samples = ["plain", "", "有 空白", r#"a"b"#, r"C:\dir with space\", r"C:\x\", r#"x\"y"#, "a & b", "%PATH%", "^caret|pipe<>", r#"\\"\\"#, "tab\there"];
    let line = std::iter::once("prog.exe".to_string()).chain(samples.iter().map(|s| quote_arg(s))).collect::<Vec<_>>().join(" ");
    let w: Vec<u16> = line.encode_utf16().chain(std::iter::once(0)).collect();
    let mut n = 0i32;
    let back: Vec<String> = unsafe {
        let p = CommandLineToArgvW(w.as_ptr(), &mut n);
        assert!(!p.is_null());
        let v = (0..n as usize)
            .map(|i| {
                let s = *p.add(i);
                let len = (0..).take_while(|&k| *s.add(k) != 0).count();
                String::from_utf16_lossy(std::slice::from_raw_parts(s, len))
            })
            .collect();
        windows_sys::Win32::Foundation::LocalFree(p as _);
        v
    };
    assert_eq!(&back[1..], samples.map(String::from).as_slice(), "{line}");
}

#[test]
fn 環境區塊_只有給的變數_兩個零收尾() {
    use super::super::wezterm::env_block;
    let e: BTreeMap<String, String> = [("A".to_string(), "1".to_string()), ("B".to_string(), "x y".to_string())].into_iter().collect();
    let b = env_block(&e);
    assert_eq!(String::from_utf16_lossy(&b), "A=1\0B=x y\0\0");
    assert_eq!(env_block(&BTreeMap::new()), vec![0, 0]);
}

#[test]
fn 起了卻連不上_編號已被別的程式拿走就不殺() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.alive_once_started = false;
    r.reborn = true;
    assert!(mux(&r, d.path()).ensure().is_err());
    assert!(r.killed.borrow().is_empty(), "建立時間對不上：不是剛才起的那一個");
}

#[test]
fn 起了卻查不到建立時間_結束它並回錯_不留孤兒() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.no_birth = true;
    let m = mux(&r, d.path());
    assert!(m.ensure().unwrap_err().contains("查不到它的建立時間"));
    assert_eq!(*r.killed.borrow(), vec![4000], "用剛拿到的編號結束它");
    assert!(!m.paths.pid.exists());
}

#[test]
fn 啟動鎖_寫鎖的程序不在了才算過期_還在就等() {
    // 寫鎖的程序（3100）不在了：清掉鎖、照常起
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(&m.paths.lock, "3100 123").unwrap();
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }));
    assert!(!m.paths.lock.exists() && !m.paths.dir.join(format!("start.lock.stale.{}", std::process::id())).exists(), "暫存名也清掉");
    // 寫鎖的程序（3200）還在：就算檔案很舊也等，等不到就放棄，不起任何東西、不動別人的鎖
    let d2 = tempfile::tempdir().unwrap();
    let r2 = Fake::new();
    r2.birth.borrow_mut().insert(3200, 456);
    let m2 = mux(&r2, d2.path());
    std::fs::create_dir_all(&m2.paths.dir).unwrap();
    std::fs::write(&m2.paths.lock, "3200 456").unwrap();
    let f = std::fs::File::options().write(true).open(&m2.paths.lock).unwrap();
    f.set_modified(std::time::SystemTime::now() - Duration::from_secs(3600)).unwrap();
    drop(f);
    assert!(m2.ensure().unwrap_err().contains("另一個 ASN 正在啟動"));
    assert!(r2.started.borrow().is_empty());
    assert_eq!(std::fs::read_to_string(&m2.paths.lock).unwrap(), "3200 456");
}

#[test]
fn 啟動鎖_判過期只看寫鎖的程序_內容還沒寫好的新鎖不算過期() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("start.lock");
    let r = Fake::new();
    r.birth.borrow_mut().insert(3300, 789);
    std::fs::write(&p, "3300 789").unwrap();
    assert!(!lock_stale(&p, "3300 789", &r), "主人還活著就不算過期");
    assert!(lock_stale(&p, "3100 123", &r), "主人不在了");
    assert!(lock_stale(&p, "3300 788", &r), "編號被回收（建立時間不同）也算不在");
    std::fs::write(&p, "").unwrap();
    assert!(!lock_stale(&p, "", &r), "剛建、內容還沒寫好的鎖不算過期");
}

#[test]
fn 守門_清過期的鎖先改名再核對內容_不直接刪() {
    // 啟動鎖搬到 mux/lock.rs 了（只搬不改）
    let src = include_str!("lock.rs").replace("\r\n", "\n");
    let body = &src[src.find("fn acquire(p: &Path, r: &dyn Runner)").unwrap()..src.find("fn lock_stale(").unwrap()];
    assert!(!body.contains("remove_file(p)"), "不能直接刪鎖檔（會刪到別人剛建的新鎖）");
    assert!(body.contains("std::fs::rename(p, &tmp)") && body.contains("== seen"));
}

#[test]
fn 登錄檔撞名與金鑰類名字_只看名字_不分大小寫() {
    let names: Vec<String> = ["Path", "asn_pi_name", "ASN_RELAY_KEY", "claude_code_x", "No_Color", "CLAUDE_CONFIG_DIR", "Temp", "irori_relay_anon_key"].iter().map(|s| s.to_string()).collect();
    let pane: BTreeMap<String, String> = [("PATH".to_string(), "x".to_string()), ("ASN_PI_NAME".to_string(), "小皮".to_string()), ("CLAUDE_CONFIG_DIR".to_string(), "D:/c".to_string())].into();
    let (collide, secret) = registry_conflicts(&names, &pane);
    assert_eq!(collide, ["Path", "asn_pi_name", "CLAUDE_CONFIG_DIR"], "窗格也要設的名字：登錄檔的值會蓋過去");
    assert_eq!(secret, ["ASN_RELAY_KEY", "claude_code_x", "No_Color", "irori_relay_anon_key"], "child_env 會濾掉的名字；CLAUDE_CONFIG_DIR 是例外");
    assert_eq!(registry_conflicts(&[], &pane), (vec![], vec![]));
}

#[test]
fn 讀登錄檔使用者變數名字_不當掉_名字裡沒有等號() {
    // 只驗不 panic、回的是名字（這台電腦的 HKCU\Environment 是什麼不管）；非 Windows 為空
    let n = user_env_names();
    assert!(n.iter().all(|s| !s.is_empty() && !s.contains('=')), "{n:?}");
}

#[test]
fn 撞名只看窗格自己的變數_跟共用白名單一樣的和_path_不算() {
    let base: BTreeMap<String, String> = [("PATH".to_string(), "C:/bin".to_string()), ("USERPROFILE".to_string(), "C:/u".to_string())].into();
    let mut pane = base.clone();
    pane.insert("ASN_PI_NAME".into(), "小皮".into());
    pane.insert("PATH".into(), "D:/extra;C:/bin".into());
    let names: Vec<String> = ["Path", "asn_pi_name", "UserProfile", "Temp"].iter().map(|s| s.to_string()).collect();
    assert_eq!(pane_collisions(&names, &pane, &base), ["asn_pi_name"], "PATH 不算；跟白名單一樣的 USERPROFILE 不是這個窗格自己的");
    assert!(pane_collisions(&names, &base, &base).is_empty(), "沒有逐窗格的變數就不會撞");
    assert!(pane_collisions(&[], &pane, &base).is_empty());
}

#[test]
fn 金鑰類變數的提示_只列名字_最多五個() {
    assert_eq!(secret_notice(&[]), None);
    assert_eq!(secret_notice(&["Path".to_string(), "Temp".to_string()]), None, "一般變數不提示");
    let one = secret_notice(&["Path".to_string(), "ASN_RELAY_KEY".to_string()]).unwrap();
    assert_eq!(one, "使用者環境變數裡有 ASN 不傳給夥伴的變數（ASN_RELAY_KEY）。Claude 夥伴不會收到；經 pi 開的夥伴目前還會收到，建議移到別處");
    assert!(!one.contains("Path"));
    let two = secret_notice(&["ASN_RELAY_KEY".to_string(), "claude_code_x".to_string()]).unwrap();
    assert!(two.contains("（ASN_RELAY_KEY、claude_code_x）"), "{two}");
    let many: Vec<String> = (0..8).map(|i| format!("CLAUDE_X{i}")).collect();
    let n = secret_notice(&many).unwrap();
    assert!(n.contains("CLAUDE_X4、…）") && !n.contains("CLAUDE_X5"), "{n}");
}

#[test]
fn 起好之後關掉_hold_留著的窗格_0() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    assert_eq!(mux(&r, d.path()).ensure(), Ok(Ensure::Started { pid: 4000 }));
    let kills: Vec<_> = r.cli_calls().into_iter().filter(|a| a.iter().any(|x| x == "kill-pane")).collect();
    assert_eq!(kills, vec![vec!["cli", "--no-auto-start", "kill-pane", "--pane-id", "0"].into_iter().map(String::from).collect::<Vec<_>>()]);
    // 沿用既有的 mux：不關任何窗格
    let r2 = Fake::new();
    r2.alive_after.set(Some(0));
    assert_eq!(mux(&r2, d.path()).ensure(), Ok(Ensure::Reused));
    assert!(r2.cli_calls().iter().all(|a| !a.iter().any(|x| x == "kill-pane")));
}

// ---- 收空的 mux（設計 11.2-7）

const MUX_PID: u32 = 7000;
#[cfg(windows)]
const SERVER: &str = "W\\wezterm-mux-server.exe";
#[cfg(not(windows))]
const SERVER: &str = "W\\wezterm-mux-server";

/// 一個「pid 檔記得到、建立時間與路徑都對得上」的 mux，清單回 `list_json`
fn empty_rig(list_json: &str) -> (tempfile::TempDir, Fake) {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.list_json = list_json.to_string();
    r.alive_after.set(Some(0));
    r.birth.borrow_mut().insert(MUX_PID, 555);
    r.exe.borrow_mut().insert(MUX_PID, PathBuf::from(SERVER));
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(&m.paths.pid, format!("{MUX_PID} 555")).unwrap();
    (d, r)
}

#[test]
fn 收空_mux_沒有夥伴就停_pid_檔清掉() {
    let (d, r) = empty_rig(r#"[{"pane_id":0,"workspace":"default"}]"#);
    let m = mux(&r, d.path());
    assert!(m.stop_if_empty("測試"));
    assert_eq!(*r.killed.borrow(), vec![MUX_PID]);
    assert!(!m.paths.pid.exists());
    assert!(!m.paths.open_lock.exists(), "鎖要放掉");
}

#[test]
fn 收空_mux_空清單也算沒有夥伴_路徑大小寫不同也算同一個() {
    let (d, r) = empty_rig("[]");
    r.exe.borrow_mut().insert(MUX_PID, PathBuf::from(SERVER.to_uppercase()));
    assert!(mux(&r, d.path()).stop_if_empty("測試"));
}

#[test]
fn 收空_mux_還有夥伴_不停() {
    let (d, r) = empty_rig(r#"[{"pane_id":0,"workspace":"default"},{"pane_id":3,"workspace":"asn-3"}]"#);
    assert!(!mux(&r, d.path()).stop_if_empty("測試"));
    assert!(r.killed.borrow().is_empty());
    assert!(mux(&r, d.path()).paths.pid.exists());
}

#[test]
fn 收空_mux_清單讀不懂一律不停() {
    for bad in ["看不懂", "{}", "null", "3", r#"[{"workspace":"default"}]"#, r#"[{"pane_id":"0"}]"#, r#"[{"pane_id":0},{"workspace":"asn-1"}]"#] {
        let (d, r) = empty_rig(bad);
        assert!(!mux(&r, d.path()).stop_if_empty("測試"), "{bad}");
        assert!(r.killed.borrow().is_empty(), "{bad}");
    }
}

#[test]
fn 收空_mux_連不上或逾時不停() {
    let (d, mut r) = empty_rig("[]");
    r.alive_after.set(None);
    r.alive_once_started = false;
    assert!(!mux(&r, d.path()).stop_if_empty("測試"));
    assert!(r.killed.borrow().is_empty());
}

#[test]
fn 收空_mux_只問一次清單_不重試_也不起新的() {
    let (d, mut r) = empty_rig("[]");
    r.alive_after.set(None);
    r.alive_once_started = false;
    assert!(!mux(&r, d.path()).stop_if_empty("測試"));
    assert_eq!(r.cli_calls().len(), 1, "只查一次");
    assert_eq!(&r.cli_calls()[0][..2], ["cli", "--no-auto-start"]);
    assert!(r.started.borrow().is_empty(), "不會起新的 mux");
}

#[test]
fn 收空_mux_pid_檔沒有或建立時間不符_不下_cli_不停() {
    let (d, r) = empty_rig("[]");
    let m = mux(&r, d.path());
    std::fs::remove_file(&m.paths.pid).unwrap();
    assert!(!m.stop_if_empty("測試"));

    let (d2, r2) = empty_rig("[]");
    let m2 = mux(&r2, d2.path());
    std::fs::write(&m2.paths.pid, format!("{MUX_PID} 999")).unwrap();
    assert!(!m2.stop_if_empty("測試"), "編號被回收：建立時間對不上");
    assert!(r.killed.borrow().is_empty() && r2.killed.borrow().is_empty());
    assert!(r.cli_calls().is_empty() && r2.cli_calls().is_empty());
}

#[test]
fn 收空_mux_路徑對不上或查不到_不下_cli_不停() {
    let (d, r) = empty_rig("[]");
    r.exe.borrow_mut().insert(MUX_PID, PathBuf::from("X\\wezterm-mux-server.exe"));
    assert!(!mux(&r, d.path()).stop_if_empty("測試"), "同名但在別的資料夾");
    let (d2, r2) = empty_rig("[]");
    r2.exe.borrow_mut().clear();
    assert!(!mux(&r2, d2.path()).stop_if_empty("測試"), "查不到路徑");
    assert!(r.killed.borrow().is_empty() && r2.killed.borrow().is_empty());
    assert!(r.cli_calls().is_empty() && r2.cli_calls().is_empty());
}

#[test]
fn 收空_mux_有人正在開窗格就不停_不等鎖() {
    let (d, r) = empty_rig("[]");
    r.birth.borrow_mut().insert(std::process::id(), 1);   // 鎖的主人（這個程序）還活著，鎖才不算過期
    let m = mux(&r, d.path());
    let guard = m.open_lock().unwrap();
    assert!(!m.stop_if_empty("測試"));
    assert!(r.killed.borrow().is_empty());
    assert!(r.cli_calls().is_empty(), "拿不到鎖就不查");
    drop(guard);
    assert!(m.stop_if_empty("測試"), "開完就收得掉");
}

#[test]
fn 收空_mux_多個實例只動自己資料夾記的那個() {
    let (d, r) = empty_rig("[]");
    let other = tempfile::tempdir().unwrap();
    let m2 = mux(&r, other.path());
    std::fs::create_dir_all(&m2.paths.dir).unwrap();
    std::fs::write(&m2.paths.pid, "7001 556").unwrap();
    r.birth.borrow_mut().insert(7001, 556);
    r.exe.borrow_mut().insert(7001, PathBuf::from(SERVER));
    assert!(mux(&r, d.path()).stop_if_empty("測試"));
    assert_eq!(*r.killed.borrow(), vec![MUX_PID], "另一個資料夾的 mux 不動");
    assert!(m2.paths.pid.exists());
}

#[test]
fn 收空_mux_停的時候留紀錄_沒停不留() {
    let (d, r) = empty_rig("[]");
    let m = mux(&r, d.path());
    assert!(m.stop_if_empty("測試原因"));
    let log = std::fs::read_to_string(m.paths.dir.join("mux.log")).unwrap();
    assert!(log.contains("測試原因") && log.contains(&MUX_PID.to_string()), "{log}");

    let (d2, r2) = empty_rig(r#"[{"pane_id":1,"workspace":"asn-1"}]"#);
    let m2 = mux(&r2, d2.path());
    assert!(!m2.stop_if_empty("測試原因"));
    assert!(!m2.paths.dir.join("mux.log").exists());
}

#[test]
fn 紀錄檔太大只留後半_不會切壞中文() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("mux.log");
    std::fs::write(&p, "終端服務".repeat(10_000)).unwrap();
    note(d.path(), "最新一行");
    let t = std::fs::read_to_string(&p).unwrap();
    assert!(t.len() < 40 * 1024 && t.ends_with("最新一行\n"), "{}", t.len());
}

#[test]
fn 工作群組_只有不准脫離又關閉時結束成員才會帶走_mux() {
    use JobRisk::*;
    assert_eq!(job_risk(Some(false), None), Safe);
    assert_eq!(job_risk(Some(true), Some(0x2000)), TakesMuxDown, "實測會帶走");
    assert_eq!(job_risk(Some(true), Some(0x2000 | 0x800)), Safe, "實測活著：可脫離");
    assert_eq!(job_risk(Some(true), Some(0x2000 | 0x1000)), Safe, "自動脫離");
    assert_eq!(job_risk(Some(true), Some(0x800)), Safe, "Shell 開的實測旗標");
    assert_eq!(job_risk(Some(true), Some(0)), Safe, "工作排程器實測旗標：關閉時不結束成員");
    assert_eq!(job_risk(Some(true), None), Unknown, "讀不到旗標");
    assert_eq!(job_risk(None, None), Unknown);
}

#[test]
fn 收空_mux_有不是我們開的窗格也不停() {
    let (d, r) = empty_rig(r#"[{"pane_id":0,"workspace":"default"},{"pane_id":5,"workspace":"default"}]"#);
    assert!(!mux(&r, d.path()).stop_if_empty("測試"));
    assert!(r.killed.borrow().is_empty());
}

#[test]
fn 收空_mux_開窗格逾時後一段時間內不停_過了才停() {
    let (d, r) = empty_rig("[]");
    let m = mux(&r, d.path());
    m.note_spawn_unsure();
    assert!(!m.stop_if_empty("測試"), "窗格可能還在開");
    assert!(r.killed.borrow().is_empty());
    let f = std::fs::OpenOptions::new().write(true).open(m.paths.dir.join("spawn-unsure")).unwrap();
    f.set_modified(std::time::SystemTime::now() - SPAWN_UNSURE_HOLD - Duration::from_secs(1)).unwrap();
    drop(f);
    assert!(m.stop_if_empty("測試"), "過了就照常收");
}

#[test]
fn 收空_mux_執行檔被更新改名成_old_還認得_別的資料夾不算() {
    let s = Path::new(r"W\wezterm-mux-server.exe");
    for ok in [r"W\wezterm-mux-server.exe", r"w\WEZTERM-MUX-SERVER.EXE", r"W\wezterm-mux-server.exe.old", r"W\wezterm-mux-server.exe.old12"] {
        assert!(is_server_image(Path::new(ok), s), "{ok}");
    }
    for bad in [r"X\wezterm-mux-server.exe.old", r"W\wezterm-mux-server.exe.oldx", r"W\wezterm-mux-server.exe.bak", r"W\NVDisplay.Container.exe"] {
        assert!(!is_server_image(Path::new(bad), s), "{bad}");
    }
}

#[test]
fn 工作群組會帶走或讀不到_就不用_mux_並說明() {
    assert_eq!(mux_after_job(false, Some(true), Some(0x2000), true), (false, None), "本來就沒要開：不多話");
    assert_eq!(mux_after_job(true, Some(false), None, false), (true, None));
    assert_eq!(mux_after_job(true, Some(true), Some(0x800), true), (true, None));
    assert_eq!(mux_after_job(true, Some(true), Some(0), false), (true, None));
    for (i, l) in [(Some(true), Some(0x2000)), (Some(true), None), (None, None)] {
        let (on, why) = mux_after_job(true, i, l, false);
        let why = why.unwrap();
        assert!(!on && why.contains("一般視窗") && !why.contains("工作群組") && !why.contains("重開"), "{i:?} {l:?} {why}");
        let (on, why) = mux_after_job(true, i, l, true);
        assert!(!on && why.unwrap().contains("用平常的方式重開 ASN 就能接回"), "{i:?} {l:?}");
    }
}

#[test]
fn 收空_mux_執行檔被更新改名成_old_還是收得掉() {
    let (d, r) = empty_rig("[]");
    r.exe.borrow_mut().insert(MUX_PID, PathBuf::from(format!("{SERVER}.old1")));
    assert!(mux(&r, d.path()).stop_if_empty("測試"));
    assert_eq!(*r.killed.borrow(), vec![MUX_PID]);
}

#[test]
fn 收空_mux_開窗的一方在拿鎖前才逾時也不停() {
    let (d, r) = empty_rig("[]");
    let m = mux(&r, d.path());
    *r.appears_at_lock.borrow_mut() = Some(m.paths.dir.join("spawn-unsure"));
    assert!(!m.stop_if_empty("測試"), "鎖放掉之前記號已經寫好，拿到鎖就看得到");
    assert!(r.killed.borrow().is_empty());
}

#[test]
fn 停_結束失敗不當成功_保留_pid_檔_回錯_之後還找得到可以重試() {
    // #596：taskkill 啟動失敗時程序還活著；原本照樣刪 pid 檔，之後 ASN 找不到它、重開也收不掉
    let (d, r) = empty_rig(r#"[{"pane_id":0,"workspace":"default"}]"#);
    let m = mux(&r, d.path());
    r.survive_kill.set(true);
    let err = m.stop().unwrap_err();
    assert!(err.contains("沒有結束"), "{err}");
    assert_eq!(*r.killed.borrow(), vec![MUX_PID], "有試著結束");
    assert!(m.paths.pid.exists(), "沒結束就不能刪 pid 檔");
    assert!(m.recorded_alive().is_some(), "之後還找得到它");
    // 審查 #2222：沒停成＝它還活著，之後它真的掛了要照常接回，所以不能留著「我們自己收的」記號
    assert!(stopped_mark(&m.paths.dir).is_none(), "停失敗要把已寫的停止記號清掉");
    // 重試：這次結束成功，記號要在
    r.survive_kill.set(false);
    m.stop().unwrap();
    assert!(!m.paths.pid.exists());
    assert!(stopped_mark(&m.paths.dir).is_some(), "停成功才留記號，監看才不把它當成當機");
}

#[test]
fn 收空_mux_結束失敗_回_false_pid_檔還在_下次還會再試() {
    let (d, r) = empty_rig(r#"[{"pane_id":0,"workspace":"default"}]"#);
    let m = mux(&r, d.path());
    r.survive_kill.set(true);
    assert!(!m.stop_if_empty("測試"), "沒結束不能說成功");
    assert!(m.paths.pid.exists());
    // mux.log 不能只留「要停」那一行，讀起來像是停了：沒停成要接著記一行
    let log = std::fs::read_to_string(m.paths.dir.join("mux.log")).unwrap();
    assert!(log.contains("沒有夥伴了，停掉空的終端服務"), "{log}");
    assert!(log.contains("沒有停掉（程序") && log.contains("沒有結束"), "結束失敗要留一行：{log}");
    r.survive_kill.set(false);
    assert!(m.stop_if_empty("測試"), "下次再試就收掉了");
    assert!(!m.paths.pid.exists());
    let log = std::fs::read_to_string(m.paths.dir.join("mux.log")).unwrap();
    assert_eq!(log.matches("沒有停掉（程序").count(), 1, "只有失敗那次有，成功的不再多記：{log}");
}

#[test]
fn 開窗格的參數_大小放在_cli_前面() {
    let a = spawn_args(&["spawn", "--new-window"]);
    assert_eq!(a, vec!["--config", "initial_cols=120", "--config", "initial_rows=40", "cli", "--no-auto-start", "spawn", "--new-window"]);
}

#[cfg(unix)]
#[test]
fn linux_收空_mux_執行檔被升級換掉_路徑尾巴多_deleted_還認得_解開連結後同一支也認得() {
    let d = tempfile::tempdir().unwrap();
    let real = d.path().join("real-mux");
    std::fs::write(&real, b"x").unwrap();
    let link = d.path().join(MUX_EXE);
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let gone = PathBuf::from(format!("{}", link.display()));
    assert!(is_server_image(&real, &link), "/proc/<pid>/exe 是解開連結後的路徑，要認得是同一支");
    assert!(is_server_image(Path::new(&format!("{} (deleted)", gone.display())), &link), "升級換掉後仍在跑的舊 mux");
    assert!(!is_server_image(&d.path().join("other"), &link), "別的檔不算");
}

#[test]
fn 起_mux_的程式名與窗格_0_依平台() {
    #[cfg(windows)]
    assert_eq!(MUX_EXE, "wezterm-mux-server.exe");
    #[cfg(not(windows))]
    {
        assert_eq!(MUX_EXE, "wezterm-mux-server");
        assert!(!server_args(Path::new("/x/mux.lua")).iter().any(|a| a.contains(".exe") || a.contains("cmd")), "Linux 的參數不能有 Windows 的東西");
    }
}

/// Linux 實測（要真的 WezTerm，預設不跑，CI 的 headless-test 會明跑）：用產品的 `Mux` 與真的 `RealRunner`，
/// 沒有 DISPLAY 起 mux、開一個跑 `sh -c 'echo ASN-OK; sleep 30'` 的窗格、get-text 讀到 ASN-OK，最後只停 pid 檔記的那個 mux。
/// `ASN_WEZTERM_DIR` 一定要設（指到含 wezterm、wezterm-mux-server 的資料夾）；沒設就失敗，不能悄悄略過變假綠。
/// 執行：`ASN_WEZTERM_DIR=<資料夾> cargo test --no-default-features --lib launch::mux::tests::linux_real_mux -- --ignored --test-threads=1 --nocapture`
#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn linux_real_mux_spawn_get_text() {
    use super::super::wezterm::{RealRunner, Runner};
    let w = PathBuf::from(std::env::var_os("ASN_WEZTERM_DIR").expect("要設 ASN_WEZTERM_DIR"));
    std::env::remove_var("DISPLAY");
    std::env::remove_var("WAYLAND_DISPLAY");
    // tempdir 放在 /tmp 底下，socket 路徑遠小於 108 位元組的上限
    let d = tempfile::tempdir().unwrap();
    let r = RealRunner;
    let m = Mux { runner: &r, cli: w.join("wezterm"), server: w.join(MUX_EXE), paths: paths(d.path()).unwrap(), base_env: super::super::config::child_env().into_iter().collect() };
    let Ensure::Started { pid } = m.ensure().expect("起 mux") else { panic!("暫存資料夾裡不該已經有 mux") };
    let pid_file = std::fs::read_to_string(&m.paths.pid).unwrap();
    assert!(pid_file.starts_with(&format!("{pid} ")), "pid 檔記的就是這個 mux：{pid_file}");

    // 開窗格：和 term.rs 的 open_mux 同一條路（spawn_args + cli_env + run_clean）
    let sub = ["spawn", "--new-window", "--workspace", "asn-1", "--cwd", "/tmp", "--", "sh", "-c", "echo ASN-OK; sleep 30"];
    let spawned = r.run_clean(&m.cli, &spawn_args(&sub), &cli_env(&m.base_env, &m.paths.sock), Duration::from_secs(20));
    let mut outcome: Result<String, String> = spawned.map_err(|e| format!("spawn 失敗：{e}")).and_then(|o| if o.success { Ok(o.stdout.trim().to_string()) } else { Err(format!("spawn 結束碼不是 0：{}", o.stderr)) });
    let mut text = String::new();
    if let Ok(pane) = &outcome {
        for _ in 0..50 {
            if let Ok(o) = m.cli(&["get-text", "--pane-id", pane]) {
                text = o.stdout;
                if text.contains("ASN-OK") {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        if !text.contains("ASN-OK") {
            outcome = Err(format!("get-text 沒讀到 ASN-OK：{text:?}"));
        }
    }
    // 第二個窗格：包了結束暗號殼（產品的 mux_wrapped_argv_sh）跑 `sh -c 'exit 3'`，get-text 要讀得到結束標記與結束碼 3
    let nonce = "c0ffee00c0ffee00";
    let wrapped = super::super::local::mux_wrapped_argv_sh(&["sh".to_string(), "-c".to_string(), "exit 3".to_string()], nonce, &[]);
    let mut sub2: Vec<&str> = vec!["spawn", "--new-window", "--workspace", "asn-2", "--cwd", "/tmp", "--"];
    sub2.extend(wrapped.iter().map(String::as_str));
    let mut exit_code = None;
    let mut text2 = String::new();
    match r.run_clean(&m.cli, &spawn_args(&sub2), &cli_env(&m.base_env, &m.paths.sock), Duration::from_secs(20)) {
        Ok(o) if o.success => {
            let pane2 = o.stdout.trim().to_string();
            for _ in 0..50 {
                if let Ok(o) = m.cli(&["get-text", "--pane-id", &pane2]) {
                    text2 = o.stdout;
                    exit_code = super::super::wezterm::pane_exit_from_screen(&text2, nonce);
                    if exit_code.is_some() {
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(200));
            }
        }
        other => text2 = format!("spawn 失敗：{other:?}"),
    }
    let count = m.pane_count();
    // 先收尾（只停 pid 檔記的那個），再下判斷，失敗也不會留下 mux
    let stopped = m.stop();
    std::thread::sleep(Duration::from_secs(1));
    let still = crate::heartbeat::pid_alive(pid);
    println!("get-text 內容：{:?}", text.lines().find(|l| l.contains("ASN-OK")));
    println!("結束標記：{:?}", text2.lines().find(|l| l.contains("[asn-exit")));
    outcome.expect("開窗格與讀畫面");
    assert_eq!(exit_code, Some(3), "包殼窗格讀得到結束碼 3：{text2:?}");
    assert_eq!(count, Ok(2), "兩個夥伴窗格（asn-1、asn-2）");
    stopped.expect("停 mux");
    assert!(!still, "mux 已經結束");
}

#[test]
fn t1818_程序已結束但建立時間還查得到_不算活著() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(&m.paths.pid, "4000 777").unwrap();
    r.birth.borrow_mut().insert(4000, 777);
    assert_eq!(m.live_pid(), Some((4000, 777)), "還在跑：活著");
    // 崩潰：程序結束了，但有人握著 handle，建立時間照樣查得到
    r.exited.borrow_mut().push(4000);
    assert_eq!(r.started_ms(4000), Some(777));
    assert_eq!(m.live_pid(), None, "舊的判斷只看建立時間，會一直回 Some，監看永遠看不到 mux 不見");
}

#[test]
fn t1867_收空_mux_程序已結束但還握著_handle_也算停成功_pid_檔清掉() {
    let (d, r) = empty_rig(r#"[{"pane_id":0,"workspace":"default"}]"#);
    let m = mux(&r, d.path());
    // taskkill 收掉了程序，但 ASN 自己握著 handle：建立時間照樣查得到（#1818）
    r.survive_kill.set(true);
    r.exited.borrow_mut().push(MUX_PID);
    assert!(m.stop_if_empty("測試"), "舊的判斷只看建立時間，會回「沒有結束」並留下 pid 檔");
    assert!(!m.paths.pid.exists(), "pid 檔要清掉，不然下一次開窗會被它擋住");
}

#[test]
fn t1867_pid_檔記的_mux_已結束_開窗不等它_直接起新的() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    // 前一個 mux 剛被收掉：程序已結束、建立時間還查得到、連不上
    std::fs::write(&m.paths.pid, "3999 777").unwrap();
    r.birth.borrow_mut().insert(3999, 777);
    r.exited.borrow_mut().push(3999);
    let e = m.ensure().expect("已結束的 mux 不能當成「別人剛起」白等 15 秒再報錯，換班接手的新視窗會因此退回原生主控台");
    assert_eq!(e, Ensure::Started { pid: 4000 });
}

// ---- #1897 心跳檔位置與清檔 ----

fn hb_of(m: &Mux) -> PathBuf {
    heartbeat_path(&m.paths.dir)
}
fn hb_tmp_of(m: &Mux) -> PathBuf {
    hb_of(m).with_file_name("heartbeat.json.tmp")
}
fn plant_old_heartbeat(m: &Mux) {
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    std::fs::write(hb_of(m), "{\"v\":1}").unwrap();
    std::fs::write(hb_tmp_of(m), "{").unwrap();
}

#[test]
fn t1897_心跳檔在_mux_資料夾裡_與_sock_同一層() {
    let p = paths(Path::new(r"C:\Users\u\AppData\Local")).unwrap();
    assert_eq!(heartbeat_path(&p.dir), p.sock.with_file_name("heartbeat.json"));
    assert_eq!(heartbeat_path(&p.dir).parent(), p.pid.parent());
}

#[test]
fn t1897_只有起_mux_server_那一次帶心跳變數_cli_與窗格環境沒有() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }));
    m.pane_count().ok();
    let calls = r.calls.borrow();
    let want = hb_of(&m).to_string_lossy().into_owned();
    let (_, _, srv) = calls.iter().find(|c| c.0.ends_with(MUX_EXE)).unwrap();
    assert_eq!(srv.get(HEARTBEAT_ENV), Some(&want));
    let clis: Vec<_> = calls.iter().filter(|c| c.0.ends_with("wezterm.exe")).collect();
    assert!(!clis.is_empty());
    for (_, _, env) in clis {
        assert!(!env.contains_key(HEARTBEAT_ENV), "cli 的環境不能有：{env:?}");
    }
    // base_env 是窗格環境的來源：不能被加進變數
    assert!(!m.base_env.contains_key(HEARTBEAT_ENV));
    assert!(!cli_env(&m.base_env, &m.paths.sock).contains_key(HEARTBEAT_ENV));
}

#[test]
fn t1897_ensure_起新_mux_之前先刪掉舊心跳檔與_tmp() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    plant_old_heartbeat(&m);
    *r.hb_file.borrow_mut() = Some(hb_of(&m));
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }));
    assert_eq!(*r.hb_before_spawn.borrow(), vec![false], "起新 mux 的那一刻，舊檔已經不在");
    assert!(!hb_tmp_of(&m).exists());
}

#[test]
fn t1897_連得上就沿用_不動心跳檔() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    r.alive_after.set(Some(0));
    let m = mux(&r, d.path());
    plant_old_heartbeat(&m);
    assert_eq!(m.ensure(), Ok(Ensure::Reused));
    assert!(hb_of(&m).exists(), "沿用現有的 mux：它的心跳檔不能刪");
}

#[test]
fn t1897_stop_會刪心跳檔() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    m.ensure().unwrap();
    plant_old_heartbeat(&m);
    assert_eq!(m.stop(), Ok(()));
    assert!(!hb_of(&m).exists() && !hb_tmp_of(&m).exists());
}

#[test]
fn t1897_stop_沒結束成功_心跳檔留著() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    m.ensure().unwrap();
    plant_old_heartbeat(&m);
    r.survive_kill.set(true);
    assert!(m.stop().is_err());
    assert!(hb_of(&m).exists(), "還活著的 mux 還在寫它");
}

#[test]
fn t1897_起來後查不到建立時間_結束它時也刪心跳檔() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.no_birth = true;
    let m = mux(&r, d.path());
    // 模擬剛起的 mux 已經寫出檔案（spawn 時寫），這條路徑要把它清掉
    *r.hb_file.borrow_mut() = Some(hb_of(&m));
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    assert!(m.ensure().is_err());
    assert!(!hb_of(&m).exists());
}

#[test]
fn t1897_起了卻一直連不上_清掉自己剛起那個寫出的心跳檔() {
    let d = tempfile::tempdir().unwrap();
    let mut r = Fake::new();
    r.alive_once_started = false;
    let m = mux(&r, d.path());
    *r.hb_file.borrow_mut() = Some(hb_of(&m));
    std::fs::create_dir_all(&m.paths.dir).unwrap();
    assert!(m.ensure().unwrap_err().contains("起不來"));
    assert!(!hb_of(&m).exists());
}

#[test]
fn t1897_刪不掉心跳檔_只寫_log_起與停照常() {
    let d = tempfile::tempdir().unwrap();
    let r = Fake::new();
    let m = mux(&r, d.path());
    // 讓 heartbeat.json 是個有東西的資料夾：remove_file 一定失敗
    std::fs::create_dir_all(hb_of(&m)).unwrap();
    std::fs::write(hb_of(&m).join("x"), "").unwrap();
    assert_eq!(m.ensure(), Ok(Ensure::Started { pid: 4000 }), "刪不掉不影響起");
    assert_eq!(m.stop(), Ok(()), "刪不掉不影響停");
    let log = std::fs::read_to_string(m.paths.dir.join("mux.log")).unwrap();
    assert!(log.contains("心跳檔沒刪掉"), "{log}");
}

// ---- #1897 ④ 卡死處置 ----

mod stuck {
    use super::*;

    /// 卡死的 mux：pid 檔、建立時間、執行檔、心跳檔都對得上；連不上。
    /// Mux 借著 Fake，這裡洩漏一個 Fake 讓借用活到測試結束（測試程序很短命）
    fn rig(d: &Path) -> (&'static Fake, Mux<'static>) {
        let r: &'static Fake = Box::leak(Box::new(Fake::new()));
        let m = mux(r, d);
        std::fs::create_dir_all(&m.paths.dir).unwrap();
        std::fs::write(&m.paths.pid, "4000 777").unwrap();
        std::fs::write(hb_of(&m), "{}").unwrap();
        r.birth.borrow_mut().insert(4000, 777);
        r.exe.borrow_mut().insert(4000, PathBuf::from(SERVER));
        (r, m)
    }
    /// 心跳檔：pid 是記錄的、seq 不動
    fn hb_still(pid: u64) -> impl Fn() -> Option<(u64, u64)> {
        move || Some((pid, 50))
    }

    #[test]
    fn t1897_心跳停_連不上_只結束記錄的_pid_清掉_pid_檔與心跳檔() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
        assert_eq!(*r.killed.borrow(), vec![4000], "只結束記錄的那個");
        assert!(!m.paths.pid.exists() && !hb_of(&m).exists());
        assert!(!m.paths.lock.exists() && !m.paths.open_lock.exists(), "兩把鎖用完都放掉");
    }

    #[test]
    fn t1897_連得上就取消_什麼都不動() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        r.alive_after.set(Some(0));
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("連得上要取消") };
        assert!(why.contains("連得上"), "{why}");
        assert!(r.killed.borrow().is_empty() && m.paths.pid.exists() && hb_of(&m).exists());
    }

    #[test]
    fn t1897_確認期間_seq_動了就取消() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        let n = Cell::new(0u64);
        let moving = || {
            n.set(n.get() + 1);
            Some((4000u64, 50 + n.get()))
        };
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &moving), Disposal::Cancelled(_)));
        // 第二次讀不到也取消
        let calls = Cell::new(0);
        let vanishing = || {
            calls.set(calls.get() + 1);
            (calls.get() == 1).then_some((4000u64, 50))
        };
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &vanishing), Disposal::Cancelled(_)));
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_執行檔不對或查不到_不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        r.exe.borrow_mut().insert(4000, PathBuf::from("C:\\其他\\notepad.exe"));
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)));
        r.exe.borrow_mut().clear();
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)), "查不到也不結束");
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_記錄對不上_心跳檔是別的_pid_建立時間不符_程序已不在_都不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(9999)), Disposal::Cancelled(_)), "心跳檔是別的 pid");
        r.birth.borrow_mut().insert(4000, 888);
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)), "建立時間對不上（編號被回收）");
        r.birth.borrow_mut().insert(4000, 777);
        r.exited.borrow_mut().push(4000);
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)), "程序已結束");
        std::fs::remove_file(&m.paths.pid).unwrap();
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)), "沒有記錄");
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_子孫一起確認消失() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        *r.kids.borrow_mut() = vec![4101, 4102];
        for (k, b) in [(4101u32, 800u64), (4102, 900)] {
            r.birth.borrow_mut().insert(k, b);
        }
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
        assert_eq!(*r.killed.borrow(), vec![4000], "只對 mux 下 kill_tree");
        assert!(r.birth.borrow().get(&4101).is_none() && r.birth.borrow().get(&4102).is_none(), "確認過子孫都消失了才算完成");
    }

    #[test]
    fn t1897_樹裡有建立時間早於_mux_的程序_整棵不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        // 4103 的建立時間早於 mux：編號被重用的別人，結束整棵樹（taskkill /T）會連它一起帶走，所以不動
        *r.kids.borrow_mut() = vec![4101, 4103];
        r.birth.borrow_mut().insert(4101, 800);
        r.birth.borrow_mut().insert(4103, 100);
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("要取消") };
        assert!(why.contains("早於終端服務"), "{why}");
        assert!(r.killed.borrow().is_empty() && m.paths.pid.exists());
    }

    #[test]
    fn t1897_asn_自己在要結束的樹裡_不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        *r.kids.borrow_mut() = vec![4101, std::process::id()];
        r.birth.borrow_mut().insert(4101, 800);
        r.birth.borrow_mut().insert(std::process::id(), 900);
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("要取消") };
        assert!(why.contains("ASN 自己"), "{why}");
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_asn_的祖先在要結束的樹裡_不結束_兩種平台的程序表形狀() {
        // Windows：ASN 是從終端服務底下的外殼一路開起來的，taskkill /T 會沿著父程序編號把整串帶走
        // Linux：ASN 在 wezterm-mux-server → bash → asn 的鏈上（proc_tree 只擋 ASN 本人，不擋中間的祖先）
        for (shape, kids, ancestors) in [("Windows", vec![4101u32, 4102], vec![4102u32, 4101]), ("Linux", vec![4201, 4202], vec![4201])] {
            let d = tempfile::tempdir().unwrap();
            let (r, m) = rig(d.path());
            for (i, k) in kids.iter().enumerate() {
                r.birth.borrow_mut().insert(*k, 800 + i as u64);
            }
            *r.kids.borrow_mut() = kids;
            *r.anc.borrow_mut() = ancestors;
            let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("{shape}：要取消") };
            assert!(why.contains("ASN 自己或它的上層"), "{shape}：{why}");
            assert!(r.killed.borrow().is_empty(), "{shape}");
        }
    }

    #[test]
    fn t1897_mux_本身是_asn_的祖先_不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        *r.anc.borrow_mut() = vec![4000];
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)));
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_連線測試的那段時間裡_建立時間變了_結束前再驗_不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        // 連線測試時（最久 10 秒）程序死了、編號被別的程序拿走
        *r.on_run.borrow_mut() = Some(Box::new(|f: &Fake| {
            f.birth.borrow_mut().insert(4000, 888);
        }));
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("要取消") };
        assert!(why.contains("結束前再確認"), "{why}");
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_連線測試的那段時間裡_執行檔變了_結束前再驗_不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        *r.on_run.borrow_mut() = Some(Box::new(|f: &Fake| {
            f.exe.borrow_mut().insert(4000, PathBuf::from("C:\\別的\\notepad.exe"));
        }));
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("要取消") };
        assert!(why.contains("結束前再確認"), "{why}");
        assert!(r.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_程序表讀不到_是空的_沒有_asn_自己_沒有_mux_都取消() {
        let me = std::process::id();
        let cases: [(&str, Option<Vec<u32>>, &str); 5] = [
            ("讀取失敗", None, "讀不到"),
            ("空表", Some(vec![]), "空的"),
            ("表裡沒有 ASN 自己", Some(vec![4000, 4101]), "ASN 自己"),
            ("表裡沒有 mux", Some(vec![me, 4101]), "終端服務"),
            ("只有別人", Some(vec![1, 2, 3]), "ASN 自己"),
        ];
        for (name, table, hint) in cases {
            let d = tempfile::tempdir().unwrap();
            let (r, m) = rig(d.path());
            *r.table.borrow_mut() = Some(table);
            let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("{name}：要取消") };
            assert!(why.contains("程序表不可信") && why.contains(hint), "{name}：{why}");
            assert!(r.killed.borrow().is_empty() && m.paths.pid.exists(), "{name}");
        }
        // 表完整（有 ASN 自己、有 mux）才處置
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        *r.table.borrow_mut() = Some(Some(vec![me, 4000, 4101]));
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
        assert_eq!(*r.killed.borrow(), vec![4000]);
    }

    /// 只實作必要方法（外加讓前面幾步過關的 exe_path）、沒有覆寫 check_process_table 的 runner
    struct Minimal;
    impl Runner for Minimal {
        fn run(&self, _p: &Path, _a: &[String], _e: &BTreeMap<String, String>, _t: Duration) -> Result<RunOutput, String> {
            Ok(RunOutput { success: false, stdout: String::new(), stderr: String::new(), code: None })
        }
        fn spawn(&self, _p: &Path, _a: &[String], _e: &BTreeMap<String, String>) -> Result<u32, String> {
            unreachable!()
        }
        fn kill_tree(&self, _pid: u32) {
            panic!("沒有實作程序表檢查的 runner 不能被拿來結束程序");
        }
        fn started_ms(&self, pid: u32) -> Option<u64> {
            (pid == 4000).then_some(777)
        }
        fn exe_path(&self, _pid: u32) -> Option<PathBuf> {
            Some(PathBuf::from(SERVER))
        }
        fn sleep(&self, _d: Duration) {}
    }

    #[test]
    fn t1897_runner_沒有覆寫程序表檢查_處置取消() {
        let d = tempfile::tempdir().unwrap();
        let r = Minimal;
        let m = Mux { runner: &r, cli: PathBuf::from("W/wezterm.exe"), server: PathBuf::from(SERVER), paths: paths(d.path()).unwrap(), base_env: base() };
        std::fs::create_dir_all(&m.paths.dir).unwrap();
        std::fs::write(&m.paths.pid, "4000 777").unwrap();
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("要取消") };
        assert!(why.contains("沒有實作程序表檢查"), "{why}");
        assert!(m.paths.pid.exists());
    }

    #[test]
    fn t1897_cli_跑不起來_取消_不當成連不上() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        r.cannot_run.set(true);
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("要取消") };
        assert!(why.contains("跑不起來"), "{why}");
        assert!(r.killed.borrow().is_empty() && m.paths.pid.exists());
        // 真的連線逾時：算連不上，照常處置
        r.cannot_run.set(false);
        *r.run_err.borrow_mut() = Some("執行逾時（10 秒）".into());
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
    }

    /// #2424 H1：指令排隊等不到位子（沒送出）不是「連不上」，不能走到結束終端服務；沒測成回忙碌（不進 5 分鐘冷卻）
    #[test]
    fn t2424_連線測試沒送出_排隊逾時_回忙碌_不結束終端服務() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        for e in [format!("{}，排隊 20 秒仍輪不到，這次沒有送出", crate::launch::cli_gate::QUEUE_TIMEOUT), format!("{}（約 30 秒後再試）", crate::launch::cli_gate::SKIPPED)] {
            *r.run_err.borrow_mut() = Some(e);
            assert!(matches!(m.alive_probe(), Probe::Inconclusive(_)), "沒送出＝沒測成");
            assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Busy, "沒送出要回忙碌、不是取消");
            assert!(r.killed.borrow().is_empty() && m.paths.pid.exists() && hb_of(&m).exists(), "終端服務與記錄都不能動");
        }
    }

    #[test]
    fn t1897_子孫沒消失_取消_保留記錄() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        *r.kids.borrow_mut() = vec![4101];
        r.birth.borrow_mut().insert(4101, 800);
        *r.stay.borrow_mut() = vec![4101];
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4000)) else { panic!("子孫還在要取消") };
        assert!(why.contains("沒有結束乾淨"), "{why}");
        assert!(m.paths.pid.exists() && hb_of(&m).exists(), "記錄留著，之後可以再試");
    }

    #[test]
    fn t1897_心跳停的是舊_mux_pid_檔現在已是新_mux_不處置() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        // 判斷「心跳停了」時看到的是 4000；持鎖之後 pid 檔已經換成新的 mux（心跳檔也剛好是新的）
        std::fs::write(&m.paths.pid, "4500 999").unwrap();
        r.birth.borrow_mut().insert(4500, 999);
        r.exe.borrow_mut().insert(4500, PathBuf::from(SERVER));
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 50, &hb_still(4500)) else { panic!("對不上要取消") };
        assert!(why.contains("被換掉"), "{why}");
        assert!(r.killed.borrow().is_empty() && m.paths.pid.exists());
        // 同一個編號、建立時間不同（編號被回收）也不處置
        let d2 = tempfile::tempdir().unwrap();
        let (r2, m2) = rig(d2.path());
        std::fs::write(&m2.paths.pid, "4000 888").unwrap();
        r2.birth.borrow_mut().insert(4000, 888);
        assert!(matches!(m2.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)));
        assert!(r2.killed.borrow().is_empty());
    }

    #[test]
    fn t1897_判停那一輪的_seq_和處置時讀到的不同_取消() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        // 判停時 seq 停在 49；處置時讀到 50：這中間 mux 動過（剛醒來），不結束
        let Disposal::Cancelled(why) = m.dispose_stuck((4000, 777), 49, &hb_still(4000)) else { panic!("seq 不同要取消") };
        assert!(why.contains("又動了"), "{why}");
        assert!(r.killed.borrow().is_empty() && m.paths.pid.exists());
    }

    #[test]
    fn t1897_mux_自己殺不掉_取消_保留記錄() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        r.survive_kill.set(true);
        assert!(matches!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Cancelled(_)));
        assert!(m.paths.pid.exists() && hb_of(&m).exists());
    }

    #[test]
    fn t1897_刪檔前_pid_檔已換成新_mux_不刪() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        let pid_file = m.paths.pid.clone();
        *r.on_kill.borrow_mut() = Some(Box::new(move || std::fs::write(&pid_file, "4500 999").unwrap()));
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
        assert_eq!(std::fs::read_to_string(&m.paths.pid).unwrap(), "4500 999", "新 mux 的記錄不能被刪");
        assert!(hb_of(&m).exists(), "新 mux 的心跳檔也不刪");
    }

    #[test]
    fn t1897_舊的_stopped_記號被清掉_不寫新記號() {
        let d = tempfile::tempdir().unwrap();
        let (_, m) = rig(d.path());
        let mark = m.paths.dir.join(STOPPED_FILE);
        std::fs::write(&mark, "4000 123").unwrap();
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
        assert!(!mark.exists(), "同一個 pid 的舊記號要清掉，不然這次事故會被當成 ASN 自己收的；也不能寫新記號");
        // 別的 pid 的記號不動
        let d2 = tempfile::tempdir().unwrap();
        let (_, m2) = rig(d2.path());
        let mark2 = m2.paths.dir.join(STOPPED_FILE);
        std::fs::write(&mark2, "3000 123").unwrap();
        assert_eq!(m2.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Done);
        assert!(mark2.exists());
    }

    #[test]
    fn t1897_啟動鎖或開窗鎖被別人拿著_不處理_也不結束() {
        let d = tempfile::tempdir().unwrap();
        let (r, m) = rig(d.path());
        // 鎖的內容是「這個測試程序＋它的建立時間」：鎖沒過期
        r.birth.borrow_mut().insert(std::process::id(), 0);
        let held = format!("{} 0", std::process::id());
        std::fs::write(&m.paths.lock, &held).unwrap();
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Busy);
        std::fs::remove_file(&m.paths.lock).unwrap();
        std::fs::write(&m.paths.open_lock, &held).unwrap();
        assert_eq!(m.dispose_stuck((4000, 777), 50, &hb_still(4000)), Disposal::Busy);
        assert!(!m.paths.lock.exists(), "拿到一把、另一把拿不到：已拿的要放掉");
        assert!(r.killed.borrow().is_empty());
    }
}
