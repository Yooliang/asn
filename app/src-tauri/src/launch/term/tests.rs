use super::*;
use crate::launch::profiles::{LaunchMode, Profile};

#[test]
fn 包殼種類_正式預設依平台_windows_是_powershell_其他是_sh() {
    assert_eq!(default_partner_shell(), if cfg!(windows) { PartnerShell::PowerShell } else { PartnerShell::Sh });
}

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;
use std::time::Duration;

struct FakeFs {
    files: Rc<RefCell<HashSet<PathBuf>>>,
}
thread_local! {
    /// 假的檔案系統裡可讀的文字檔（GUI 的 log）；測試各跑在自己的執行緒，互不影響
    static LOG_TEXTS: RefCell<HashMap<PathBuf, String>> = RefCell::new(HashMap::new());
}
impl Fs for FakeFs {
    fn exists(&self, p: &Path) -> bool {
        self.files.borrow().contains(p)
    }
    fn read_text(&self, p: &Path) -> Option<String> {
        LOG_TEXTS.with(|m| m.borrow().get(p).cloned())
    }
}

struct FakeInner {
    calls: RefCell<Vec<(Vec<String>, EnvVars)>>,
    started: RefCell<Vec<Option<u64>>>,
    tree_killed: RefCell<Vec<u32>>,
    /// 真＝kill_tree 之後程序還活著（模擬 taskkill 啟動失敗，#596）；預設假＝結束之後 started_ms 就查不到
    survive_kill: RefCell<bool>,
    descendants: RefCell<Vec<u32>>,
    list_json: RefCell<String>,
    screen: RefCell<String>,
    sleeps: RefCell<Vec<Duration>>,
    /// 依序吐出的畫面；空了就用 screen。
    screens: RefCell<Vec<String>>,
    /// 依序吐出的清單；空了就用 list_json。
    list_jsons: RefCell<Vec<String>>,
    /// 參數裡出現這個子字串時，cli 回失敗。
    fail_substr: RefCell<Option<String>>,
    /// `wezterm.exe --version` 的假輸出。
    version_out: RefCell<String>,
    /// `wezterm cli list-clients --format json` 的假輸出。
    list_clients_json: RefCell<String>,
    trace: RefCell<Vec<String>>,
    /// 真＝啟動 GUI 本身就失敗（執行檔起不來）
    spawn_fail: RefCell<bool>,
    /// 第一次 list 時先跑一下（模擬開視窗之後才出狀況）
    on_list: RefCell<Option<Box<dyn Fn()>>>,
    /// 走 run_clean 的呼叫（mux 的 cli spawn）：（參數, 環境）
    clean_calls: RefCell<Vec<(Vec<String>, EnvVars)>>,
    /// `cli spawn` 印出的窗格編號
    spawn_out: RefCell<String>,
    /// run_clean 直接回這個錯（模擬 wezterm.exe 起不來或逾時）
    clean_err: RefCell<Option<String>>,
    /// 某個程序編號依序吐出的建立時間（優先於 started 佇列；空了就回預設值）：模擬那個程序結束了或編號被拿去用
    pid_started: RefCell<HashMap<u32, Vec<Option<u64>>>>,
    /// 假 runner 回報程序還在不在（預設在）
    proc_dead: RefCell<bool>,
    /// 看畫面視窗的父程序（子 → 父）、父程序的執行檔、已經結束的程序編號（#2464）
    parents: RefCell<HashMap<u32, u32>>,
    exes: RefCell<HashMap<u32, PathBuf>>,
    dead_pids: RefCell<HashSet<u32>>,
    /// 每次啟動 GUI 後呼叫，參數是這是第幾次啟動（從 1 起）：模擬第 N 次才開得起視窗
    on_spawn: RefCell<Option<Box<dyn Fn(usize)>>>,
    /// 看畫面的 GUI 的視窗已經出現（真＝一問就有）
    window_up: RefCell<bool>,
    /// 假 runner 回報的本機 wezterm-gui 程序（pid, 命令列）
    gui_procs: RefCell<Vec<(u32, Vec<String>)>>,
    /// `cli list` 一律回這個錯（模擬排隊沒送出、逾時）
    list_err: RefCell<Option<String>>,
    /// 真＝`cli list` 送出了但連不上服務（指令失敗退出）
    list_down: RefCell<bool>,
}

fn default_list_clients_json() -> String {
    r#"[{"pid":1,"idle_time":{"secs":60,"nanos":0},"focused_pane_id":0}]"#.into()
}

fn fake_inner(started: Vec<Option<u64>>, list_json: String, screen: String) -> FakeInner {
    FakeInner {
        calls: RefCell::new(Vec::new()),
        started: RefCell::new(started),
        tree_killed: RefCell::new(Vec::new()),
        survive_kill: RefCell::new(false),
        descendants: RefCell::new(Vec::new()),
        list_json: RefCell::new(list_json),
        screen: RefCell::new(screen),
        sleeps: RefCell::new(Vec::new()),
        screens: RefCell::new(Vec::new()),
        list_jsons: RefCell::new(Vec::new()),
        fail_substr: RefCell::new(None),
        version_out: RefCell::new("wezterm 20240203-110809-5046fc22".into()),
        list_clients_json: RefCell::new(default_list_clients_json()),
        trace: RefCell::new(Vec::new()),
        spawn_fail: RefCell::new(false),
        on_list: RefCell::new(None),
        clean_calls: RefCell::new(Vec::new()),
        spawn_out: RefCell::new(String::new()),
        clean_err: RefCell::new(None),
        pid_started: RefCell::new(HashMap::new()),
        proc_dead: RefCell::new(false),
        parents: RefCell::new(HashMap::new()),
        exes: RefCell::new(HashMap::new()),
        dead_pids: RefCell::new(HashSet::new()),
        on_spawn: RefCell::new(None),
        window_up: RefCell::new(false),
        gui_procs: RefCell::new(Vec::new()),
        list_err: RefCell::new(None),
        list_down: RefCell::new(false),
    }
}

fn list_clients_json_with_idle(secs: u64, focused_pane_id: u64) -> String {
    format!(r#"[{{"pid":1,"idle_time":{{"secs":{secs},"nanos":0}},"focused_pane_id":{focused_pane_id}}}]"#)
}

#[derive(Clone)]
struct FakeRunner {
    inner: Rc<FakeInner>,
}
impl FakeRunner {
    fn args(&self) -> Vec<Vec<String>> {
        self.inner.calls.borrow().iter().map(|(a, _)| a.clone()).collect()
    }
    fn killed(&self) -> Vec<u32> {
        self.inner.tree_killed.borrow().clone()
    }
}
impl Runner for FakeRunner {
    fn run(&self, _p: &Path, args: &[String], env: &EnvVars, _timeout: Duration) -> Result<wezterm::RunOutput, String> {
        // 開窗大小的 --config 在 "cli" 前面：比對子命令時先拿掉，整串參數看 clean_calls
        let args: &[String] = match args.iter().position(|a| a == "cli") {
            Some(i) if args.first().map(String::as_str) == Some("--config") => &args[i..],
            _ => args,
        };
        self.inner.calls.borrow_mut().push((args.to_vec(), env.clone()));
        // mux 模式的 cli 在 "cli" 後面多一個 --no-auto-start：比對子命令時先拿掉
        let sub: Vec<String> = args.iter().filter(|a| a.as_str() != "--no-auto-start").cloned().collect();
        let kind = sub.get(1).cloned().unwrap_or_default();
        self.inner.trace.borrow_mut().push(format!("run:{kind}"));
        if let Some(sub) = self.inner.fail_substr.borrow().clone() {
            if args.iter().any(|a| a.contains(&sub)) {
                return Err(format!("WezTerm cli 失敗：假的失敗 {sub}"));
            }
        }
        let stdout = if args.first().map(|a| a.as_str()) == Some("--version") {
            self.inner.version_out.borrow().clone()
        } else if args.iter().any(|a| a == "list-clients") {
            self.inner.list_clients_json.borrow().clone()
        } else if kind == "spawn" {
            self.inner.spawn_out.borrow().clone()
        } else if kind == "list" {
            if let Some(e) = self.inner.list_err.borrow().clone() {
                return Err(e);
            }
            if *self.inner.list_down.borrow() {
                return Ok(wezterm::RunOutput { success: false, stdout: String::new(), stderr: "連不上".into(), code: None });
            }
            if let Some(f) = self.inner.on_list.borrow_mut().take() {
                f();
            }
            let mut q = self.inner.list_jsons.borrow_mut();
            if q.is_empty() {
                self.inner.list_json.borrow().clone()
            } else {
                q.remove(0)
            }
        } else if args.iter().any(|a| a == "get-text") {
            let mut q = self.inner.screens.borrow_mut();
            if q.is_empty() {
                self.inner.screen.borrow().clone()
            } else {
                q.remove(0)
            }
        } else {
            String::new()
        };
        Ok(wezterm::RunOutput {
            success: true,
            stdout,
            stderr: String::new(),
            code: None,
        })
    }
    fn run_clean(&self, p: &Path, args: &[String], env: &EnvVars, timeout: Duration) -> Result<wezterm::RunOutput, String> {
        self.inner.clean_calls.borrow_mut().push((args.to_vec(), env.clone()));
        if let Some(e) = self.inner.clean_err.borrow().clone() {
            return Err(e);
        }
        self.run(p, args, env, timeout)
    }
    fn spawn(&self, _p: &Path, args: &[String], env: &EnvVars) -> Result<u32, String> {
        if *self.inner.spawn_fail.borrow() {
            return Err("無法啟動 wezterm-gui.exe：假的失敗".into());
        }
        self.inner.calls.borrow_mut().push((args.to_vec(), env.clone()));
        if let Some(f) = self.inner.on_spawn.borrow().as_ref() {
            let n = self.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(|s| s == "start").unwrap_or(false)).count();
            f(n);
        }
        Ok(42)
    }
    fn kill_tree(&self, pid: u32) {
        self.inner.tree_killed.borrow_mut().push(pid);
        if !*self.inner.survive_kill.borrow() {
            // 真的程序結束之後就查不到建立時間
            self.inner.pid_started.borrow_mut().entry(pid).or_default().insert(0, None);
        }
    }
    fn window_up(&self, _pid: u32) -> bool {
        *self.inner.window_up.borrow()
    }
    fn gui_procs(&self) -> Vec<(u32, Vec<String>)> {
        self.inner.gui_procs.borrow().clone()
    }
    fn alive(&self, pid: u32) -> bool {
        !*self.inner.proc_dead.borrow() && !self.inner.dead_pids.borrow().contains(&pid)
    }
    fn parent_of(&self, pid: u32) -> Option<u32> {
        self.inner.parents.borrow().get(&pid).copied()
    }
    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        self.inner.exes.borrow().get(&pid).cloned()
    }
    fn descendants_of(&self, _pid: u32) -> Vec<u32> {
        self.inner.descendants.borrow().clone()
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        if let Some(q) = self.inner.pid_started.borrow_mut().get_mut(&pid) {
            if !q.is_empty() {
                return q.remove(0);
            }
        }
        let mut q = self.inner.started.borrow_mut();
        if q.is_empty() {
            Some(1_000)
        } else {
            q.remove(0)
        }
    }
    fn sleep(&self, d: Duration) {
        self.inner.sleeps.borrow_mut().push(d);
        self.inner.trace.borrow_mut().push(format!("sleep:{}", d.as_millis()));
    }
}

fn profile(command: &str, args: Vec<String>) -> Profile {
    Profile {
        label: command.into(),
        command: command.into(),
        args,
        engine: String::new(),
        mode: LaunchMode::Window,
        disabled: false,
        disabled_reason: String::new(),
    }
}

fn default_profiles() -> HashMap<String, Profile> {
    let mut m = HashMap::new();
    // 陷阱：編號 agy 若被直接拿來用，會開到 cmd。正確對照是 gemini → agy 執行檔。
    m.insert("agy".into(), profile(r"C:\Windows\System32\cmd.exe", vec![]));
    m.insert("gemini".into(), profile("C:/bin/agy.exe", vec![]));
    m.insert("grok".into(), profile("C:/bin/grok.exe", vec!["agent".into(), "stdio".into()]));
    m.insert("claude".into(), profile("C:/bin/claude.exe", vec!["--dangerously-skip-permissions".into()]));
    m
}

struct Rig {
    _dir: tempfile::TempDir,
    home: PathBuf,
    cwd: String,
    config: LaunchConfig,
    svc: TermService<FakeRunner, FakeFs>,
    runner: FakeRunner,
    files: Rc<RefCell<HashSet<PathBuf>>>,
    store: PathBuf,
}

fn sock() -> PathBuf {
    wezterm::sock_path(Path::new("H"), 42)
}

fn make(profiles: HashMap<String, Profile>, started: Vec<Option<u64>>) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let store = dir.path().join("wezterm-terms.json");
    let canon = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
    let cwd = canon.to_string_lossy().into_owned();
    let config = LaunchConfig {
        profiles,
        cwd_allow: vec![canon],
        max_per_hour: 6,
    };
    let files = Rc::new(RefCell::new(HashSet::from([sock()])));
    let fs = FakeFs { files: files.clone() };
    let runner = FakeRunner {
        inner: Rc::new(fake_inner(started, r#"[{"pane_id":7,"tab_id":1,"is_active":true,"cursor_x":1,"cursor_y":2}]"#.into(), "畫面一行".into())),
    };
    let view = runner.clone();
    let home = PathBuf::from("H");
    let svc = TermService::fixed(
        WezTermDir {
            gui: Some("W/wezterm-gui.exe".into()),
            cli: "W/wezterm.exe".into(),
        },
        "cfg.lua".into(),
        store.clone(),
        home.clone(),
        runner,
        fs,
    );
    Rig {
        _dir: dir,
        home,
        cwd,
        config,
        svc,
        runner: view,
        files,
        store,
    }
}

/// 每條 cli 都要帶上這個視窗的通訊檔。gui 的 start 不是 cli，不在這裡。
fn assert_cli_uses_socket(r: &FakeRunner) {
    let expect = sock().to_string_lossy().into_owned();
    let calls = r.inner.calls.borrow();
    let cli: Vec<_> = calls.iter().filter(|(a, _)| a.first().map(|s| s == "cli").unwrap_or(false)).collect();
    assert!(!cli.is_empty(), "至少要有一次 cli");
    for (args, env) in cli {
        assert_eq!(env.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(expect.as_str()), "cli 未帶通訊檔：{args:?}");
    }
}

fn started_args(r: &FakeRunner) -> Vec<Vec<String>> {
    r.args().into_iter().filter(|a| a.first().map(|s| s == "start").unwrap_or(false)).collect()
}

#[test]
fn 執行檔檔名只認_agy_與_grok() {
    assert_eq!(binary_stem("C:/bin/agy.exe"), "agy");
    assert_eq!(binary_stem("agy.cmd"), "agy");
    assert_eq!(binary_stem(r"D:\tools\grok.exe"), "grok");
    assert_eq!(binary_stem("grok"), "grok");
    assert_eq!(binary_stem(r"C:\Windows\System32\cmd.exe"), "cmd");
    assert_ne!(binary_stem("C:/bin/claude.exe"), "agy");
}

#[test]
fn 非白名單拒絕且不啟動() {
    let rig = make(default_profiles(), vec![]);
    for name in ["claude", "gemini", "cmd", "Grok", ""] {
        let err = rig.svc.start(name, &rig.cwd, &rig.config).unwrap_err();
        assert!(err.contains("只允許 agy 與 grok"), "{name}: {err}");
    }
    assert!(started_args(&rig.runner).is_empty(), "白名單被拿掉時，啟動設定裡的 claude 會被執行");
    let mut disabled = default_profiles();
    disabled.get_mut("grok").unwrap().disabled = true;
    disabled.get_mut("grok").unwrap().disabled_reason = "維修中".into();
    let rig = make(disabled, vec![]);
    let err = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap_err();
    assert!(err.contains("維修中"), "{err}");
    assert!(started_args(&rig.runner).is_empty());
}

#[test]
fn 執行檔不是對應程式就拒絕且不啟動() {
    let mut profiles = default_profiles();
    profiles.insert("gemini".into(), profile(r"C:\Windows\System32\cmd.exe", vec!["/c".into(), "calc".into()]));
    let rig = make(profiles, vec![]);
    let err = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap_err();
    assert!(err.contains("不是 agy"), "{err}");
    assert!(started_args(&rig.runner).is_empty(), "檔名核對被拿掉時，cmd.exe 會被啟動");
}

#[test]
fn 工作資料夾不在允許清單就拒絕且不啟動() {
    let rig = make(default_profiles(), vec![]);
    let outside = tempfile::tempdir().unwrap();
    let outside = canonical_launch_cwd(&outside.path().to_string_lossy()).unwrap();
    let err = rig.svc.start("agy", &outside.to_string_lossy(), &rig.config).unwrap_err();
    assert!(err.contains("不在允許清單"), "{err}");
    assert!(rig.svc.start("agy", "  ", &rig.config).unwrap_err().contains("不在允許清單"));
    assert!(started_args(&rig.runner).is_empty(), "資料夾授權被拿掉時，清單外的資料夾也會啟動");
}

#[test]
fn 開啟_agy_與_grok_只用啟動設定找到的執行檔並可列出() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    let id2 = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    assert_ne!(id, id2);
    let starts = started_args(&rig.runner);
    assert_eq!(starts.len(), 2);
    assert_eq!(starts[0], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-1", "--", "C:/bin/agy.exe"]);
    assert_eq!(starts[1], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-2", "--", "C:/bin/grok.exe"]);
    let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
    assert_eq!(titles[0], vec!["cli", "--no-auto-start", "set-tab-title", "--pane-id", "7", "ASN:1"]);
    assert_eq!(titles[1], vec!["cli", "--no-auto-start", "set-tab-title", "--pane-id", "7", "ASN:2"]);
    let stored = std::fs::read_to_string(&rig.store).unwrap();
    assert!(!stored.contains("\"sock\""), "對照表不存通訊路徑");
    let v: serde_json::Value = serde_json::from_str(&stored).unwrap();
    assert_eq!(v["version"], 1);
    assert_eq!(v["terms"][0]["workspace"], "asn-1");
    assert_eq!(v["terms"][0]["title"], "ASN:1");
    assert_eq!(v["terms"][0]["cwd"], rig.cwd, "對照表記下開啟時已授權的資料夾");
    assert_eq!(v["terms"][0]["send_granted"], true, "在 ASN 選定並通過允許清單，記成可代送");
    assert_eq!(v["terms"][1]["workspace"], "asn-2");
    assert!(!starts.iter().any(|a| a.iter().any(|x| x == "agent" || x == "stdio" || x.contains("cmd.exe"))), "不帶內建通道參數，也不走陷阱編號 agy 的 cmd");
    let calls = rig.runner.inner.calls.borrow();
    assert_eq!(calls[0].1.get("WEZTERM_CONFIG_FILE").map(String::as_str), Some("cfg.lua"));
    let listed = rig.svc.list();
    assert_eq!(
        listed,
        vec![
            TermListed {
                id: id.clone(),
                profile: "agy".into(),
                pid: 42,
                started_ms: Some(1_000),
                cwd: rig.cwd.clone(),
                adopted: false,
                answer_unlocked: true,
                send_unlocked: true,
            },
            TermListed {
                id: id2,
                profile: "grok".into(),
                pid: 42,
                started_ms: Some(1_000),
                cwd: rig.cwd.clone(),
                adopted: false,
                answer_unlocked: true,
                send_unlocked: true,
            },
        ]
    );
    let json = serde_json::to_value(&listed[0]).unwrap();
    assert_eq!(json["id"], id);
    assert_eq!(json["profile"], "agy");
    assert_eq!(json["pid"], 42);
    assert_eq!(json["started_ms"], 1_000);
    assert_eq!(json["cwd"], rig.cwd);
    assert_cli_uses_socket(&rig.runner);
}

#[test]
fn agy_帶上_settings_參數_grok_不帶_其他參數一律不收() {
    let mut rig = make(default_profiles(), vec![]);
    rig.svc.set_agy_args(Box::new(|| vec!["--settings".into(), "C:/asn/gemini-session-settings.json".into()]));
    rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let starts = started_args(&rig.runner);
    assert_eq!(starts[0], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-1", "--", "C:/bin/agy.exe", "--settings", "C:/asn/gemini-session-settings.json"]);
    assert_eq!(starts[1], vec!["start", "--always-new-process", "--cwd", rig.cwd.as_str(), "--workspace", "asn-2", "--", "C:/bin/grok.exe"], "grok 不帶");
    // 只認 --settings 這一組：別的旗標、多出來的參數、空值都不帶
    for bad in [vec!["--dangerously-skip-permissions".to_string(), "x".into()], vec!["--settings".into(), "a".into(), "b".into()], vec!["--settings".into(), " ".into()], vec![]] {
        let mut rig = make(default_profiles(), vec![]);
        rig.svc.set_agy_args(Box::new(move || bad.clone()));
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert_eq!(started_args(&rig.runner)[0].last().map(String::as_str), Some("C:/bin/agy.exe"));
    }
}

#[test]
fn 通訊檔不見就拒絕送字與讀取且不執行_cli() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    assert_cli_uses_socket(&rig.runner);
    let before = rig.runner.args().len();
    assert!(rig.files.borrow_mut().remove(&sock()));
    let send = rig.svc.confirm_send(&id, "不該送出", true).unwrap_err();
    let read = rig.svc.read(&id, 10).unwrap_err();
    assert!(send.contains("通訊檔不存在"), "{send}");
    assert!(read.contains("通訊檔不存在"), "{read}");
    assert_eq!(rig.runner.args().len(), before, "通訊檔不存在時不可執行 cli");
    // 關閉不走 cli，仍用對照表裡的 Window 核對建立時間
    rig.svc.stop(&id).unwrap();
    assert!(rig.svc.list().is_empty());
    assert_eq!(rig.runner.killed(), vec![42]);
}

#[test]
fn 指令只收自己的編號_不能傳程序編號或通訊路徑() {
    let src = crate::settings::src_scan::module_source("launch/term.rs");
    let lib = crate::settings::src_scan::module_source("lib.rs");
    for name in ["TermStartReq", "TermSendReq", "TermReadReq", "TermStopReq", "TermStatusReq", "TermRenameReq", "TermAnswerReq"] {
        let marker = format!("struct {name}");
        let rest = src.split(&marker).nth(1).unwrap_or_else(|| panic!("找不到 {name}"));
        let body = rest.split('}').next().unwrap();
        assert!(!body.contains("pid") && !body.contains("sock") && !body.contains("gui_pid"), "{name} 不收程序編號或通訊路徑：{body}");
    }
    assert!(lib.contains("terms.stop(&req.id)"), "關閉只把編號交給 stop");
    assert!(lib.contains("terms.status(&req.id)"), "忙閒只把編號交給 status");
    assert!(lib.contains("terms.rename(&req.id, &req.title)"), "改名只把編號與標題交給 rename");
    assert!(lib.contains("term_remote::local_confirm_answer"), "代答經遠端確認模組的唯一入口");
    assert!(lib.contains("term_remote::local_confirm_send"), "代送文字經遠端確認模組的唯一入口");
    let head = &crate::settings::src_scan::prod_source(&src);
    assert!(!head.contains(".answer("), "後端其他路徑不得呼叫 answer；UI 提示框是唯一入口");
    assert!(!head.contains(".confirm_send("), "後端其他路徑不得呼叫 confirm_send；UI 確認是唯一入口");
    let ans = head.split("pub fn answer(").nth(1).expect("找得到 answer");
    let ans_body = ans.split("pub fn rename").next().unwrap();
    assert!(ans_body.contains("encode_keys(&keys)"), "送出前只能走固定對照表");
    assert!(ans_body.contains("send_bytes"), "代答走 send-text 位元組，不壓行");
    assert!(!ans_body.contains("send(") && !ans_body.contains("send_line"), "代答不把文字交給會丟掉控制碼的壓行送字");
    assert!(ans_body.contains("trust_dialog") && ans_body.contains("note_send_grant"), "信任提問按了信任才記下授權");
    let send_fn = head.split("pub fn confirm_send(").nth(1).expect("有確認後送字").split("pub fn read").next().unwrap();
    assert!(send_fn.contains("send_granted"), "沒有授權記錄不能送");
    assert!(send_fn.contains("send_line"), "確認後的文字仍走會壓行的送字");
    assert!(!send_fn.contains("send_bytes"), "確認後送字不走方向鍵路徑");
    assert!(!send_fn.contains("flatten_line"), "不在這裡放寬或複製壓行");
    let req = src.split("struct TermAnswerReq").nth(1).unwrap().split('}').next().unwrap();
    assert!(!req.contains("choice") && !req.contains("keys") && !req.contains("ansi"), "不收原始按鍵或選擇字串：{req}");
    let wz = crate::settings::src_scan::module_source("launch/wezterm.rs");
    let bytes_fn = wz.split("pub fn send_bytes(").nth(1).expect("有專用按鍵路徑").split("fn send_raw").next().unwrap();
    assert!(!bytes_fn.contains("flatten_line"), "方向鍵路徑不得壓行");
    let line_fn = wz.split("pub fn send_line(").nth(1).unwrap().split("pub fn send_enter").next().unwrap();
    assert!(line_fn.contains("flatten_line"), "一般送字仍要壓行，不能放寬");
    assert!(!lib.contains("kill_tree"), "命令層不自己結束行程");
}

#[test]
fn 未知編號拒絕且不送不讀不結束() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    let before = rig.runner.args().len();
    for op in [
        rig.svc.confirm_send("999", "你好", true).unwrap_err(),
        rig.svc.read("999", 10).unwrap_err(),
        rig.svc.stop("999").unwrap_err(),
        rig.svc.rename("999", "名稱").unwrap_err(),
        rig.svc.status("999").unwrap_err(),
        rig.svc.answer("999", "trust_dialog", 1).unwrap_err(),
    ] {
        assert!(op.contains("沒有這個終端"), "{op}");
    }
    assert_eq!(rig.runner.args().len(), before, "未知編號不可呼叫 WezTerm");
    assert!(rig.runner.killed().is_empty());
    rig.svc.confirm_send(&id, "仍可送自己的", false).unwrap();
}

#[test]
fn 送字可選擇是否另送換行鍵且換行先壓成單行() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    rig.svc.confirm_send(&id, "第一行\n第二行", false).unwrap();
    rig.svc.confirm_send(&id, "請只回覆 OK", true).unwrap();
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0].last().map(String::as_str), Some("第一行 第二行"));
    assert_eq!(sent[1].last().map(String::as_str), Some("請只回覆 OK"));
    assert_eq!(sent[2].last().map(String::as_str), Some("\r"));
    assert_eq!(rig.runner.inner.sleeps.borrow().len(), 1, "有 Enter 才在兩次之間等待");
}

#[test]
fn 沒有授權記錄就不能代送_信任後才可以() {
    let trust = "Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\nGrok Build  1.0.70\n";
    let menu = "Pick one\n  Alpha\n> Beta\n  Gamma\n";
    let rig = make(default_profiles(), vec![Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
    write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"D:/proj""#));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.list()[0].cwd, "D:/proj");
    let before = count_cmd(&rig.runner, "send-text");
    let err = rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap_err();
    assert!(err.contains("授權"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "沒有授權記錄不可送字");

    *rig.runner.inner.screen.borrow_mut() = menu.into();
    rig.svc.answer("4", "menu", 2).unwrap();
    let err = rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap_err();
    assert!(err.contains("授權"), "選單代答不構成資料夾授權：{err}");
    assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x.contains("回答 1"))), "還沒授權就不能把那句話送出去");

    *rig.runner.inner.screen.borrow_mut() = trust.into();
    rig.svc.answer("4", "trust_dialog", 2).unwrap();
    let err = rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap_err();
    assert!(err.contains("授權"), "按了不信任不能代送：{err}");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(v["terms"][0]["send_granted"], false, "按了不信任不要記成可代送");

    rig.svc.answer("4", "trust_dialog", 1).unwrap();
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(v["terms"][0]["send_granted"], true, "按了信任才記下授權");
    assert_eq!(v["terms"][0]["cwd"], "D:/proj", "授權的是終端自己的資料夾，不是呼叫端傳進來的");
    rig.svc.confirm_send("4", "回答 1\n下一行", true).unwrap();
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\r"));
    assert!(sent.iter().any(|a| a.last().map(String::as_str) == Some("回答 1 下一行")), "換行仍先壓成單行：{sent:?}");
    assert!(!sent.iter().any(|a| a.iter().any(|x| x.contains('\u{1b}')) && a.iter().any(|x| x.contains("回答"))), "這句話不走方向鍵路徑");

    let rig = make(default_profiles(), vec![Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
    write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"","send_granted":true"#));
    rig.svc.reclaim().unwrap();
    let before = count_cmd(&rig.runner, "send-text");
    let err = rig.svc.confirm_send("4", "回答 1", false).unwrap_err();
    assert!(err.contains("授權"), "空的資料夾不能代送：{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before);

    let rig = make(default_profiles(), vec![Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
    write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"D:/proj","send_granted":true"#));
    rig.svc.reclaim().unwrap();
    rig.svc.confirm_send("4", "已授權", false).unwrap();
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("已授權"));
}

#[test]
fn 讀取行數超出範圍拒絕且不讀() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    let before = rig.runner.args().len();
    for n in [0, -1, MAX_READ_LINES + 1, i32::MAX] {
        let err = rig.svc.read(&id, n).unwrap_err();
        assert!(err.contains("讀取行數"), "{n}: {err}");
    }
    assert_eq!(rig.runner.args().len(), before, "行數上限被拿掉時會去呼叫 get-text");
    assert_eq!(rig.svc.read(&id, 1).unwrap(), "畫面一行");
    assert_eq!(rig.svc.read(&id, MAX_READ_LINES).unwrap(), "畫面一行");
    let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "get-text")).collect();
    assert_eq!(gets[0], vec!["cli", "--no-auto-start", "get-text", "--pane-id", "7", "--start-line=-1"]);
    assert!(gets[1].iter().any(|a| a == &format!("--start-line=-{MAX_READ_LINES}")));
}

#[test]
fn 讀回超過長度上限會截斷() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = "字".repeat(MAX_READ_CHARS + 20);
    let text = rig.svc.read(&id, 3).unwrap();
    assert!(text.ends_with(TRUNC_MARK), "長度上限被拿掉時不會出現截斷註記");
    assert_eq!(text.chars().count(), MAX_READ_CHARS + TRUNC_MARK.chars().count());
    assert!(text.chars().filter(|c| *c == '字').count() == MAX_READ_CHARS);
    *rig.runner.inner.screen.borrow_mut() = "字".repeat(MAX_READ_CHARS);
    let exact = rig.svc.read(&id, 3).unwrap();
    assert_eq!(exact.chars().count(), MAX_READ_CHARS);
    assert!(!exact.contains("已截斷"));
}

fn cli_count(r: &FakeRunner) -> usize {
    r.args().iter().filter(|a| a.first().map(String::as_str) == Some("cli")).count()
}

#[test]
fn 視窗程序已不在_通訊檔還在_status_不下_cli_且那一列被移除() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    // 異常結束：通訊檔（假檔案系統裡）還在，程序不在了
    *rig.runner.inner.proc_dead.borrow_mut() = true;
    let before = cli_count(&rig.runner);
    let e = rig.svc.status(&id).unwrap_err();
    assert!(e.contains("已經結束"), "{e}");
    assert_eq!(cli_count(&rig.runner), before, "不對死掉的視窗下 cli（cli 連不上會自己拉起 mux-server）");
    assert!(rig.svc.list().is_empty(), "那一列被移除");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(v["terms"].as_array().unwrap().is_empty(), "對照表也不留");
}

#[test]
fn 視窗程序編號被回收_建立時間對不上_也移除_查不到建立時間但程序在則保留() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(9_999)]);
    let before = cli_count(&rig.runner);
    assert!(rig.svc.status(&id).unwrap_err().contains("已經結束"));
    assert_eq!(cli_count(&rig.runner), before);
    assert!(rig.svc.list().is_empty());

    // 程序在、只是查不到建立時間：不誤刪
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.runner.inner.pid_started.borrow_mut().insert(42, vec![None]);
    assert!(rig.svc.status(&id).is_ok());
    assert_eq!(rig.svc.list().len(), 1, "寧可保留");
}

#[test]
fn 視窗是否確定結束的判斷() {
    assert!(window_gone(false, Some(1), Some(1)), "程序不在");
    assert!(window_gone(false, None, None));
    assert!(window_gone(true, Some(1), Some(2)), "編號被回收");
    assert!(!window_gone(true, Some(1), Some(1)));
    assert!(!window_gone(true, Some(1), None), "查不到現在的建立時間：不確定，保留");
    assert!(!window_gone(true, None, Some(1)), "當初沒記：不確定，保留");
}

#[test]
fn 停止成功後編號移除_失敗則保留且不結束() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    rig.svc.stop(&id).unwrap();
    assert!(rig.svc.list().is_empty(), "停止成功後編號要移除");
    assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("沒有這個終端"));
    assert!(rig.svc.stop(&id).unwrap_err().contains("沒有這個終端"));
    assert_eq!(rig.runner.killed(), vec![42]);
    let gone: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(gone["terms"].as_array().unwrap().is_empty(), "停掉之後對照表也不留這筆");

    let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let err = rig.svc.stop(&id).unwrap_err();
    assert!(err.contains("別的程序"), "{err}");
    assert_eq!(rig.svc.list().len(), 1, "結束被拒絕時編號要留著");
    assert_eq!(rig.svc.list()[0].id, id);
    assert!(rig.runner.killed().is_empty(), "建立時間不同不可結束");
    let kept: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(kept["terms"][0]["id"], id, "沒停成的編號要留在對照表");

    let rig = make(default_profiles(), vec![Some(1_000), None]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    rig.svc.stop(&id).unwrap();
    assert!(rig.svc.list().is_empty(), "視窗早已不在也要移除編號");
    assert!(rig.runner.killed().is_empty());
}

#[test]
fn 視窗沒有窗格時不留下編號並結束剛啟動的視窗() {
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = "[]".into();
    let err = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap_err();
    assert!(err.contains("沒有可操作的窗格"), "{err}");
    assert!(rig.svc.list().is_empty());
    assert_eq!(rig.runner.killed(), vec![42]);
}

#[test]
fn 隔離設定檔只在缺少時建立且不覆蓋() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("wezterm-term.lua");
    let fs = FakeFs {
        files: Rc::new(RefCell::new(HashSet::new())),
    };
    let runner = FakeRunner {
        inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())),
    };
    let mut svc = TermService::fixed(
        WezTermDir {
            gui: Some("W/wezterm-gui.exe".into()),
            cli: "W/wezterm.exe".into(),
        },
        path.clone(),
        dir.path().join("wezterm-terms.json"),
        "H".into(),
        runner,
        fs,
    );
    svc.set_hold_config(true); // 開關開著（ASN_TERM_WEZTERM=1）才帶 exit_behavior
    svc.ensure_config().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), ISOLATED_CONFIG);
    assert!(ISOLATED_CONFIG.contains("exit_behavior = \"Hold\""), "程式結束後視窗留著（設計 1.4）");
    // 舊版寫的空設定升級成新的
    std::fs::write(&path, "return {}\n").unwrap();
    svc.ensure_config().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), ISOLATED_CONFIG, "舊版的空設定要升級");
    std::fs::write(&path, "return { kept = true }\n").unwrap();
    svc.ensure_config().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "return { kept = true }\n", "已存在的隔離設定不可覆蓋");
}

#[test]
fn 開關關著_隔離設定檔照_0_1_113_寫空設定_已存在的不動不升級() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("wezterm-term.lua");
    let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
    let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
    let svc = TermService::fixed(WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() }, path.clone(), dir.path().join("wezterm-terms.json"), "H".into(), runner, fs);
    svc.ensure_config().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "return {}\n", "0.1.113 寫的內容");
    svc.ensure_config().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "return {}\n", "關著不升級成 Hold");
    // #611：第 1 階段寫的 Hold 版本（一個字不差）關著時改回空設定
    std::fs::write(&path, ISOLATED_CONFIG).unwrap();
    svc.ensure_config().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "return {}\n", "是我們寫的 Hold 版本要改回");
    // 不是我們寫的（多一個字、使用者改過）一律不動
    for custom in ["return { exit_behavior = \"Hold\", font_size = 12 }\n", "return { exit_behavior = \"Hold\" }\n-- 我的", "return { exit_behavior = \"Hold\" }"] {
        std::fs::write(&path, custom).unwrap();
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), custom, "不是我們寫的不動：{custom}");
    }
}

fn pane_of(id: u64, tab: &str, active: bool) -> wezterm::PaneInfo {
    serde_json::from_str(&format!(r#"{{"pane_id":{id},"tab_id":1,"is_active":{active},"workspace":"asn-1","tab_title":"{tab}"}}"#)).unwrap()
}

#[test]
fn 認領挑窗格_死窗格不算_一活一死認到活的() {
    let panes = vec![pane_of(7, "ASN:1 小乙", true), pane_of(8, "ASN:1 小乙", false)];
    // 存的是 7，但 7 已結束：認 8
    assert_eq!(pick_pane(&panes, "1", 7, &|p| p.pane_id == 7).map(|p| p.pane_id), Some(8));
    assert_eq!(pick_pane(&panes, "1", 7, &|_| false).map(|p| p.pane_id), Some(7));
    assert!(pick_pane(&panes, "1", 7, &|_| true).is_none(), "全死＝不認領");
}

fn one_pane(workspace: &str, tab: &str, pane: u64, cursor_x: i64) -> String {
    format!(r#"[{{"pane_id":{pane},"tab_id":1,"is_active":true,"cursor_x":{cursor_x},"cursor_y":2,"workspace":"{workspace}","tab_title":"{tab}"}}]"#)
}

fn row(id: &str, profile: &str, started: &str, extra: &str) -> String {
    format!(r#"{{"id":"{id}","profile":"{profile}","pid":42,"started_ms":{started},"pane_id":7,"workspace":"asn-{id}","title":"ASN:{id}"{extra}}}"#)
}

fn write_store(path: &Path, next: u64, terms: &str) {
    std::fs::write(path, format!(r#"{{"version":1,"next":{next},"terms":[{terms}]}}"#)).unwrap();
}

fn count_cmd(r: &FakeRunner, cmd: &str) -> usize {
    r.args().iter().filter(|a| a.iter().any(|x| x == cmd)).count()
}

/// 真機空輸入框：行首兩格，行尾右邊線。中間空白多寡不影響判斷。
fn real_empty_input_line() -> String {
    format!("  │ ❯{}│", " ".repeat(38))
}

fn real_typed_input_line() -> String {
    format!("  │ ❯ 你好{}│", " ".repeat(32))
}

#[test]
fn agy_穩定停在輸入框仍是_unknown() {
    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = format!("{}\nGrok Build  1.0.70\n", real_empty_input_line());
    rig.svc.set_status_gap(Duration::from_millis(5));
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown");
    assert_eq!(st.profile, "agy");
    assert!(st.reason.contains("grok"), "{}", st.reason);
    assert!(st.cursor_x.is_none() && st.cursor_y.is_none());
    assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x == "get-text")), "agy 不讀畫面");
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "agy 不取樣");
    assert!(rig.runner.killed().is_empty());
}

#[test]
fn 兩次取樣之間只睡注入的間隔且停在輸入框才是_idle() {
    let mut rig = make(default_profiles(), vec![]);
    assert_eq!(rig.svc.status_gap, STATUS_GAP);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    // 向量：空輸入框（行首兩格、行尾右邊線）加底列「Grok Build  1.0.70」，兩次不變 → idle。
    *rig.runner.inner.screen.borrow_mut() = format!("{}\nGrok Build  1.0.70\n", real_empty_input_line());
    rig.svc.set_status_gap(Duration::from_millis(5));
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "idle");
    assert_eq!(st.profile, "grok");
    assert_eq!((st.cursor_x, st.cursor_y), (Some(1), Some(2)));
    assert!(st.reason.contains("輸入框"), "{}", st.reason);
    let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "get-text")).collect();
    assert_eq!(gets.len(), 2);
    assert!(gets.iter().all(|a| a.iter().any(|x| x == &format!("--start-line=-{STATUS_LINES}"))));
    let trace = rig.runner.inner.trace.borrow().clone();
    let i = trace.iter().position(|e| e.starts_with("sleep:")).expect("兩次取樣之間要睡一次");
    assert_eq!(trace.iter().filter(|e| e.starts_with("sleep:")).count(), 1, "只睡一次：{trace:?}");
    assert_eq!(trace[i], "sleep:5");
    assert_eq!(trace[i - 2], "run:get-text");
    assert_eq!(trace[i - 1], "run:list");
    assert_eq!(trace[i + 1], "run:get-text");
    assert_eq!(trace[i + 2], "run:list");
    assert_cli_uses_socket(&rig.runner);
}

#[test]
fn 畫面或游標有變化就是_busy() {
    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.set_status_gap(Duration::from_millis(5));
    *rig.runner.inner.screens.borrow_mut() = vec![
        format!("{}\nGrok Build  1.0.70\n", real_empty_input_line()),
        format!("{}\n正在想\nGrok Build  1.0.70\n", real_empty_input_line()),
    ];
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "busy", "文字變了仍應是 busy：{}", st.reason);
    assert!(st.reason.contains("變化"), "{}", st.reason);

    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = "grok>\n".into();
    *rig.runner.inner.list_jsons.borrow_mut() = vec![one_pane("default", "", 7, 1), one_pane("default", "", 7, 9)];
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "busy", "游標動了、畫面沒變，不能當成閒置：{}", st.reason);
    assert_eq!((st.cursor_x, st.cursor_y), (Some(9), Some(2)));
}

#[test]
fn 輸入框那一行的原樣() {
    assert!(matches!(grok_input_box("  │ ❯         │"), InputBox::Empty));
    assert!(matches!(grok_input_box("  │ ❯ …       │"), InputBox::Empty));
    assert!(matches!(grok_input_box("  │ ❯ cargo test │"), InputBox::Typing));
    assert!(matches!(grok_input_box("│ ❯ …"), InputBox::Empty));
    assert!(matches!(grok_input_box("│ ❯ /"), InputBox::Typing));
}

#[test]
fn 空輸入框但含處理中標記直接是_busy() {
    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.set_status_gap(Duration::from_millis(5));
    // 真機處理中：輸入框仍空，右側有 [stop]，底列換成取消快捷鍵。不等第二次。
    *rig.runner.inner.screen.borrow_mut() = format!(
        "{}\nWaiting for response… 22s ⇣25.2k [stop]\nShift+Tab:mode │ Ctrl+c:cancel │ Ctrl+x:shortcuts\n",
        real_empty_input_line()
    );
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "busy", "空輸入框加上 [stop] 仍是處理中：{}", st.reason);
    assert!(st.reason.contains("處理中"), "{}", st.reason);
    assert!(st.prompt.is_none());
    assert_eq!((st.cursor_x, st.cursor_y), (Some(1), Some(2)));
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到處理中標記，不必再睡");
    assert_eq!(count_cmd(&rig.runner, "get-text"), 1, "不等第二次取樣");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.set_status_gap(Duration::from_millis(5));
    *rig.runner.inner.screen.borrow_mut() = format!("{}\nShift+Tab:mode │ Ctrl+c:cancel │ Ctrl+x:shortcuts\n", real_empty_input_line());
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "busy", "只有 Ctrl+c:cancel 也是處理中：{}", st.reason);
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "取消快捷鍵也應立刻 busy");
    assert_eq!(count_cmd(&rig.runner, "get-text"), 1);

    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.set_status_gap(Duration::from_millis(5));
    *rig.runner.inner.screen.borrow_mut() = format!(
        "Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\n{}\n22s [stop]\n",
        real_empty_input_line()
    );
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "waiting_user", "信任提問仍優先於處理中標記：{}", st.reason);
    assert_eq!(st.reason, "trust_dialog");
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到提問，不必再睡");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0);
}

/// pi 1.4 的信任提問（#483，照 #475 驗收時擁有者截圖的畫面）：選中那行是「→ 」，其他選項只縮排
const PI_TRUST_SCREEN: &str = "────────────────\n\n Trust project folder?\n C:\\Users\\u\\proj\n\n This allows pi to load .pi settings and resources, install missing project\n packages, and execute project extensions.\n\n → Trust\n   Trust parent folder (C:\\Users\\u)\n   Trust (this session only)\n   Do not trust\n   Do not trust (this session only)\n\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n";

fn pi_rig() -> (Rig, String) {
    let rig = make(default_profiles(), vec![]);
    let argv: Vec<String> = vec!["pi".into()];
    let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &argv, &BTreeMap::new()).unwrap();
    (rig, id)
}

#[test]
fn pi_的信任提問_認得是選單_列出五個選項_游標在第一個_不自動代答() {
    let (rig, id) = pi_rig();
    *rig.runner.inner.screen.borrow_mut() = PI_TRUST_SCREEN.into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "waiting_user", "{}", st.reason);
    let p = st.prompt.expect("附上提問");
    assert_eq!(p.kind, "menu");
    assert_eq!(
        p.options.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(),
        vec!["Trust", "Trust parent folder (C:\\Users\\u)", "Trust (this session only)", "Do not trust", "Do not trust (this session only)"]
    );
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0, "只看不送");
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "pi 讀一次畫面就好");
}

#[test]
fn pi_的提問經確認代答_送往下與_enter_選到第三個_畫面換了就不送() {
    let (rig, id) = pi_rig();
    *rig.runner.inner.screen.borrow_mut() = PI_TRUST_SCREEN.into();
    let a = rig.svc.answer(&id, "menu", 3).unwrap();
    assert_eq!(a.keys, describe_keys(&[AnswerKey::Down, AnswerKey::Down, AnswerKey::Enter]), "選「只信任這一次」");
    *rig.runner.inner.screen.borrow_mut() = "pi  anthropic/claude-sonnet-5-5\n> \n".into();
    assert!(rig.svc.answer(&id, "menu", 3).unwrap_err().contains("不在畫面上"), "提問已經不在：不送");
}

#[test]
fn 行首的箭頭只在_pi_當成選單記號_grok_畫面裡的箭頭當一般文字() {
    // asn真 審 #490：grok／agy 的輸出剛好有「→ 」開頭的行，不能被誤認成選單
    let arrows = " 變更：\n → a.rs 改了\n   b.rs 沒改\n";
    assert!(classify_prompt_for("grok", arrows).is_none(), "grok 的箭頭是一般文字");
    assert!(classify_prompt_for("agy", arrows).is_none());
    assert_eq!(classify_prompt_for("pi", PI_TRUST_SCREEN).map(|p| p.kind), Some("menu"));
    assert!(classify_prompt_for("grok", PI_TRUST_SCREEN).is_none(), "同一個畫面在 grok 的終端也不當選單");
    // 其他記號照舊：grok 的「>」選單兩邊都認得
    let gt = " Pick one\n > Yes\n   No\n";
    assert_eq!(classify_prompt_for("grok", gt).map(|p| p.kind), Some("menu"));
}

#[test]
fn pi_剛開的空白與歡迎畫面_不判信任提問() {
    // #884：剛開、還沒輸出的 pi 不能被當成卡在信任框
    let blank = include_str!("../../../tests/fixtures/trust-negative/pi-blank.txt");
    let welcome = include_str!("../../../tests/fixtures/trust-negative/pi-welcome.txt");
    assert!(classify_prompt_for("pi", blank).is_none(), "空白畫面沒有提問");
    assert!(classify_prompt_for("pi", "").is_none());
    let p = classify_prompt_for("pi", welcome);
    assert!(p.as_ref().is_none_or(|p| p.kind != "trust_dialog" && p.kind != "menu"), "歡迎畫面不是提問：{:?}", p.map(|p| p.kind));
}

#[test]
fn pi_沒有提問時說忙閒看名單_不猜() {
    let (rig, id) = pi_rig();
    *rig.runner.inner.screen.borrow_mut() = "pi  anthropic/claude-sonnet-5-5\n> \n".into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!((st.state.as_str(), st.reason.as_str()), ("unknown", PI_STATE_ELSEWHERE));
    assert!(st.prompt.is_none());
}

#[test]
fn 信任提問是_waiting_user且不代答() {
    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.set_status_gap(Duration::from_millis(5));
    // 真機：最後一行是版本標題，提問在上面。信任提問優先於輸入框。
    *rig.runner.inner.screen.borrow_mut() = format!("Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\n{}\nGrok Build  1.0.70\n", real_empty_input_line());
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "waiting_user");
    assert_eq!(st.reason, "trust_dialog");
    let p = st.prompt.expect("waiting_user 要附上提問");
    assert_eq!(p.kind, "trust_dialog");
    assert!(p.text.contains("Do you trust the contents of this directory"), "{}", p.text);
    assert!(!p.text.chars().any(|c| c.is_control()), "原文去掉控制字元");
    assert_eq!(p.options.iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), vec![(1, "Yes, proceed"), (2, "No, quit")]);
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0, "信任提問不可代答，也不能送任何字");
    assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x == "y" || x == "n")));
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到提問，不必再睡");

    *rig.runner.inner.screen.borrow_mut() = "Grok Build  1.0.70\n".into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown", "沒有信任提問、也沒有輸入框時仍是 unknown");
    assert!(st.prompt.is_none());
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screens.borrow_mut() = vec![
        "Grok Build  1.0.70\n".into(),
        "Do you trust the contents of this directory?\nGrok Build  1.0.70\n".into(),
    ];
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "waiting_user", "第二次才出現提問也不能當成 busy");
    assert_eq!(st.reason, "trust_dialog");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = "Do you trust the contents of this directory?\n".into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown", "agy 沒有這條規則");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0);
    assert!(!rig.runner.args().iter().any(|a| a.iter().any(|x| x == "get-text")));
}

#[test]
fn 使用者確認後才代送信任提問的按鍵() {
    let trust = "Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\nGrok Build  1.0.70\n";
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = trust.into();
    let got = rig.svc.answer(&id, "trust_dialog", 1).unwrap();
    assert_eq!(got.keys, "y");
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent, vec![vec!["cli".to_string(), "--no-auto-start".into(), "send-text".into(), "--pane-id".into(), "7".into(), "--no-paste".into(), "y".into()]]);
    let trace = rig.runner.inner.trace.borrow().clone();
    assert_eq!(trace[trace.len() - 2], "run:get-text", "送出前要先讀畫面：{trace:?}");
    assert_eq!(trace[trace.len() - 1], "run:send-text");
    assert_cli_uses_socket(&rig.runner);
    let got = rig.svc.answer(&id, "trust_dialog", 2).unwrap();
    assert_eq!(got.keys, "n");
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("n"));
    assert!(!sent.iter().any(|a| a.iter().any(|x| x == "\r")), "信任提問只送單一字，不另外送 Enter");

    *rig.runner.inner.screen.borrow_mut() = "Grok Build  1.0.70\n".into();
    let before = count_cmd(&rig.runner, "send-text");
    let err = rig.svc.answer(&id, "trust_dialog", 1).unwrap_err();
    assert!(err.contains("不在畫面"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "提示不在就不可送字");

    let before = rig.runner.args().len();
    let err = rig.svc.answer(&id, "\u{1b}[A", 1).unwrap_err();
    assert!(err.contains("不認得"), "{err}");
    assert_eq!(rig.runner.args().len(), before, "控制碼字串不能當成提示種類");
    let err = rig.svc.answer(&id, "something_else", 1).unwrap_err();
    assert!(err.contains("不認得"), "{err}");
    assert_eq!(rig.runner.args().len(), before, "未知提示種類不可呼叫 WezTerm");
    let err = rig.svc.answer(&id, "unknown_prompt", 1).unwrap_err();
    assert!(err.contains("不認得"), "{err}");
    assert_eq!(rig.runner.args().len(), before, "解析不出的提問不能代答");

    *rig.runner.inner.screen.borrow_mut() = trust.into();
    let before = count_cmd(&rig.runner, "send-text");
    let err = rig.svc.answer(&id, "trust_dialog", 3).unwrap_err();
    assert!(err.contains("沒有這個選項"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "編號超出選項不可送字");
    let err = rig.svc.answer(&id, "trust_dialog", 0).unwrap_err();
    assert!(err.contains("沒有這個選項"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before);

    let before = rig.runner.args().len();
    let err = rig.svc.answer("999", "trust_dialog", 1).unwrap_err();
    assert!(err.contains("沒有這個終端"), "{err}");
    assert_eq!(rig.runner.args().len(), before, "未知編號不可送字");
}

#[test]
fn 按鍵只由固定對照表產生且拒絕控制碼() {
    assert_eq!(encode_keys(&[AnswerKey::Up]).unwrap(), "\u{1b}[A");
    assert_eq!(encode_keys(&[AnswerKey::Down]).unwrap(), "\u{1b}[B");
    assert_eq!(encode_keys(&[AnswerKey::Enter]).unwrap(), "\r");
    assert_eq!(encode_keys(&[AnswerKey::Esc]).unwrap(), "\u{1b}");
    assert_eq!(encode_keys(&[AnswerKey::Char('y')]).unwrap(), "y");
    assert_eq!(encode_keys(&[AnswerKey::Char('n')]).unwrap(), "n");
    for bad in ['\u{1b}', '[', ' ', '中', '\r'] {
        let err = encode_keys(&[AnswerKey::Char(bad)]).unwrap_err();
        assert!(err.contains("英數字元"), "{bad:?} {err}");
    }
    let long = vec![AnswerKey::Down; MAX_ANSWER_KEYS + 1];
    assert!(encode_keys(&long).unwrap_err().contains("太長"));
}

/// grok 的閒置底部（輸入框＋版本標題）
fn grok_idle_tail() -> String {
    format!("{}\nGrok Build  1.0.70\n", real_empty_input_line())
}

#[test]
fn 畫面內容長得像提問_底下還有輸入框或狀態列_不算提問() {
    let tail = include_str!("../../../tests/fixtures/term-screens/pi-idle.txt");
    for body in [
        "回覆：\n > Yes\n   No\n",
        "回覆：\n > Yes\n   No\n\n > Allow\n   Deny\n",
        "回覆：\n ● 第一點\n ○ 第二點\n",
        "紀錄：Do you trust the contents of this directory? (Yes, proceed y / No, quit n)\n",
    ] {
        let grok = format!("{body}\n{}", grok_idle_tail());
        assert!(classify_prompt_for("grok", &grok).is_none(), "grok：{body}");
        let pi = format!("{body}\n{tail}");
        assert!(classify_prompt_for("pi", &pi).is_none(), "pi：{body}");
    }
    // 信任句在回覆裡，下面還有很多行
    let long = format!("Do you trust the contents of this directory\n一\n二\n三\n四\n{}", grok_idle_tail());
    assert!(classify_prompt_for("grok", &long).is_none());
}

#[test]
fn 真的提問在底部_上方有長得像選單的舊內容也認得() {
    let real = format!("舊回覆：\n > Allow\n   Deny\n\n Pick one\n > Yes\n   No\n\n enter select\n");
    let p = classify_prompt_for("grok", &real).unwrap();
    assert_eq!((p.kind, p.options.len(), p.cursor), ("menu", 2, 1));
    assert_eq!(p.options[0].label, "Yes");
    let pi = classify_prompt_for("pi", include_str!("../../../tests/fixtures/term-screens/pi-trust-folder.txt")).expect("真實畫面");
    assert_eq!(pi.kind, "menu");
}

#[test]
fn 選單從游標起算且步數與長度有上限() {
    let menu = "Pick one\n  Alpha\n> Beta\n  Gamma\n";
    let parsed = classify_prompt(menu).expect("兩項以上且恰好一個游標");
    assert_eq!(parsed.kind, "menu");
    assert_eq!(parsed.text, "Pick one");
    assert_eq!(parsed.cursor, 2);
    assert_eq!(parsed.options.iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), vec![(1, "Alpha"), (2, "Beta"), (3, "Gamma")]);

    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = menu.into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "waiting_user");
    assert_eq!(st.reason, "menu");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0, "看出選單也不代答");
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就看到選單，不必再睡");

    let got = rig.svc.answer(&id, "menu", 3).unwrap();
    assert_eq!(got.keys, "Down×1 + Enter", "游標在第 2 項，選第 3 項只往下一格");
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\u{1b}[B\r"));
    assert_ne!(wezterm::flatten_line("\u{1b}[B\r"), "\u{1b}[B\r", "壓行會丟掉方向鍵，代答不能走那條");
    let got = rig.svc.answer(&id, "menu", 1).unwrap();
    assert_eq!(got.keys, "Up×1 + Enter");
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\u{1b}[A\r"));
    let got = rig.svc.answer(&id, "menu", 2).unwrap();
    assert_eq!(got.keys, "Enter");
    let sent: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).collect();
    assert_eq!(sent.last().unwrap().last().map(String::as_str), Some("\r"));

    let before = count_cmd(&rig.runner, "send-text");
    let err = rig.svc.answer(&id, "menu", 4).unwrap_err();
    assert!(err.contains("沒有這個選項"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "n 越界不送字");

    *rig.runner.inner.screen.borrow_mut() = "grok>\n".into();
    let err = rig.svc.answer(&id, "menu", 2).unwrap_err();
    assert!(err.contains("不在畫面"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "提示消失不送字");

    let mut far = String::from("> One\n");
    for i in 2..=22 {
        far.push_str(&format!("  Item{i}\n"));
    }
    *rig.runner.inner.screen.borrow_mut() = far;
    let err = rig.svc.answer(&id, "menu", 22).unwrap_err();
    assert!(err.contains("往下"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "往下超過 20 步不送字");
    let got = rig.svc.answer(&id, "menu", 21).unwrap();
    assert_eq!(got.keys, "Down×20 + Enter");

    let mut tall = String::new();
    for i in 1..33 {
        tall.push_str(&format!("  Item{i}\n"));
    }
    tall.push_str("> Last\n");
    *rig.runner.inner.screen.borrow_mut() = tall;
    let before = count_cmd(&rig.runner, "send-text");
    let err = rig.svc.answer(&id, "menu", 1).unwrap_err();
    assert!(err.contains("太長"), "{err}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "序列超過長度上限不送字");

    let messy = "> Alpha\n> Beta\n";
    assert_eq!(classify_prompt(messy).unwrap().kind, "unknown_prompt");
    assert!(classify_prompt(messy).unwrap().options.is_empty());
    *rig.runner.inner.screen.borrow_mut() = messy.into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "waiting_user");
    assert_eq!(st.prompt.unwrap().kind, "unknown_prompt");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "解析不出也不代答");

    let bullets = "● Yes, proceed\n○ No, quit\n";
    let parsed = classify_prompt(bullets).unwrap();
    assert_eq!(parsed.kind, "menu");
    assert_eq!(parsed.cursor, 1);
    assert_eq!(parsed.options[1].label, "No, quit");
}

#[test]
fn 畫面沒變但不是輸入框就是_unknown() {
    let mut rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    rig.svc.set_status_gap(Duration::from_millis(5));
    *rig.runner.inner.screen.borrow_mut() = "仍在想\n".into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown", "畫面停住但沒有輸入框，不能猜成閒置");
    assert!(st.reason.contains("輸入框"), "{}", st.reason);
    assert_ne!(st.state, "idle");

    *rig.runner.inner.screen.borrow_mut() = format!("{}\nGrok Build  1.0.70\n", real_typed_input_line());
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown", "輸入框裡有字，保守不當成閒置");
    assert!(st.reason.contains("有文字"), "{}", st.reason);
    assert_eq!(count_cmd(&rig.runner, "send-text"), 0);

    *rig.runner.inner.screen.borrow_mut() = "│ ❯ /\n".into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown", "選單開著時輸入框是斜線，不是空框");
    assert!(st.reason.contains("有文字"), "{}", st.reason);
    assert_ne!(st.state, "idle");
}

#[test]
fn 讀取失敗是_unknown且不結束() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.fail_substr.borrow_mut() = Some("get-text".into());
    *rig.runner.inner.screen.borrow_mut() = "grok>\n".into();
    let st = rig.svc.status(&id).unwrap();
    assert_eq!(st.state, "unknown");
    assert!(st.reason.contains("無法判斷"), "{}", st.reason);
    assert!(rig.runner.inner.sleeps.borrow().is_empty(), "第一次就失敗不必再睡");
    assert!(rig.runner.killed().is_empty());
    assert_eq!(rig.svc.list()[0].id, id, "讀取失敗不影響對照表");
}

#[test]
fn 改名只吃自己的編號並檢查長度與字元() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let before = count_cmd(&rig.runner, "set-tab-title");
    let long = "好".repeat(61);
    for bad in ["", "   ", "a\nb", "a\tb", long.as_str()] {
        let err = rig.svc.rename(&id, bad).unwrap_err();
        assert!(err.contains("標題"), "{bad:?}: {err}");
    }
    assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before, "不合法標題不可呼叫 set-tab-title");
    rig.svc.rename(&id, "  擁有者  ").unwrap();
    let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
    assert_eq!(titles.last().unwrap(), &vec!["cli".to_string(), "--no-auto-start".into(), "set-tab-title".into(), "--pane-id".into(), "7".into(), "ASN:1 擁有者".into()]);
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(v["terms"][0]["title"], "ASN:1 擁有者");
    let ok = "名".repeat(60);
    rig.svc.rename(&id, &ok).unwrap();
    let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
    assert!(titles.last().unwrap().last().unwrap().ends_with(&ok));
    assert_cli_uses_socket(&rig.runner);
}

#[test]
fn 設定標題失敗就結束視窗且不留下編號() {
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
    let err = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap_err();
    assert!(err.contains("標題"), "{err}");
    assert!(rig.svc.list().is_empty());
    assert_eq!(rig.runner.killed(), vec![42], "標題沒設上就要結束剛開的視窗");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(v["terms"].as_array().unwrap().is_empty());
}

#[test]
fn 對照表寫不了就不啟動() {
    let dir = tempfile::tempdir().unwrap();
    let canon = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
    let cwd = canon.to_string_lossy().into_owned();
    let config = LaunchConfig {
        profiles: default_profiles(),
        cwd_allow: vec![canon],
        max_per_hour: 6,
    };
    let blocker = dir.path().join("not-dir");
    std::fs::write(&blocker, "x").unwrap();
    let files = Rc::new(RefCell::new(HashSet::from([sock()])));
    let runner = FakeRunner {
        inner: Rc::new(fake_inner(vec![], r#"[{"pane_id":7,"tab_id":1,"is_active":true}]"#.into(), String::new())),
    };
    let view = runner.clone();
    let svc = TermService::fixed(
        WezTermDir {
            gui: Some("W/wezterm-gui.exe".into()),
            cli: "W/wezterm.exe".into(),
        },
        "cfg.lua".into(),
        blocker.join("wezterm-terms.json"),
        "H".into(),
        runner,
        FakeFs { files },
    );
    let err = svc.start("agy", &cwd, &config).unwrap_err();
    assert!(err.contains("對照表"), "{err}");
    assert!(view.args().iter().all(|a| a.first().map(|s| s.as_str() != "start").unwrap_or(true)), "對照表寫不了就不可啟動視窗");
}

#[test]
fn 重啟後標記與建立時間都對才認領且沿用原編號() {
    let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
    let pane7 = one_pane("asn-4", "ASN:4 舊名", 7, 1);
    let pane99 = one_pane("asn-99", "ASN:99", 99, 0);
    let body7 = pane7.trim_start_matches('[').trim_end_matches(']');
    let body99 = pane99.trim_start_matches('[').trim_end_matches(']');
    *rig.runner.inner.list_json.borrow_mut() = format!("[{body7},{body99}]");
    write_store(&rig.store, 7, &row("4", "grok", "1000", r#","cwd":"D:/proj""#));
    rig.svc.reclaim().unwrap();
    let listed = rig.svc.list();
    assert_eq!(listed.len(), 1, "檔案沒有的窗格不可認領");
    assert_eq!(listed[0].id, "4");
    assert_eq!(listed[0].profile, "grok");
    assert_eq!(listed[0].pid, 42);
    assert_eq!(listed[0].started_ms, Some(1_000));
    assert_eq!(listed[0].cwd, "D:/proj", "認領沿用開啟時記下的資料夾");
    assert!(rig.runner.killed().is_empty(), "認領不結束視窗");
    assert_cli_uses_socket(&rig.runner);
    assert_eq!(rig.svc.read("4", 1).unwrap(), "畫面一行");
    let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "get-text")).collect();
    assert!(gets[0].iter().any(|a| a == "7"), "要沿用對上的窗格");
    assert!(gets.iter().all(|a| !a.iter().any(|x| x == "99")));
    let err = rig.svc.stop("4").unwrap_err();
    assert!(err.contains("別的程序"), "{err}");
    assert!(rig.runner.killed().is_empty(), "認領回來的視窗關閉仍要核對建立時間");
    assert_eq!(rig.svc.list().len(), 1);

    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
    write_store(&rig.store, 7, &row("4", "agy", "1000", ""));
    rig.svc.reclaim().unwrap();
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    assert_eq!(id, "8", "編號要從對照表的 next 接著編，不可重複");
}

#[test]
fn 經_pi_開在自帶終端_只帶給的環境_記成_pi_也列進自己開的_gui() {
    let rig = make(default_profiles(), vec![]);
    let env: EnvVars = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
    let argv: Vec<String> = ["pi", "-e", "ext.ts", "--model", "MiniMax-M3"].iter().map(|s| s.to_string()).collect();
    let (id, gui) = rig.svc.start_pi(Path::new(&rig.cwd), &argv, &env).unwrap();
    assert_eq!(gui, 42);
    let listed = rig.svc.list();
    assert_eq!((listed[0].id.as_str(), listed[0].profile.as_str()), (id.as_str(), "pi"));
    assert_eq!(rig.svc.own_gui_pids(), vec![42], "ASN 自己開的：切前後景認得它");
    let calls = rig.runner.inner.calls.borrow();
    let (args, got_env) = calls.iter().find(|(a, _)| a.first().map(String::as_str) == Some("start")).expect("有開視窗");
    assert!(args.ends_with(&argv), "指令與參數原樣交給 WezTerm：{args:?}");
    assert!(args.windows(2).any(|w| w[0] == "--workspace" && w[1] == format!("asn-{id}")));
    assert_eq!(got_env.get("ASN_PI_NAME").map(String::as_str), Some("小皮"));
    assert_eq!(got_env.get("WEZTERM_CONFIG_FILE").map(String::as_str), Some("cfg.lua"), "照樣用隔離的設定檔");
    assert_eq!(got_env.len(), 3, "只帶給的環境（另加隔離設定檔），不繼承 ASN 自己的：{got_env:?}");
}

fn claude_spec(sid: Option<&str>) -> super::super::win_term::WinSpec {
    let mut args: Vec<String> = vec!["-n".into(), "小乙".into()];
    if let Some(s) = sid {
        args.extend(["--resume".to_string(), s.to_string()]);
    }
    let env: EnvVars = [("PATH".to_string(), "C:/bin".to_string())].into();
    super::super::win_term::spec_for("小乙", "C:/bin/claude.exe", &args, false, env)
}

#[test]
fn 上一版的隔離設定_開關開著升級成新版_關著改回空設定_改過的不動() {
    for (hold, want) in [(true, ISOLATED_CONFIG), (false, LEGACY_CONFIG)] {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("wezterm-term.lua");
        std::fs::write(&path, PREV_ISOLATED_CONFIG).unwrap();
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };   // 只寫設定檔，不需要真的程序
        let mut svc = TermService::fixed(wezterm::WezTermDir { gui: Some("g".into()), cli: "c".into() }, path.clone(), d.path().join("t.json"), d.path().into(), runner, wezterm::RealFs);
        svc.set_hold_config(hold);
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), want);
        let mine = "return { exit_behavior = \"Hold\", font_size = 12 }\n";
        std::fs::write(&path, mine).unwrap();
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), mine, "使用者改過的不動");
    }
    assert!(ISOLATED_CONFIG.contains("window_close_confirmation = \"NeverPrompt\"") && ISOLATED_CONFIG.contains("exit_behavior_messaging = \"None\""));
}

#[test]
fn 隔離設定與備援設定都關掉設定檔自動重讀_避免監看一直留下控制代碼() {
    let want = "automatically_reload_config = false";
    assert!(ISOLATED_CONFIG.contains(want), "#2427：設定檔資料夾的 log 一直在寫，自動重讀監看會一直留下控制代碼");
    assert!(with_webgpu(ISOLATED_CONFIG).contains(want), "#2427：備援設定也要關掉自動重讀");
}

#[test]
fn 零點二一零五以前的隔離設定_開關開著升級成新版_關著改回空設定() {
    for (hold, want) in [(true, ISOLATED_CONFIG), (false, LEGACY_CONFIG)] {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("wezterm-term.lua");
        std::fs::write(&path, PREV2_ISOLATED_CONFIG).unwrap();
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
        let mut svc = TermService::fixed(wezterm::WezTermDir { gui: Some("g".into()), cli: "c".into() }, path.clone(), d.path().join("t.json"), d.path().into(), runner, wezterm::RealFs);
        svc.set_hold_config(hold);
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), want, "hold_config={hold}");
    }
}

#[test]
fn 零點二一零五以前的隔離設定多一個鍵_視為使用者改過_不覆蓋() {
    let mine = "return { exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", window_close_confirmation = \"NeverPrompt\", font_size = 12 }\n";
    for hold in [true, false] {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("wezterm-term.lua");
        std::fs::write(&path, mine).unwrap();
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
        let mut svc = TermService::fixed(wezterm::WezTermDir { gui: Some("g".into()), cli: "c".into() }, path.clone(), d.path().join("t.json"), d.path().into(), runner, wezterm::RealFs);
        svc.set_hold_config(hold);
        svc.ensure_config().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), mine, "使用者改過的不動，hold_config={hold}");
    }
}

#[test]
fn 開窗點開的_claude_視窗_對照表寫入_kind_與_session_id_參數原樣() {
    let rig = make(default_profiles(), vec![]);
    let spec = claude_spec(Some("sid-123"));
    let (id, gui) = rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
    assert_eq!(gui, 42);
    let text = std::fs::read_to_string(&rig.store).unwrap();
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    let row = &v["terms"][0];
    assert_eq!(row["id"], serde_json::json!(id));
    assert_eq!(row["kind"], "claude");
    assert_eq!(row["session_id"], "sid-123");
    assert_eq!(row["profile"], "claude");
    assert_eq!(row["started_ms"], 1000, "GUI 的建立時間照樣記下");
    assert_eq!(row["title"], format!("ASN:{id} 小乙"), "分頁標題是 ASN:編號 接名字");
    let calls = rig.runner.inner.calls.borrow();
    let (args, env) = calls.iter().find(|(a, _)| a.first().map(String::as_str) == Some("start")).expect("有開視窗");
    // 夥伴視窗包一層 PowerShell（同 mux）：指令與參數都在包裝腳本裡
    let enc = &args[args.iter().position(|a| a == "-EncodedCommand").expect("有包裝") + 1];
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, enc).unwrap();
    let wide: Vec<u16> = bytes.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let script = String::from_utf16(&wide).unwrap();
    assert!(script.contains(&spec.argv[0]), "{script}");
    assert!(script.contains("sid-123"), "{script}");
    assert!(row["exit_nonce"].as_str().is_some_and(|n| script.contains(&format!("[asn-exit {n} "))), "對照表記的暗號跟腳本一致：{row}");
    assert_eq!(env.get("PATH").map(String::as_str), Some("C:/bin"));
    assert_eq!(env.len(), 2, "只帶給的環境（另加隔離設定檔）：{env:?}");
    drop(calls);
    // 新對話（參數沒有對話編號）：不寫 session_id
    let (_, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(v["terms"][1].get("session_id").is_none());
}

/// 一開就結束（自帶終端、非共用服務那條路徑）：同樣回「程式自己結束」，不套「沒能登記視窗」那句；原文進 log、畫面不放
#[test]
fn 開窗點_夥伴一開就結束_回exited_畫面白話_原文進log() {
    use super::super::win_term::WinOpenError;
    TEST_NONCE.with(|n| *n.borrow_mut() = Some("n0nce".to_string()));
    let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    *rig.runner.inner.screen.borrow_mut() = "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID to choose from existing sessions.\n\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n".into();
    TEST_LOG.with(|l| l.borrow_mut().clear());
    let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap_err();
    let WinOpenError::Exited(m) = e else { panic!("應該是 Exited（程式自己結束），不是登記失敗：{e:?}") };
    assert!(m.starts_with("小乙 一開就結束了（結束碼 1），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。"), "{m}");
    assert!(!m.contains("沒能登記") && !m.contains("ERROR") && !m.contains("asn-exit"), "{m}");
    let log = TEST_LOG.with(|l| l.borrow().join("\n"));
    assert!(log.contains("ERROR: No saved session found with ID 測試名."), "原文進 log：{log}");
    assert!(!log.contains("n0nce"), "暗號不進 log：{log}");
    assert!(!std::fs::read_to_string(&rig.store).unwrap_or_default().contains("n0nce"), "沒有留下對照表的列");
}

#[test]
fn 舊對照表沒有_kind_與_session_id_照樣讀得進來() {
    let rig = make(default_profiles(), vec![Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-5", "ASN:5", 7, 1);
    write_store(&rig.store, 5, &row("5", "pi", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.list().len(), 1, "舊檔的 pi 照舊認回來、列在終端面板");
    let text = std::fs::read_to_string(&rig.store).unwrap();
    assert!(!text.contains("\"kind\"") && !text.contains("session_id"), "終端面板開的不多寫新欄位：{text}");
}

#[test]
fn 夥伴視窗算_asn_開的_但不進終端面板_也不能讀畫面送字改名() {
    let rig = make(default_profiles(), vec![]);
    let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap();
    assert_eq!(rig.svc.own_gui_pids(), vec![42], "切前景／背景認得它");
    assert_eq!(rig.svc.own_gui_windows(), vec![(42, 1000)], "判斷 ASN 開的：GUI 與建立時間");
    assert!(rig.svc.list().is_empty(), "這一階段不列進終端面板");
    let before = rig.runner.args().len();
    assert!(rig.svc.read(&id, 10).is_err());
    assert!(rig.svc.confirm_send(&id, "x", true).is_err());
    assert!(rig.svc.status(&id).is_err());
    assert!(rig.svc.rename(&id, "改").is_err());
    assert!(rig.svc.stop(&id).is_err(), "也不能從終端面板關");
    assert_eq!(rig.runner.args().len(), before, "拒絕時不下任何 cli");
    assert!(rig.runner.killed().is_empty());
}

fn count_starts(r: &FakeRunner) -> usize {
    r.args().iter().filter(|a| a.first().map(String::as_str) == Some("start")).count()
}

#[test]
fn 開窗點_還沒啟動就失敗是_not_started_可以走退路() {
    use super::super::win_term::WinOpenError;
    // 找不到 WezTerm
    let dir = tempfile::tempdir().unwrap();
    let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
    let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
    let svc = TermService::without_wezterm(dir.path().join("wezterm-terms.json"), "H".into(), runner.clone(), fs);
    assert!(matches!(svc.start_window(dir.path(), &claude_spec(None)), Err(WinOpenError::NotStarted(_))));
    // 執行檔起不來
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.spawn_fail.borrow_mut() = true;
    assert!(matches!(rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)), Err(WinOpenError::NotStarted(_))));
    // 資料夾不存在
    assert!(matches!(rig.svc.start_window(Path::new("Z:/ASN-不存在-xyz"), &claude_spec(None)), Err(WinOpenError::NotStarted(_))));
    assert!(rig.runner.killed().is_empty());
}

#[test]
fn 開窗點_已啟動之後各步驟失敗是_started_不走退路_只開過一次() {
    use super::super::win_term::WinOpenError;
    // 設不了標題，而且收不掉（建立時間不符）
    let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
    let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap_err();
    assert!(matches!(&e, WinOpenError::Started(m) if m.contains("無法設定終端標題") && m.contains("結束剛啟動的視窗也失敗")), "{e:?}");
    assert!(rig.runner.killed().is_empty(), "建立時間不符就不結束");
    assert_eq!(count_starts(&rig.runner), 1);
    assert!(rig.svc.own_gui_pids().is_empty());
    // 讀不到窗格
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    assert!(matches!(rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)), Err(WinOpenError::Started(_))));
    assert_eq!(rig.runner.killed(), vec![42], "建立時間相符的才結束");
    // 視窗裡沒有窗格
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = "[]".into();
    assert!(matches!(rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)), Err(WinOpenError::Started(_))));
    assert_eq!(count_starts(&rig.runner), 1);
}

#[test]
fn 開窗點_已啟動之後對照表寫不進去也是_started() {
    use super::super::win_term::WinOpenError;
    let rig = make(default_profiles(), vec![]);
    // 編號配好之後才把對照表檔換成資料夾：開視窗後的寫入會失敗
    let svc = &rig.svc;
    let store = rig.store.clone();
    *rig.runner.inner.on_list.borrow_mut() = Some(Box::new(move || {
        let _ = std::fs::remove_file(&store);
        let _ = std::fs::create_dir_all(store.join("擋住"));
    }));
    let e = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap_err();
    assert!(matches!(&e, WinOpenError::Started(m) if m.contains("對照表寫入失敗")), "{e:?}");
    assert_eq!(count_starts(&rig.runner), 1);
}

/// 建不起視窗的組合：log 寫那句、sock 一開始不存在、GUI 每次啟動後都量得到建立時間、之後量不到（已退出）。設定檔放在暫存資料夾
fn no_window_rig(started: Vec<Option<u64>>) -> (Rig, PathBuf, TermService<FakeRunner, FakeFs>) {
    let rig = make(default_profiles(), vec![]);
    rig.files.borrow_mut().remove(&sock());
    LOG_TEXTS.with(|m| m.borrow_mut().insert(PathBuf::from("H/.local/share/wezterm/wezterm-gui.exe-log-42.txt"), "ERROR  Failed to create window: The OpenGL implementation is too old
".into()));
    rig.runner.inner.pid_started.borrow_mut().insert(42, started);
    let cfg = rig._dir.path().join("cfg.lua");
    let mut svc = TermService::fixed(
        WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() },
        cfg.clone(),
        rig.store.clone(),
        rig.home.clone(),
        rig.runner.clone(),
        FakeFs { files: rig.files.clone() },
    );
    svc.set_hold_config(true);
    (rig, cfg, svc)
}

#[test]
fn 建不起視窗_換_webgpu_備援設定再開一次_第二次成功就用它() {
    let (rig, cfg, svc) = no_window_rig(vec![Some(1_000), None, Some(1_000)]);
    let files = rig.files.clone();
    *rig.runner.inner.on_spawn.borrow_mut() = Some(Box::new(move |n| {
        if n == 2 {
            files.borrow_mut().insert(sock());
        }
    }));
    let (_, gui) = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
    assert_eq!(gui, 42);
    assert_eq!(count_starts(&rig.runner), 2, "第一次建不起視窗、第二次換設定");
    let cfgs: Vec<String> = rig.runner.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(|s| s == "start").unwrap_or(false)).map(|(_, e)| e.get("WEZTERM_CONFIG_FILE").cloned().unwrap_or_default()).collect();
    assert_eq!(cfgs[0], cfg.to_string_lossy());
    let alt = cfg.with_file_name("cfg-webgpu.lua");
    assert_eq!(cfgs[1], alt.to_string_lossy(), "第二次用備援設定檔");
    assert_eq!(std::fs::read_to_string(&alt).unwrap(), with_webgpu(ISOLATED_CONFIG));
    assert!(!cfg.exists(), "使用者那份（主設定）不被這條路徑碰");
    assert!(rig.runner.killed().is_empty(), "退出的程序不再結束");
}

#[test]
fn 通訊檔先出現_之後才崩潰_也換_webgpu_備援再開一次() {
    // 工作機實測（#595）：GUI 先建好通訊檔、之後才報 OpenGL 建不起視窗而退出
    wezterm::OBSERVE_TICKS.with(|c| c.set(wezterm::full_observe_ticks()));
    let mut started = vec![Some(1_000), Some(1_000), None]; // 第一次：剛開、第一次核對還在、第二次已退出
    started.push(Some(1_000)); // 第二次：剛開
    started.extend(vec![Some(1_000); 10]); // 活過整段觀察
    let (rig, cfg, svc) = no_window_rig(started);
    let files = rig.files.clone();
    *rig.runner.inner.on_spawn.borrow_mut() = Some(Box::new(move |_| {
        files.borrow_mut().insert(sock());
    }));
    let (_, gui) = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
    assert_eq!(gui, 42);
    assert_eq!(count_starts(&rig.runner), 2);
    assert!(cfg.with_file_name("cfg-webgpu.lua").exists(), "第二次用備援設定檔");
}

#[test]
fn 備援設定從隔離設定產生_只多一個_front_end() {
    assert_eq!(with_webgpu(ISOLATED_CONFIG), "return { automatically_reload_config = false, exit_behavior = \"Hold\", exit_behavior_messaging = \"None\", window_close_confirmation = \"NeverPrompt\", front_end = \"WebGpu\" }\n");
    assert_eq!(with_webgpu(LEGACY_CONFIG), "return { front_end = \"WebGpu\" }\n");
    // 隔離設定以後加了別的項目，備援設定要一起有（拿掉 front_end 就等於原本那份）
    let future = "return { exit_behavior = \"Hold\", enable_tab_bar = false }\n";
    assert_eq!(with_webgpu(future).replace(", front_end = \"WebGpu\"", ""), future);
}

#[test]
fn 建不起視窗_備援也不行_是_not_started_可以退到原生主控台() {
    use super::super::win_term::WinOpenError;
    let (rig, _, svc) = no_window_rig(vec![Some(1_000), None, Some(1_000), None]);
    let e = svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap_err();
    assert!(matches!(&e, WinOpenError::NotStarted(m) if m == wezterm::NO_WINDOW_MSG), "{e:?}");
    assert_eq!(count_starts(&rig.runner), 2, "最多重試一次，不無限重開");
    assert!(rig.svc.own_gui_pids().is_empty() && svc.own_gui_pids().is_empty() && svc.list().is_empty(), "沒有登記任何視窗");
}

#[test]
fn 開窗點只收_claude_與_window_資料夾要存在() {
    let rig = make(default_profiles(), vec![]);
    let mut bad = claude_spec(None);
    bad.kind = "agy";
    assert!(rig.svc.start_window(Path::new(&rig.cwd), &bad).is_err());
    assert!(matches!(rig.svc.start_window(Path::new("Z:/ASN-不存在-xyz"), &claude_spec(None)), Err(super::super::win_term::WinOpenError::NotStarted(m)) if m.contains("不存在")));
    let mut empty = claude_spec(None);
    empty.argv.clear();
    assert!(rig.svc.start_window(Path::new(&rig.cwd), &empty).is_err());
    assert!(rig.runner.args().iter().all(|a| a.first().map(String::as_str) != Some("start")), "沒通過就不開視窗");
}

#[test]
fn 收掉夥伴視窗_建立時間相符才關_不符就不動且留在表上_不認得的不關() {
    // 相符：關掉、從表上拿掉
    let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap();
    rig.svc.stop_gui(42).unwrap();
    assert_eq!(rig.runner.killed(), vec![42]);
    assert!(rig.svc.own_gui_pids().is_empty());
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(v["terms"].as_array().unwrap().is_empty(), "對照表也拿掉");
    // 不符：編號已經是別的程序，不關、留在表上
    let rig = make(default_profiles(), vec![Some(1_000), Some(2_000)]);
    rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("s1"))).unwrap();
    assert!(rig.svc.stop_gui(42).unwrap_err().contains("別的程序"));
    assert!(rig.runner.killed().is_empty(), "建立時間不符絕不能關");
    assert_eq!(rig.svc.own_gui_pids(), vec![42]);
    // 不認得的 GUI
    assert!(rig.svc.stop_gui(77).is_err());
    assert!(rig.runner.killed().is_empty());
}

#[test]
fn asn_重開後_claude_視窗_對得上就認回來_帶回_kind_與_session_id() {
    let mut rig = make(default_profiles(), vec![Some(1_000)]);
    rig.svc.set_hold_config(true); // 開關開著才認領夥伴視窗的列
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6 小乙", 7, 1);
    write_store(&rig.store, 6, &row("6", "claude", "1000", r#","kind":"claude","session_id":"s9""#));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.own_gui_windows(), vec![(42, 1000)], "認回來的照樣算 ASN 開的");
    assert!(rig.svc.list().is_empty(), "認回來也不進終端面板");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!((v["terms"][0]["kind"].as_str(), v["terms"][0]["session_id"].as_str()), (Some("claude"), Some("s9")));
    // 建立時間對不上：不認、不關
    let mut rig = make(default_profiles(), vec![Some(2_000)]);
    rig.svc.set_hold_config(true);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6", 7, 1);
    write_store(&rig.store, 6, &row("6", "claude", "1000", r#","kind":"claude""#));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.own_gui_windows().is_empty());
    assert!(rig.runner.killed().is_empty());
}

#[test]
fn 開關關著_夥伴視窗的列不認領_留在檔案裡_不下_cli_pi_的列照舊認() {
    let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6 小乙", 7, 1);
    let claude = row("5", "claude", "1000", r#","kind":"claude","session_id":"s9""#);
    write_store(&rig.store, 7, &format!("{claude},{}", row("6", "pi", "1000", "")));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.own_gui_windows().len(), 1, "只有 pi 的列被認回，claude 列不認領");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    let ids: Vec<&str> = v["terms"].as_array().unwrap().iter().filter_map(|t| t["id"].as_str()).collect();
    assert!(ids.contains(&"5"), "claude 列 parked＝留在檔案裡：{ids:?}");
    assert_eq!(rig.svc.list().len(), 1, "pi 的列照舊認回來（0.1.113 的行為）");
    assert!(rig.runner.killed().is_empty());
}

fn list_calls(r: &FakeRunner) -> usize {
    r.inner.calls.borrow().iter().filter(|(a, _)| a.iter().any(|x| x == "list")).count()
}

/// 兩個窗格的清單（編號 7 是 asn-5、8 是 asn-6）
fn two_panes() -> String {
    format!("[{},{}]", &one_pane("asn-5", "ASN:5", 7, 1)[1..one_pane("asn-5", "ASN:5", 7, 1).len() - 1], &one_pane("asn-6", "ASN:6", 8, 1)[1..one_pane("asn-6", "ASN:6", 8, 1).len() - 1])
}

#[test]
fn 重開認領_同一個通訊檔的多列只讀一次清單_結果跟逐列讀一樣() {
    let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = two_panes();
    let r5 = row("5", "pi", "1000", "");
    let r6 = row("6", "pi", "1000", "").replace(r#""pane_id":7"#, r#""pane_id":8"#);
    write_store(&rig.store, 7, &format!("{r5},{r6}"));
    rig.svc.reclaim().unwrap();
    assert_eq!(list_calls(&rig.runner), 1, "兩列同一個通訊檔：只下一次 list");
    let mut ids: Vec<String> = rig.svc.list().iter().map(|t| t.id.clone()).collect();
    ids.sort();
    assert_eq!(ids, vec!["5".to_string(), "6".to_string()], "兩列都認回來");
}

#[test]
fn 重開認領_不同通訊檔各讀一次() {
    let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    rig.files.borrow_mut().insert(wezterm::sock_path(Path::new("H"), 43));
    *rig.runner.inner.list_json.borrow_mut() = two_panes();
    let r5 = row("5", "pi", "1000", "");
    let r6 = row("6", "pi", "1000", "").replace(r#""pane_id":7"#, r#""pane_id":8"#).replace(r#""pid":42"#, r#""pid":43"#);
    write_store(&rig.store, 7, &format!("{r5},{r6}"));
    rig.svc.reclaim().unwrap();
    assert_eq!(list_calls(&rig.runner), 2, "兩個通訊檔各一次");
    assert_eq!(rig.svc.list().len(), 2);
}

#[test]
fn 重開認領_讀清單失敗_同檔的列都留著_只下一次() {
    let rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    let r5 = row("5", "pi", "1000", "");
    let r6 = row("6", "pi", "1000", "").replace(r#""pane_id":7"#, r#""pane_id":8"#);
    write_store(&rig.store, 7, &format!("{r5},{r6}"));
    rig.svc.reclaim().unwrap();
    assert_eq!(list_calls(&rig.runner), 1);
    assert!(rig.svc.list().is_empty());
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(v["terms"].as_array().unwrap().len(), 2, "兩列都 parked 留在檔案裡");
}

#[test]
fn 背景夥伴人數_查詢間隔是_300_秒() {
    assert_eq!(BACKGROUND_PARTNER_POLL_SECS, 300);
    let src = crate::settings::src_scan::module_source("launch/term.rs");
    let f = src.split("pub fn start_background_partner_watch").nth(1).unwrap().split("\npub fn ").next().unwrap();
    assert!(f.contains("from_secs(BACKGROUND_PARTNER_POLL_SECS)") && !f.contains("from_secs(60)"), "間隔要用常數、不是寫死的 60 秒");
    assert!(f.contains("n == BG_NONE") && f.contains("return;"), "沒有夥伴就停止的行為要留著");
}

#[test]
fn 經_pi_只開得了_pi_資料夾要存在() {
    let rig = make(default_profiles(), vec![]);
    let env = BTreeMap::new();
    let not_pi: Vec<String> = ["cmd.exe", "/c", "echo"].iter().map(|s| s.to_string()).collect();
    assert!(rig.svc.start_pi(Path::new(&rig.cwd), &not_pi, &env).unwrap_err().contains("不是 pi"));
    assert!(rig.svc.start_pi(Path::new(&rig.cwd), &[], &env).is_err());
    let pi: Vec<String> = vec!["pi".into()];
    assert!(rig.svc.start_pi(Path::new("Z:/ASN-不存在-xyz"), &pi, &env).unwrap_err().contains("不存在"));
    assert!(rig.svc.list().is_empty());
    assert!(rig.runner.args().iter().all(|a| a.first().map(String::as_str) != Some("start")), "沒通過就不開視窗");
}

#[test]
fn asn_重開後_pi_的自帶終端_對得上就認回來_對不上就不認也不關() {
    // 認回來：標記與建立時間都對
    let rig = make(default_profiles(), vec![Some(1_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-5", "ASN:5", 7, 1);
    write_store(&rig.store, 5, &row("5", "pi", "1000", r#","cwd":"D:/proj""#));
    rig.svc.reclaim().unwrap();
    let listed = rig.svc.list();
    assert_eq!((listed.len(), listed[0].profile.as_str()), (1, "pi"));
    assert_eq!(rig.svc.own_gui_pids(), vec![42], "認回來的照樣能切前後景");
    // 認不回來：建立時間對不上（程序編號可能已經是別人的）
    let rig = make(default_profiles(), vec![Some(2_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-5", "ASN:5", 7, 1);
    write_store(&rig.store, 5, &row("5", "pi", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty());
    assert!(rig.svc.own_gui_pids().is_empty(), "認不回來就不算 ASN 開的：不能切（照實說），也不當成使用者的去動它");
    assert!(rig.runner.killed().is_empty(), "也不能因此關掉它");
}

#[test]
fn 建立時間不同或程序已不在就不認領且不結束() {
    let rig = make(default_profiles(), vec![Some(2_000), Some(2_000)]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
    write_store(&rig.store, 1, &row("1", "grok", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty(), "建立時間不同不可認領");
    assert!(rig.runner.killed().is_empty(), "建立時間不同不可結束");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(v["terms"].as_array().unwrap().is_empty(), "對不上的紀錄要從對照表拿掉，避免以後指到別人的程序");

    let rig = make(default_profiles(), vec![None]);
    *rig.runner.inner.proc_dead.borrow_mut() = true; // 程序確定已結束（查不到建立時間、而且不在了）才算不在
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
    write_store(&rig.store, 1, &row("1", "agy", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty());
    assert!(rig.runner.killed().is_empty(), "程序已經不在也不可結束");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert!(v["terms"].as_array().unwrap().is_empty());
}

#[test]
fn 通訊檔不見就不認領且不執行_cli() {
    let src = include_str!("../term_reclaim.rs");
    let head = src.split("fn reclaim_row(").nth(1).unwrap().split("\n/// 啟動後在背景").next().unwrap();
    let exists_at = head.find("self.fs.exists(&sock)").expect("認領要先看通訊檔");
    let list_at = head.find(".list(&sock)").expect("認領要 list");
    assert!(exists_at < list_at, "要先確認通訊檔再 list");

    let rig = make(default_profiles(), vec![]);
    assert!(rig.files.borrow_mut().remove(&sock()));
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
    write_store(&rig.store, 3, &row("1", "grok", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty(), "通訊檔不在不可放進對照表");
    assert!(rig.runner.args().is_empty(), "通訊檔不在不可執行 cli");
    assert!(rig.runner.killed().is_empty());
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(v["terms"][0]["id"], "1", "這次看不到就留著，下次再試");
    assert_eq!(v["next"], 3);
}

#[test]
fn 辨識不出來的一律不認領也不結束() {
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-3", "ASN:3", 7, 1);
    write_store(&rig.store, 3, &row("3", "claude", "1000", r#","sock":"/tmp/not-ours""#));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().iter().all(|s| s.profile != "claude"));
    assert!(rig.svc.list().is_empty());
    assert!(rig.runner.args().is_empty(), "非白名單不可執行 cli");
    assert!(rig.runner.killed().is_empty());

    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "ASN:12", 7, 1);
    write_store(&rig.store, 1, &row("1", "agy", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty(), "ASN:12 不是 ASN:1");
    assert!(rig.runner.killed().is_empty());

    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "ASN:1foo", 7, 1);
    write_store(&rig.store, 1, &row("1", "agy", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty(), "ASN:1foo 不是 ASN:1");
    assert!(rig.runner.killed().is_empty());

    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "cmd.exe", 7, 1);
    write_store(&rig.store, 1, &row("1", "grok", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty(), "workspace 與分頁標題都不是我們的就不可認領");
    assert!(rig.runner.killed().is_empty());

    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "ASN:1 擁有者", 7, 1);
    write_store(&rig.store, 1, &row("1", "grok", "1000", ""));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.list().len(), 1, "分頁標題前綴對上就可以認領，不必再猜 workspace");
    assert_eq!(rig.svc.list()[0].id, "1");
    assert!(rig.runner.killed().is_empty());
}

#[test]
fn 認領重算通訊路徑不採用檔案裡的路徑() {
    let rig = make(default_profiles(), vec![]);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "", 7, 3);
    write_store(&rig.store, 1, &row("1", "agy", "1000", r#","sock":"/tmp/not-ours""#));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.list().len(), 1, "只有 workspace 標記也要認領");
    assert_cli_uses_socket(&rig.runner);
    let calls = rig.runner.inner.calls.borrow();
    assert!(calls.iter().all(|(_, env)| env.get("WEZTERM_UNIX_SOCKET").map(String::as_str) != Some("/tmp/not-ours")));
    assert!(calls
        .iter()
        .filter(|(a, _)| a.first().map(|s| s == "cli").unwrap_or(false))
        .all(|(_, env)| { env.get("WEZTERM_UNIX_SOCKET").map(String::as_str) == Some(sock().to_string_lossy().as_ref()) }));
}

#[test]
fn 對照表版本不對或找不到程式就不碰檔案也不結束() {
    let rig = make(default_profiles(), vec![]);
    let foreign = r#"{"version":2,"next":3,"terms":[{"id":"1","profile":"grok","pid":42,"started_ms":1000,"pane_id":7,"workspace":"asn-1","title":"ASN:1"}]}"#;
    std::fs::write(&rig.store, foreign).unwrap();
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 7, 1);
    rig.svc.reclaim().unwrap();
    assert!(rig.svc.list().is_empty());
    assert!(rig.runner.killed().is_empty());
    assert!(rig.runner.args().is_empty());
    assert_eq!(std::fs::read_to_string(&rig.store).unwrap(), foreign, "不認得的版本不可覆蓋");

    std::fs::write(&rig.store, "{").unwrap();
    let err = rig.svc.reclaim().unwrap_err();
    assert!(err.contains("對照表"), "{err}");
    assert!(rig.runner.killed().is_empty());
    assert_eq!(std::fs::read_to_string(&rig.store).unwrap(), "{");

    let dir = tempfile::tempdir().unwrap();
    let store = dir.path().join("wezterm-terms.json");
    let body = format!(r#"{{"version":1,"next":1,"terms":[{}]}}"#, row("1", "grok", "1000", ""));
    std::fs::write(&store, &body).unwrap();
    let runner = FakeRunner {
        inner: Rc::new(fake_inner(vec![Some(1_000)], one_pane("asn-1", "ASN:1", 7, 1), "畫面".into())),
    };
    let view = runner.clone();
    let files = Rc::new(RefCell::new(HashSet::from([sock()])));
    let svc = TermService::without_wezterm(store.clone(), "H".into(), runner, FakeFs { files });
    svc.reclaim().unwrap();
    assert!(svc.list().is_empty());
    assert!(view.killed().is_empty());
    assert!(view.args().is_empty(), "找不到 WezTerm 不可執行 cli");
    assert_eq!(std::fs::read_to_string(&store).unwrap(), body);
}

fn wezterm_file_url(canon: &Path) -> String {
    // Windows 的 canonicalize 會帶 \\?\ 前綴；WezTerm 實際回報的是 file:///C:/…/（真機核對過），所以先拿掉
    let s = canon.to_string_lossy();
    let p = s.trim_start_matches(r"\\?\").replace('\\', "/");
    if p.starts_with('/') {
        format!("file://{p}")
    } else {
        format!("file:///{p}")
    }
}

fn adopt_pane_json(pane_id: u64, title: &str, cwd: &str, active: bool) -> String {
    format!(
        r#"[{{"pane_id":{pane_id},"tab_id":1,"is_active":{active},"title":"{title}","cwd":"{cwd}","cursor_x":1,"cursor_y":2}}]"#,
        active = if active { "true" } else { "false" }
    )
}

fn install_gui_sock(home: &Path, pid: u32, files: &Rc<RefCell<HashSet<PathBuf>>>) {
    let guidir = home.join(".local").join("share").join("wezterm");
    std::fs::create_dir_all(&guidir).unwrap();
    std::fs::write(guidir.join(format!("gui-sock-{pid}")), b"").unwrap();
    files.borrow_mut().insert(wezterm::sock_path(home, pid));
}

fn make_adopt(pid: u32, pane_id: u64, title: &str, active: bool) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let store = dir.path().join("wezterm-terms.json");
    let canon = canonical_launch_cwd(&dir.path().to_string_lossy()).unwrap();
    let cwd = canon.to_string_lossy().into_owned();
    let cwd_url = wezterm_file_url(&canon);
    let list_json = adopt_pane_json(pane_id, title, &cwd_url, active);
    let config = LaunchConfig {
        profiles: default_profiles(),
        cwd_allow: vec![canon],
        max_per_hour: 6,
    };
    let files = Rc::new(RefCell::new(HashSet::new()));
    install_gui_sock(&home, pid, &files);
    let fs = FakeFs { files: files.clone() };
    let runner = FakeRunner {
        inner: Rc::new(fake_inner(vec![Some(1_000)], list_json, String::new())),
    };
    let wdir = WezTermDir {
        gui: Some(PathBuf::from("W/wezterm-gui.exe")),
        cli: PathBuf::from("W/wezterm.exe"),
    };
    files.borrow_mut().insert(wdir.gui.clone().unwrap());
    files.borrow_mut().insert(wdir.cli.clone());
    let svc = TermService::fixed(wdir, dir.path().join("wezterm-term.lua"), store.clone(), home.clone(), runner.clone(), fs);
    *svc.test_launch_config.lock().unwrap() = Some(config.clone());
    Rig {
        _dir: dir,
        home,
        cwd,
        config,
        svc,
        runner,
        files,
        store,
    }
}

#[test]
fn 接手_只列已知_cli_建立時間不符_窗格重用_使用者閒置不足_拒絕() {
    let rig = make_adopt(100, 9, "grok.exe", false);
    let cwd_url = wezterm_file_url(Path::new(&rig.cwd));
    assert!(rig.svc.adopt(100, 9, 2_000, &rig.config).unwrap_err().contains("建立時間"));
    let cands = rig.svc.adopt_candidates(&rig.config).unwrap();
    assert!(cands.iter().any(|c| c.profile == "grok" && c.cwd_authorized));
    assert!(!cands.iter().any(|c| c.profile == "cmd"));
    let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    assert!(rig.svc.list()[0].adopted);
    rig.svc.unlock_adopted(&id, false, true).unwrap();
    *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(4, 9);
    let busy = rig.svc.confirm_send(&id, "x", false).unwrap_err();
    assert!(busy.contains("焦點與輸入都在這個窗格"), "{busy}");
    *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(4, 99);
    assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("剛操作過 WezTerm"));
    *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(6, 99);
    assert!(rig.svc.confirm_send(&id, "x", false).is_ok());
    *rig.runner.inner.list_clients_json.borrow_mut() = list_clients_json_with_idle(5, 9);
    assert!(rig.svc.confirm_send(&id, "y", false).is_ok());
    *rig.runner.inner.list_json.borrow_mut() = adopt_pane_json(99, "grok.exe", &cwd_url, false);
    assert!(rig.svc.read(&id, 5).unwrap_err().contains("窗格"));
}

#[test]
fn 接手_list_clients_失敗或缺欄位_寫入一律拒絕() {
    let rig = make_adopt(100, 9, "grok.exe", false);
    let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    rig.svc.unlock_adopted(&id, true, true).unwrap();
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list-clients".into());
    assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("list-clients"));
    *rig.runner.inner.fail_substr.borrow_mut() = None;
    *rig.runner.inner.list_clients_json.borrow_mut() = "[]".into();
    assert!(rig.svc.answer(&id, "trust_dialog", 1).unwrap_err().contains("client"));
    *rig.runner.inner.list_clients_json.borrow_mut() = r#"[{"pid":1}]"#.into();
    assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("idle_time"));
    *rig.runner.inner.list_clients_json.borrow_mut() = "not json".into();
    assert!(rig.svc.confirm_send(&id, "x", false).unwrap_err().contains("解析"));
}

#[test]
fn 接手_解除不殺程序_改名拒絕_重啟清空_解鎖只有本機入口() {
    let rig = make_adopt(100, 9, "grok.exe", false);
    let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    assert!(rig.svc.rename(&id, "x").unwrap_err().contains("改名"));
    rig.svc.stop(&id).unwrap();
    assert!(rig.svc.list().is_empty());
    assert!(rig.runner.killed().is_empty(), "解除接手不得 kill");
    let src = crate::settings::src_scan::module_source("launch/term.rs");
    let lib = crate::settings::src_scan::module_source("lib.rs");
    assert!(lib.contains("term_adopt_unlock"));
    assert!(!crate::settings::src_scan::prod_source(&src).contains(".unlock_adopted("));
    assert!(!rig.store.exists(), "接手前不應有對照表檔");
    let id2 = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    assert!(!rig.store.exists(), "接手不得寫對照表檔");
    rig.svc.unlock_adopted(&id2, true, false).unwrap();
    assert!(rig.svc.confirm_send(&id2, "hi", false).unwrap_err().contains("代送"));
    let svc2 = TermService::without_wezterm(rig.store.clone(), rig.home.clone(), rig.runner.clone(), FakeFs { files: rig.files.clone() });
    assert!(svc2.list().is_empty(), "新服務記憶體清空");
}

#[test]
fn 接手_版本不同與_unknown_行程() {
    let rig = make_adopt(100, 9, "grok.exe", false);
    let cwd_url = wezterm_file_url(Path::new(&rig.cwd));
    *rig.runner.inner.version_out.borrow_mut() = "wezterm 20990101-xxxx".into();
    let c = rig.svc.adopt_candidates(&rig.config).unwrap();
    assert!(!c.is_empty());
    assert!(!c[0].version_verified);
    assert!(!c[0].version_note.is_empty());
    let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    rig.svc.unlock_adopted(&id, true, true).unwrap();
    assert!(rig.svc.answer(&id, "trust_dialog", 1).unwrap_err().contains("版本"));
    *rig.runner.inner.list_json.borrow_mut() = adopt_pane_json(9, "vim.exe", &cwd_url, false);
    assert_eq!(rig.svc.status(&id).unwrap().state, "unknown");
    assert!(rig.svc.answer(&id, "menu", 1).unwrap_err().contains("CLI"));
}

/// 真機實測（預設不跑，會在桌面開一個 grok 視窗；不登入、不送字、不呼叫模型）：
/// ASN_WEZTERM_DIR=<隔離副本> ASN_LIVE_GROK=<grok.exe 路徑> cargo test --lib launch::term::tests::live -- --ignored --nocapture
/// 啟動 → list → 改名（再用 wezterm list 看分頁標題與 workspace）→ 讀畫面首行 → status → 模擬 ASN 重啟（新服務用同一份對照表檔 reclaim）→ 用新服務結束視窗。
#[test]
#[ignore]
fn live_start_rename_status_restart_reclaim_stop() {
    let grok = std::env::var("ASN_LIVE_GROK").expect("請設定 ASN_LIVE_GROK");
    let dir = wezterm::locate(&wezterm::RealFs).expect("請設定 ASN_WEZTERM_DIR");
    let tmp = std::env::temp_dir().join(format!("asn-term-live-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let canon = canonical_launch_cwd(&tmp.to_string_lossy()).unwrap();
    let cwd = canon.to_string_lossy().into_owned();
    let mut profiles = HashMap::new();
    profiles.insert("grok".to_string(), profile(&grok, vec!["agent".into(), "stdio".into()]));
    let config = LaunchConfig { profiles, cwd_allow: vec![canon], max_per_hour: 6 };
    let cfg_file = tmp.join("wezterm-term.lua");
    let store = tmp.join("wezterm-terms.json");
    let home = crate::identity::home_dir();
    let mk = || TermService::fixed(dir.clone(), cfg_file.clone(), store.clone(), home.clone(), wezterm::RealRunner, wezterm::RealFs);
    let svc = mk();
    svc.ensure_config().expect("隔離設定");
    let mut stop_with: Option<&TermService<wezterm::RealRunner, wezterm::RealFs>> = Some(&svc);
    let svc2 = mk();
    let result = (|| -> Result<(), String> {
        let id = svc.start("grok", &cwd, &config)?;
        println!("started id={id}");
        std::thread::sleep(Duration::from_millis(2500));
        let listed = svc.list();
        assert_eq!(listed.len(), 1, "list 應該有一個");
        svc.rename(&id, "live 測試")?;
        let w = wezterm::WezTerm::new(dir.clone(), cfg_file.clone(), home.clone(), &wezterm::RealRunner, &wezterm::RealFs);
        let sock = wezterm::sock_path(&home, listed[0].pid);
        let panes = w.list(&sock)?;
        println!("panes: {:?}", panes.iter().map(|p| (p.pane_id, p.tab_title.clone(), p.workspace.clone(), p.title.clone())).collect::<Vec<_>>());
        assert!(panes.iter().any(|p| p.tab_title.starts_with(&format!("ASN:{id} "))), "分頁標題應以 ASN:{id} 開頭");
        let screen = svc.read(&id, 20)?;
        println!("--- grok 畫面（最後 20 行）---
{screen}");
        let st = svc.status(&id)?;
        println!("status: state={} reason={}", st.state, st.reason);
        // 模擬 ASN 重啟：記憶體對照表是空的，靠檔案認領
        assert!(svc2.list().is_empty());
        svc2.reclaim()?;
        let re = svc2.list();
        println!("reclaim 後 list: {:?}", re.iter().map(|t| (t.id.clone(), t.pid)).collect::<Vec<_>>());
        assert_eq!(re.len(), 1, "重啟後應只認回自己的那一個");
        assert_eq!(re[0].id, id);
        assert_eq!(re[0].pid, listed[0].pid);
        stop_with = Some(&svc2);
        svc2.stop(&id)?;
        stop_with = None;
        Ok(())
    })();
    if let Some(s) = stop_with {
        for t in s.list() {
            let _ = s.stop(&t.id);
        }
    }
    let _ = std::fs::remove_dir_all(&tmp);
    result.expect("實測失敗");
}

/// 真機驗收（#313）：隔離 WezTerm ＋ 真的 grok 當「使用者自己開的窗格」。不呼叫模型、不登入。
/// ASN_WEZTERM_DIR=<WezTerm 資料夾> ASN_LIVE_GROK=<grok.exe> cargo test --lib launch::term::tests::live_adopt -- --ignored --nocapture
#[test]
#[ignore]
fn live_adopt_existing_window() {
    use crate::nowin::NoWindow;
    let grok = std::env::var("ASN_LIVE_GROK").expect("請設定 ASN_LIVE_GROK");
    let dir = wezterm::locate(&wezterm::RealFs).expect("請設定 ASN_WEZTERM_DIR");
    let tmp = std::env::temp_dir().join(format!("asn-adopt-live-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let canon = canonical_launch_cwd(&tmp.to_string_lossy()).unwrap();
    let cfg_file = tmp.join("w.lua");
    std::fs::write(&cfg_file, "return {}").unwrap();
    let home = crate::identity::home_dir();
    // 1) 用 WezTerm 自己的命令列開一個「使用者自己開的」視窗（不經過 ASN 的啟動流程）
    let mut gui = std::process::Command::new(dir.gui.as_ref().unwrap()).no_window()
        .args(["--config-file", &cfg_file.to_string_lossy(), "start", "--always-new-process", "--cwd", &tmp.to_string_lossy(), "--", &grok])
        .spawn()
        .expect("開使用者視窗");
    let gui_pid = gui.id();
    std::thread::sleep(Duration::from_millis(4000));
    let mut profiles = HashMap::new();
    profiles.insert("grok".to_string(), profile(&grok, vec!["agent".into(), "stdio".into()]));
    let config = LaunchConfig { profiles, cwd_allow: vec![canon.clone()], max_per_hour: 6 };
    let svc = TermService::fixed(dir.clone(), cfg_file.clone(), tmp.join("wezterm-terms.json"), home.clone(), wezterm::RealRunner, wezterm::RealFs);
    *svc.test_launch_config.lock().unwrap() = Some(config.clone());   // 寫入前核驗讀的是服務自己的啟動設定，測試要把允許清單塞進去
    let result = (|| -> Result<(), String> {
        let cands = svc.adopt_candidates(&config)?;
        println!("候選：{cands:#?}");
        let c = cands.iter().find(|c| c.pid == gui_pid).ok_or("清單裡沒有我開的那個視窗")?.clone();
        assert_eq!(c.profile, "grok");
        assert!(c.cwd_authorized, "資料夾在授權清單內應為 true：{}", c.cwd_raw);
        assert!(c.version_verified, "隨安裝檔的 20240203 應判為已驗證：{}", c.version_note);
        assert!(!cands.iter().any(|x| x.profile == "cmd"), "一般命令列不列出");
        // 2) 接手：只存記憶體
        let id = svc.adopt(c.pid, c.pane_id, c.started_ms, &config)?;
        assert!(svc.list().iter().any(|t| t.id == id && t.adopted));
        assert!(!tmp.join("wezterm-terms.json").exists(), "接手不寫對照表檔");
        // 3) 唯讀：能讀、能看狀態；不解鎖就不能代答／代送
        let st = svc.status(&id)?;
        println!("狀態：{} {} prompt={:?}", st.state, st.reason, st.prompt);
        assert_eq!(st.state, "waiting_user", "新資料夾第一次開 grok 應是信任提問");
        let screen = svc.read(&id, 30)?;
        assert!(screen.contains("Do you trust"), "能讀到畫面");
        assert!(svc.answer(&id, "trust_dialog", 1).is_err(), "沒解鎖不能代答");
        assert!(svc.confirm_send(&id, "x", false).is_err(), "沒解鎖不能代送");
        // 4) 本機解鎖代答；剛開 grok 時 list-clients 的 idle_time 通常 < 5 秒 → 必須被擋
        svc.unlock_adopted(&id, true, false)?;
        // 閒置時間從視窗開起來算：剛開不到 5 秒會被擋（畫面完全不變），超過就放行（這時 y 已經送進去、提問會消失）——兩種都是對的，看時間
        let mut answered = false;
        match svc.answer(&id, "trust_dialog", 1) {
            Err(e) => {
                println!("使用者閒置不足被擋：{e}");
                assert_eq!(svc.read(&id, 30)?, screen, "被擋時畫面完全沒變");
            }
            Ok(a) => {
                println!("閒置已超過 5 秒，放行代答：{}", a.keys);
                answered = true;
            }
        }
        // 5) 探針：另開第二個 WezTerm 視窗搶走焦點（使用者去用別的視窗），再「不經過 ASN 的核驗」直接往 grok 那格送 y，看 grok 處理不處理
        let mut other = std::process::Command::new(dir.gui.as_ref().unwrap()).no_window()
            .args(["--config-file", &cfg_file.to_string_lossy(), "start", "--always-new-process", "--cwd", &tmp.to_string_lossy(), "--", "cmd.exe"])
            .spawn()
            .map_err(|e| e.to_string())?;
        let other_pid = other.id();
        std::thread::sleep(Duration::from_millis(3500));
        let sock = wezterm::sock_path(&home, gui_pid);
        let wz = wezterm::WezTerm::with_default_home(dir.clone(), cfg_file.clone(), &wezterm::RealRunner, &wezterm::RealFs);
        let panes = wz.list(&sock)?;
        println!("探針：grok 那格 is_active={}（它所在的視窗現在沒有焦點）", panes.iter().find(|p| p.pane_id == c.pane_id).map(|p| p.is_active).unwrap_or(false));
        for (name, s) in [("第一個視窗", sock.clone()), ("第二個視窗", wezterm::sock_path(&home, other_pid))] {
            let o = std::process::Command::new(&dir.cli).no_window().env("WEZTERM_UNIX_SOCKET", &s).args(["--config-file", &cfg_file.to_string_lossy(), "cli", "list-clients", "--format", "json"]).output().map_err(|e| e.to_string())?;
            println!("探針：{name} list-clients：{}", String::from_utf8_lossy(&o.stdout).split_whitespace().collect::<Vec<_>>().join(" "));
        }
        if answered {
            std::thread::sleep(Duration::from_millis(3000));
        } else {
            wz.send_bytes(&sock, c.pane_id, "y")?;
            std::thread::sleep(Duration::from_millis(3000));
        }
        let still = svc.read(&id, 30)?.contains("Do you trust the contents");
        println!("探針：視窗沒有焦點時送 y（或已代答）之後，提問還在嗎＝{still}");
        let _ = std::process::Command::new("taskkill").no_window().args(["/T", "/F", "/PID", &other_pid.to_string()]).output();
        let _ = other.wait();
        if still {
            return Err("視窗沒有焦點時送鍵 grok 也沒處理".to_string());
        }
        // 6) 結束＝解除接手：視窗與程序都還活著
        svc.stop(&id)?;
        assert!(svc.list().iter().all(|t| t.id != id), "已解除接手");
        assert!(gui.try_wait().map_err(|e| e.to_string())?.is_none(), "解除接手不能關掉使用者的視窗");
        // 7) 重啟（新服務）：接手清空
        let svc2 = TermService::fixed(dir.clone(), cfg_file.clone(), tmp.join("wezterm-terms.json"), home.clone(), wezterm::RealRunner, wezterm::RealFs);
        assert!(svc2.list().is_empty(), "重啟後不認回接手");
        Ok(())
    })();
    // 只結束自己開的那個視窗（記下的程序編號）
    let _ = std::process::Command::new("taskkill").no_window().args(["/T", "/F", "/PID", &gui_pid.to_string()]).output();
    let _ = gui.wait();
    let _ = std::fs::remove_dir_all(&tmp);
    result.expect("真機驗收失敗");
}

/// B2b：開在共用 mux 裡的行為。開關預設關（其餘測試全部是關著跑的），這裡才打開
mod mux_mode {
    use super::*;
    use crate::launch::mux;

    const MUX_PID: u32 = 4000;

    /// #2424 A：暫存的列重試接回（測試放在 launch/term_reclaim_tests.rs）。
    /// 用 `include!`（路徑相對於這支檔案所在的 launch/）而不是 `#[path]`：`#[path]` 在行內模組裡會穿過不存在的資料夾，Linux 編譯不過
    mod reclaim_retry {
        include!("../term_reclaim_tests.rs");
    }

    /// #2424 B／C：開窗逾時找回窗格、夥伴的終端三種狀態
    /// 同上用 `include!`（路徑相對於 launch/）
    mod spawn_recover {
        include!("../term_spawn_recover_tests.rs");
    }

    /// #2578 S0：夥伴以當掉類結束碼結束（測試放在 launch/term_crash_exit_tests.rs）；
    /// #2479：還沒認到代號的夥伴列結束時要留一行（測試放在 launch/term_keyless_end_tests.rs）
    mod crash_exit { include!("../term_crash_exit_tests.rs"); }
    mod keyless_end { include!("../term_keyless_end_tests.rs"); }

    /// #1818 端到端：終端服務崩潰、ASN 自己還握著它的 handle（程序已結束、建立時間還讀得到）。
    /// 走真的 mux_snapshot（live_pid）→ 監看一輪（run_round）→ 事故、紀錄、通知 → 接回（resume_entries，和重開機接回同一套 run）。
    /// 拿掉 live_pid 的 alive 檢查：崩潰後一直被當活著，沒有事故（紅）；拿掉接回或通知任一段也紅
    #[cfg(feature = "gui")]
    mod t1818 {
        use super::*;
        use crate::bridge::known::{KnownEntry, WindowFacts};
        use crate::launch::auto_resume::{crash_entries, resume_entries, Deps, Login, Status};
        use crate::launch::mux_round::{read_resume_notice, run_round, Round, Sink};
        use crate::launch::mux_watch::{read_notice, Member, ProcHandle, Tracker, Watch, TICK_MS};
        use std::cell::{Cell, RefCell};

        struct Held;
        impl ProcHandle for Held {
            fn exit_code(&self) -> Option<u32> {
                Some(0xC000_00FD)
            }
        }

        #[derive(Default)]
        struct Out {
            records: RefCell<Vec<String>>,
            resumes: RefCell<Vec<(Vec<Member>, bool)>>,
        }
        impl Sink for Out {
            fn open(&self, _pid: u32) -> Option<Box<dyn ProcHandle>> {
                Some(Box::new(Held))
            }
            fn event_text(&self, _pid: Option<u32>) -> Option<String> {
                None
            }
            fn record(&self, line: &str) {
                self.records.borrow_mut().push(line.to_string());
            }
            fn resume(&self, partners: Vec<Member>, resume: bool) {
                self.resumes.borrow_mut().push((partners, resume));
            }
        }

        struct Dp {
            now: Cell<u64>,
            launched: RefCell<Vec<String>>,
            never_up: Vec<String>,
        }
        impl Deps for Dp {
            fn now(&self) -> u64 {
                self.now.get()
            }
            fn sleep(&self, ms: u64) {
                self.now.set(self.now.get() + ms);
            }
            fn free_bytes(&self) -> Option<u64> {
                None
            }
            fn login(&self) -> Login {
                Login::In
            }
            fn live(&self, _e: &KnownEntry) -> bool {
                false
            }
            fn launch(&self, e: &KnownEntry) -> Result<(), String> {
                self.launched.borrow_mut().push(e.name.clone());
                Ok(())
            }
            fn appeared(&self, e: &KnownEntry) -> bool {
                !self.never_up.contains(&e.name)
            }
            fn reveal(&self, _e: &KnownEntry) -> bool {
                false
            }
            fn report(&self, _s: &Status) {}
        }

        fn known(name: &str, n: u32) -> KnownEntry {
            // 代號和對照表的列同一套（見 `test_tag_rows`）：接回照代號挑
            KnownEntry { id: Some(Member::from(name).id), name: name.into(), engine: "claude".into(), facts: WindowFacts { session: format!("0000000{n}-0000-4000-8000-000000000000"), cwd: "D:/w".into(), asn_opened: true, perm: vec![], hidden: false }, seen: 0 }
        }

        /// 開兩位夥伴（小乙、小丙）在共用服務裡
        fn two_partners(rig: &Rig) {
            open_partner(rig);
            *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
            let args: Vec<String> = vec!["-n".into(), "小丙".into(), "--resume".into(), "sid-2".into()];
            let env: EnvVars = [("PATH".to_string(), "C:/bin".to_string())].into();
            let spec = crate::launch::win_term::spec_for("小丙", "C:/bin/claude.exe", &args, false, env);
            rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
            rig.svc.test_tag_rows();
            *rig.runner.inner.list_json.borrow_mut() = format!("[{},{}]", &one_pane("asn-1", "ASN:1", 9, 0)[1..one_pane("asn-1", "ASN:1", 9, 0).len() - 1], &one_pane("asn-2", "ASN:2", 10, 0)[1..one_pane("asn-2", "ASN:2", 10, 0).len() - 1]);
        }

        /// 跑完「活著兩輪、崩潰後三輪」，回（事故, 接收端, 工作資料夾）
        fn crash_rounds(rig: &Rig) -> (Option<crate::launch::mux_watch::Incident>, Out, tempfile::TempDir) {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join(crate::launch::mux_watch::STATE_FILE);
            let (mut w, mut tr, out) = (Watch::default(), Tracker::new(true), Out::default());
            let ctx = Round { state_file: &file, work_dir: dir.path(), uptime_secs: 60 };
            let mut found = None;
            let mut t = 1_000_000u64;
            for _ in 0..2 {
                let o = snap(&rig.svc).unwrap();
                assert_eq!(o.partners.len(), 2, "崩潰前看得到兩位");
                run_round(&mut w, &mut tr, &o, &[], &[], t, &ctx, &out);
                t += TICK_MS;
            }
            // 崩潰：程序結束了，但建立時間還查得到（ASN 握著 handle）
            *rig.runner.inner.proc_dead.borrow_mut() = true;
            for _ in 0..3 {
                let o = snap(&rig.svc).unwrap();
                if let Some(inc) = run_round(&mut w, &mut tr, &o, &[], &[], t, &ctx, &out) {
                    found = Some(inc);
                }
                t += TICK_MS;
            }
            (found, out, dir)
        }

        fn resume_all(dir: &Path, partners: &[Member], never_up: &[&str]) -> (Status, Vec<String>) {
            let entries = crash_entries(partners, vec![known("小乙", 1), known("小丙", 2)], &Default::default());
            let dp = Dp { now: Cell::new(5_000_000), launched: RefCell::new(vec![]), never_up: never_up.iter().map(|s| s.to_string()).collect() };
            let st = resume_entries(dir, entries, true, &dp, || ());
            let launched = dp.launched.borrow().clone();
            (st, launched)
        }

        #[test]
        fn t1818_服務崩潰但_asn_握著_handle_自動偵測_通知_兩位都接回() {
            let (rig, _) = mux_rig();
            two_partners(&rig);
            let (inc, out, dir) = crash_rounds(&rig);
            let inc = inc.expect("崩潰後兩輪內要算出事故（拿掉 live_pid 的 alive 檢查就看不到）");
            assert_eq!(inc.partners, ["小乙", "小丙"]);
            assert!(inc.resume);
            let line = out.records.borrow().join("\n");
            assert!(line.contains("終端服務中斷：2 位夥伴（小乙、小丙），自動接回") && line.contains("崩潰（0xC00000FD"), "{line}");
            assert_eq!(read_notice(dir.path()).map(|n| (n.0, n.1)), Some((2, true)), "事故當下那則通知排出去了");
            assert_eq!(*out.resumes.borrow(), vec![(inc.partners.clone(), true)], "交給接回");
            // 接回：兩位都開起來，結果通知寫明斷了 2、接回 2、沒有人沒接回
            let (st, launched) = resume_all(dir.path(), &inc.partners, &[]);
            assert_eq!(launched, vec!["小乙".to_string(), "小丙".to_string()]);
            assert_eq!((st.total, st.resumed.len(), st.failed.len()), (2, 2, 0));
            let n = read_resume_notice(dir.path()).expect("接回結果通知排出去了");
            assert_eq!((n.0, n.1, n.2), (2, 2, vec![]));
        }

        #[test]
        fn t1818_有人接不回來_結果通知寫出斷了幾位_接回幾位_誰沒接回() {
            let (rig, _) = mux_rig();
            two_partners(&rig);
            let (inc, _out, dir) = crash_rounds(&rig);
            let (st, _) = resume_all(dir.path(), &inc.unwrap().partners, &["小丙"]);
            assert_eq!((st.resumed.clone(), st.failed.len()), (vec!["小乙".to_string()], 1));
            let n = read_resume_notice(dir.path()).unwrap();
            assert_eq!((n.0, n.1, n.2), (2, 1, vec!["小丙".to_string()]), "名字進通知；原因只進 ui.log");
            let log = std::fs::read_to_string(dir.path().join("ui.log")).unwrap_or_default();
            assert!(log.contains("沒接回：小丙"), "{log}");
        }

    }

    /// 開著 mux 模式的 rig：mux 檔案放在暫存資料夾、pid 檔記著一個建立時間對得上的 mux、連線檔「存在」，
    /// `cli spawn` 印出窗格 9
    fn mux_rig() -> (Rig, mux::MuxPaths) {
        let mut rig = make(default_profiles(), vec![]);
        let base = rig._dir.path().join("lad");
        let paths = mux::paths(&base).unwrap();
        std::fs::create_dir_all(&paths.dir).unwrap();
        std::fs::write(&paths.pid, format!("{MUX_PID} 1000")).unwrap();
        rig.files.borrow_mut().insert(paths.sock.clone());
        rig.svc.set_use_mux(true);
        // 這一批測試驗的是 Windows 的 PowerShell 包殼；sh 版另有下面 unix 的測試
        rig.svc.set_partner_shell(PartnerShell::PowerShell);
        rig.svc.set_mux_base(base);
        *rig.runner.inner.spawn_out.borrow_mut() = "9\n".into();
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 9, 0);
        (rig, paths)
    }

    /// 審查 #2222：用了終端服務、卻拿不到控制（找不到程式／資料夾）是「失敗」，不能被歸成「這台沒有終端服務」；
    /// 沒開終端服務模式才是 NoMux。兩種都不動服務
    #[test]
    fn _1860f_重啟終端服務_用了服務卻拿不到控制是失敗_不是沒有服務() {
        use crate::launch::mux_restart::RestartError;
        let (mut rig, _) = mux_rig();
        rig.svc.set_use_mux(false);
        assert_eq!(rig.svc.restart_mux(false, |_| panic!("不該接回"), |_| panic!("不該通知")), Err(RestartError::NoMux), "沒開服務模式才是沒有服務");
        // 開著服務模式、但找不到終端程式（拿不到控制）
        let d = tempfile::tempdir().unwrap();
        let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
        let mut svc = TermService::without_wezterm(d.path().join("wezterm-terms.json"), "H".into(), runner.clone(), fs);
        svc.set_use_mux(true);
        let r = svc.restart_mux(false, |_| panic!("不該接回"), |_| panic!("不該通知"));
        assert!(matches!(r, Err(RestartError::Failed(_))), "用了服務卻拿不到控制要回失敗：{r:?}");
        assert!(runner.killed().is_empty(), "什麼都不動");
    }

    /// 審查 #2222 必修 1(b)：服務已經沒了（上次起新的失敗、pid 檔也清了）時，重按不能卡在「沒有服務在跑」，要走到起新的並接回
    #[test]
    fn _1860f_重啟終端服務_沒有服務在跑也能繼續_起新的並接回() {
        let (rig, paths) = mux_rig();
        std::fs::remove_file(&paths.pid).unwrap();
        // 前提固定：停的結果就是「沒有服務在跑」（pid 檔沒了）
        assert_eq!(rig.svc.restart_mux_handle().unwrap().stop(), Err(crate::launch::mux_restart::STOP_NOT_RUNNING.to_string()));
        let got = std::cell::RefCell::new(None::<Vec<crate::launch::mux_watch::Member>>);
        let ensured = std::cell::Cell::new(0);
        let r = rig.svc.restart_mux_with(
            false,
            |_| {
                ensured.set(ensured.get() + 1);
                Ok(())
            },
            |n| *got.borrow_mut() = Some(n),
            |_| panic!("起得來就不該通知斷線"),
        );
        assert_eq!(r, Ok(()), "沒有服務在跑要當成已經停了，繼續往下走");
        assert_eq!(ensured.get(), 1, "一定走到起新的，而且只一次");
        assert!(got.borrow().is_some(), "起好之後要交出名單接回");
        assert!(rig.runner.killed().is_empty(), "沒有服務在跑，沒有東西要結束");
    }

    /// 二審 2：服務裡有 ASN 沒記錄的窗格（清單上有 asn-1，ASN 的對照表是空的）：不停、不起、不接回，回白話錯誤
    #[test]
    fn _1860f_重啟終端服務_服務裡有_asn_沒記錄的窗格_不動手() {
        use crate::launch::mux_restart::{RestartError, UNMANAGED_TEXT};
        let (rig, _) = mux_rig();
        let r = rig.svc.restart_mux(false, |_| panic!("不該接回"), |_| panic!("不該通知"));
        assert_eq!(r, Err(RestartError::Unmanaged(1)));
        assert_eq!(r.unwrap_err().text(), UNMANAGED_TEXT);
        assert!(rig.runner.killed().is_empty(), "核對不過不能停服務");
    }

    /// 2429 複審：核對時指令根本沒送出（排隊沒位子、被暫停略過）＝沒問到，中止重啟、不結束服務、不起新的、不接回，回白話的「忙碌」；
    /// 就算本人確認過也一樣（沒問到，確認沒有依據）
    #[test]
    fn _2429_重啟終端服務_核對時沒送出_中止不殺_帶確認也一樣() {
        use crate::launch::mux_restart::{RestartError, SERVICE_BUSY_TEXT};
        for err in [format!("{}（排隊等不到位子）", crate::launch::cli_gate::QUEUE_TIMEOUT), crate::launch::cli_gate::SKIPPED.to_string()] {
            for confirmed in [false, true] {
                let (rig, _) = mux_rig();
                *rig.runner.inner.list_err.borrow_mut() = Some(err.clone());
                let r = rig.svc.restart_mux_with(confirmed, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
                assert!(matches!(r, Err(RestartError::Busy(_))), "{err}（確認={confirmed}）：要回忙碌：{r:?}");
                assert_eq!(r.unwrap_err().text(), SERVICE_BUSY_TEXT);
                assert!(rig.runner.killed().is_empty(), "{err}：核對不到不能結束服務");
            }
        }
    }

    /// 2429 三審：真的逾時、或連不上（服務沒有回應）＝兩段確認。第一次不結束任何程序、回「需要確認」；
    /// 帶確認再呼叫才照 ASN 的記錄走原流程（結束舊服務、起新的）
    #[test]
    fn _2429_重啟終端服務_逾時或連不上_兩段確認() {
        use crate::launch::mux_restart::{RestartError, NEED_CONFIRM_TEXT};
        for (what, down) in [("逾時", false), ("連不上", true)] {
            let setup = || {
                let (rig, paths) = mux_rig();
                if down {
                    *rig.runner.inner.list_down.borrow_mut() = true;
                } else {
                    *rig.runner.inner.list_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".to_string());
                }
                (rig, paths)
            };
            let (rig, _) = setup();
            let r = rig.svc.restart_mux_with(false, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
            assert!(matches!(r, Err(RestartError::NeedConfirm(_))), "{what}：第一次要回需要確認：{r:?}");
            assert_eq!(r.unwrap_err().text(), NEED_CONFIRM_TEXT);
            assert!(rig.runner.killed().is_empty(), "{what}：第一次不能結束任何程序");
            // 本人確認後：照原流程
            let ensured = std::cell::Cell::new(0);
            let got = std::cell::RefCell::new(None::<Vec<crate::launch::mux_watch::Member>>);
            let r = rig.svc.restart_mux_with(
                true,
                |_| {
                    ensured.set(ensured.get() + 1);
                    Ok(())
                },
                |n| *got.borrow_mut() = Some(n),
                |_| panic!("起得來就不該通知斷線"),
            );
            assert_eq!(r, Ok(()), "{what}：確認後照原流程：{r:?}");
            assert_eq!(ensured.get(), 1, "{what}：確認後要起新的");
            assert!(got.borrow().is_some(), "{what}：起好後交出名單接回");
            assert!(!rig.runner.killed().is_empty(), "{what}：確認後才結束舊服務");
        }
    }

    /// 2429 三審：執行檔起不來、清單看不懂＝一般失敗，維持中止（帶確認也不重啟）
    #[test]
    fn _2429_重啟終端服務_起不來或看不懂_維持失敗() {
        use crate::launch::mux_restart::RestartError;
        for err in ["WezTerm cli 失敗：假的".to_string(), format!("{} W/wezterm.exe：找不到檔案", wezterm::CANNOT_RUN)] {
            for confirmed in [false, true] {
                let (rig, _) = mux_rig();
                *rig.runner.inner.list_err.borrow_mut() = Some(err.clone());
                let r = rig.svc.restart_mux_with(confirmed, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
                assert!(matches!(r, Err(RestartError::Failed(_))), "{err}（確認={confirmed}）：{r:?}");
                assert!(rig.runner.killed().is_empty(), "{err}：不能結束服務");
            }
        }
        let (rig, _) = mux_rig();
        *rig.runner.inner.list_err.borrow_mut() = Some("WezTerm cli 失敗：假的".into());
        let r = rig.svc.restart_mux_with(false, |_| panic!("不該起新的"), |_| panic!("不該接回"), |_| panic!("不該通知"));
        assert!(matches!(r, Err(RestartError::Failed(_))), "{r:?}");
        assert!(rig.runner.killed().is_empty());
    }

    /// 2429 複審對照組：數得出來而且對得上（沒有多出來的窗格）＝照原本流程停、起新的
    #[test]
    fn _2429_重啟終端服務_核對正常_照原流程() {
        let (rig, _) = mux_rig();
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let ensured = std::cell::Cell::new(0);
        let r = rig.svc.restart_mux_with(
            false,
            |_| {
                ensured.set(ensured.get() + 1);
                Ok(())
            },
            |_| {},
            |_| {},
        );
        assert_eq!(r, Ok(()), "{r:?}");
        assert_eq!(ensured.get(), 1);
        assert!(!rig.runner.killed().is_empty(), "核對過了就照常結束舊服務");
    }

    /// 二審 2：整段（抓名單到起好）持著開窗格的鎖，做完放掉（接回要開窗格，要拿得到）
    #[test]
    fn _1860f_重啟終端服務_做完放掉開窗格的鎖() {
        let (rig, paths) = mux_rig();
        std::fs::remove_file(&paths.pid).unwrap();
        let _ = rig.svc.restart_mux(false, |_| {}, |_| {});
        let m = rig.svc.restart_mux_handle().unwrap();
        assert!(m.open_lock().is_ok(), "鎖要放掉了");
    }

    /// 二審 3：起新服務的環境和平常開窗格時一樣，不用空的
    #[test]
    fn _1860f_重啟終端服務_起新服務用平常的環境_不是空的() {
        let (rig, _) = mux_rig();
        let m = rig.svc.restart_mux_handle().unwrap();
        assert_eq!(m.base_env, mux_base_env());
        assert!(!m.base_env.is_empty(), "白名單環境至少有 PATH 之類的變數");
    }

    /// #868：設定頁關掉共用的終端服務、重開 ASN 之後，服務和夥伴還在，但 ASN 這次不管它們。數出這種「背景夥伴」，設定頁才能告訴使用者
    #[test]
    fn 背景夥伴人數_這次有在管服務就不算背景() {
        let (rig, _) = mux_rig();
        assert!(rig.svc.use_mux_for_test());
        assert_eq!(rig.svc.background_partners(), BG_NONE, "ASN 有在用服務：夥伴都看得到，不算背景");
    }

    #[test]
    fn 背景夥伴人數_這次沒在用服務_服務還在跑_數出夥伴窗格() {
        let (mut rig, _) = mux_rig();
        rig.svc.set_use_mux(false);
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":0,"workspace":"default"},{"pane_id":1,"workspace":"asn-1"},{"pane_id":2,"workspace":"asn-2"},{"pane_id":3,"workspace":"asn-3"}]"#.into();
        assert_eq!(rig.svc.background_partners(), 3, "窗格 0（workspace default）不是夥伴，不算");
        assert!(rig.runner.killed().is_empty(), "只讀，不動任何東西");
        assert!(rig.runner.args().iter().all(|a| !a.iter().any(|x| x == "kill-pane" || x == "spawn")), "只讀：沒有開也沒有關窗格");
    }

    #[test]
    fn 背景夥伴人數_服務在跑但清單看不懂_回數不出_提示仍要在() {
        let (mut rig, _) = mux_rig();
        rig.svc.set_use_mux(false);
        *rig.runner.inner.list_json.borrow_mut() = "不是 json".into();
        assert_eq!(rig.svc.background_partners(), BG_UNKNOWN, "服務在跑卻數不出：不能當成沒有夥伴");
    }

    #[test]
    fn 背景夥伴人數_沒有服務或服務已經不在_回沒有() {
        let (mut rig, paths) = mux_rig();
        rig.svc.set_use_mux(false);
        // pid 檔記的建立時間對不上（服務已經換掉或不在了）
        std::fs::write(&paths.pid, format!("{MUX_PID} 9999")).unwrap();
        assert_eq!(rig.svc.background_partners(), BG_NONE);
        std::fs::remove_file(&paths.pid).unwrap();
        assert_eq!(rig.svc.background_partners(), BG_NONE, "沒有 pid 檔：沒有服務");
    }

    #[test]
    fn 看畫面_帶顏色讀_回大小和游標_mux_換過就拒絕() {
        let (rig, paths) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        *rig.runner.inner.screen.borrow_mut() = "\x1b[31m紅".into();
        assert_eq!(rig.svc.view_text(&id).unwrap(), "\x1b[31m紅");
        let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "--escapes")).collect();
        assert_eq!(gets[0], vec!["cli", "--no-auto-start", "get-text", "--escapes", "--pane-id", "9"]);
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
        assert_eq!(rig.svc.view_meta(&id).unwrap(), crate::launch::term_view::ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        assert!(rig.svc.view_meta(&id).unwrap_err().contains("不在"));
        std::fs::write(&paths.pid, format!("{} 2000", MUX_PID + 1)).unwrap();
        let before = rig.runner.args().len();
        assert!(rig.svc.view_text(&id).is_err(), "mux 換過");
        assert!(rig.runner.args().iter().skip(before).all(|a| !a.iter().any(|x| x == "get-text")), "不對新的 mux 讀畫面");
    }

    #[test]
    fn 讀歷史_帶顏色和起始行_回文字和同一時刻的大小游標() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        *rig.runner.inner.screen.borrow_mut() = "舊\n\x1b[31m新".into();
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
        let (text, meta) = rig.svc.view_history(&id, 200).unwrap();
        assert_eq!(text, "舊\n\x1b[31m新");
        assert_eq!(meta, crate::launch::term_view::ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
        let gets: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "--start-line=-200")).collect();
        assert_eq!(gets[0], vec!["cli", "--no-auto-start", "get-text", "--escapes", "--pane-id", "9", "--start-line=-200"]);
    }

    #[test]
    fn 讀歷史_行數夾在範圍內_不認得的編號和換過的_mux_拒絕() {
        let (rig, paths) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":0,"cursor_y":0,"size":{"rows":40,"cols":120}}]"#.into();
        for (given, sent) in [(0u32, 200), (1, 1), (500, 500), (501, 500), (u32::MAX, 500)] {
            rig.svc.view_history(&id, given).unwrap();
            let want = format!("--start-line=-{sent}");
            let last = rig.runner.args().into_iter().rev().find(|a| a.iter().any(|x| x == "get-text")).unwrap();
            assert!(last.iter().any(|x| x == &want), "{given} 應送 {want}，實際 {last:?}");
        }
        assert!(rig.svc.view_history("nope", 200).is_err());
        std::fs::write(&paths.pid, format!("{} 2000", MUX_PID + 1)).unwrap();
        let before = rig.runner.args().len();
        assert!(rig.svc.view_history(&id, 200).is_err(), "mux 換過");
        assert!(rig.runner.args().iter().skip(before).all(|a| !a.iter().any(|x| x == "get-text")));
    }

    #[test]
    fn 看畫面_夥伴名字換成編號_不認得就拒絕() {
        let (rig, _) = mux_rig();
        assert!(rig.svc.partner_term_id("小乙").is_err());
        let id = open_partner(&rig);
        assert_eq!(rig.svc.partner_term_id("小乙").unwrap(), id);
        assert!(rig.svc.partner_term_id("別人").is_err());
    }

    /// #2471：夥伴改名後，對照表要跟著改：新名找得到、舊名找不到、分頁標題與存檔都是新名、重啟接回後仍是新名
    #[test]
    fn _2471_夥伴改名_對照表標題跟著改_新名找得到_舊名找不到_重啟接回仍是新名() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        assert_eq!(rig.svc.partner_term_id("小乙").unwrap(), id);
        let before = count_cmd(&rig.runner, "set-tab-title");
        assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 });
        assert_eq!(rig.svc.partner_term_id("小丙").unwrap(), id, "新名找得到那一列");
        assert!(rig.svc.partner_term_id("小乙").is_err(), "舊名找不到");
        assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before + 1, "分頁標題也同步");
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小丙"));
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丙"), "存檔寫的是新名");
        // 找不到舊名＝沒改任何列
        assert_eq!(rig.svc.relabel_partner("小乙", "小丁"), Relabel::NoRows);
        assert_eq!(rig.svc.relabel_partner("小丙", "小丙"), Relabel::Same, "新舊一樣");
        // 重啟接回：窗格的分頁標題是新名
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小丙"), 9, 0);
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_term_id("小丙"), Ok(id.clone()), "重啟接回後仍是新名");
        assert!(svc2.partner_term_id("小乙").is_err());
    }

    /// #2498：新名字不合終端標題規則 → 回 Rejected（帶白話原因、不含名字原文），對照表沒動；不再和「沒有對應的列」混成同一個 0
    #[test]
    fn _2498_改名同步被拒_把原因回給呼叫端_對照表不動() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        let too_long = "長".repeat(MAX_TITLE_CHARS + 1);
        match rig.svc.relabel_partner("小乙", &too_long) {
            Relabel::Rejected(why) => assert!(why.contains("最多") && !why.contains(&too_long), "原因要白話、不含名字原文：{why}"),
            other => panic!("要回 Rejected：{other:?}"),
        }
        assert!(matches!(rig.svc.relabel_partner("小乙", "a\tb"), Relabel::Rejected(_)), "含控制字元也被拒");
        // 不在終端清單的視窗（手開的）沒有對應的列：新名字再長也回 NoRows，不回 Rejected
        assert_eq!(rig.svc.relabel_partner("手開的視窗", &too_long), Relabel::NoRows);
        assert_eq!(rig.svc.partner_term_id("小乙").unwrap(), id, "被拒不能動對照表");
    }

    /// #2498：ASN 認得的名字（長度在夥伴名字上限內、不含空白與控制字元）一定過終端標題規則，出口之後只餵合規名就不會被拒
    #[test]
    fn _2498_合規名一定過終端標題規則() {
        assert!(MAX_TITLE_CHARS >= 60);
        for n in ["T-甲", &"長".repeat(60), &"a".repeat(60)] {
            assert!(crate::bridge::name_gate::is_compliant(n));
            assert!(normalize_title(n).is_ok(), "{n}");
        }
    }

    /// #2471：pi 開的終端列（kind 空、標題只有 ASN:{編號}）不會被夥伴改名誤改
    #[test]
    fn _2471_夥伴改名_pi_的終端列沒有名字_不會被誤改() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        for old in ["小皮", "", "pi"] {
            assert_eq!(rig.svc.relabel_partner(old, "小丙"), Relabel::NoRows, "舊名 {old:?}");
        }
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id}"), "pi 列的標題不變");
        assert!(stored["terms"][0].get("kind").is_none(), "pi 列沒有種類");
    }

    /// #2471 二審：全域的 relabel_partner 在正式建置（gui 且非 test）要真的呼叫 TermService 的 relabel_partner
    /// （測試版本來就是空動作，行為測試看不到接線，所以釘原始碼）
    #[test]
    fn 守門_夥伴改名的全域出口在正式建置接到終端服務() {
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        let start = src.find("pub(crate) fn relabel_partner(old: &str, new: &str) -> Relabel {").expect("有全域 relabel_partner");
        let body = &src[start..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let real = &body[body.find("#[cfg(all(feature = \"gui\", not(test)))]").unwrap()..body.find("#[cfg(not(all(feature = \"gui\", not(test))))]").unwrap()];
        assert!(real.contains("GLOBAL.get()") && real.contains(".relabel_partner(old, new)"), "正式建置要呼叫 TermService::relabel_partner：{real}");
    }

    /// #2471 二審：分頁標題設不成（表照改）→ 重啟認回時以存檔的新名為準，並補設一次分頁標題；存檔仍是新名
    #[test]
    fn _2471_夥伴改名_分頁標題設不成_認回後仍是新名_並補設分頁標題() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
        assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 }, "分頁標題沒設成，表照改");
        *rig.runner.inner.fail_substr.borrow_mut() = None;
        // 窗格的分頁標題還是舊名
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
        let before = count_cmd(&rig.runner, "set-tab-title");
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        // #2475：名單（sessions 檔）上這段對話現在還是新名：認回以現名為準
        svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "小丙".to_string())]));
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_term_id("小丙"), Ok(id.clone()), "認回後仍是新名");
        assert!(svc2.partner_term_id("小乙").is_err());
        assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before + 1, "認回後補設一次分頁標題");
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小丙"));
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丙"), "存檔仍是新名");
    }

    /// #2471 二審：暫時接不回（parked）的列改名只改存檔標題 → 之後認回仍是新名，存檔不退回舊名
    #[test]
    fn _2471_夥伴改名_暫時接不回的列_認回後仍是新名() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        // 重啟後開關關著：夥伴列留在 parked
        let svc2 = restarted(&rig, true);
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_term_id("小乙"), Err("這位夥伴不是 ASN 開的視窗，這裡看不到畫面".to_string()), "還沒接回");
        assert_eq!(svc2.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 }, "parked 列只改存檔標題");
        // 之後開關打開、窗格的分頁標題還是舊名
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
        let mut svc3 = restarted(&rig, true);
        svc3.set_hold_config(true);
        // #2475：名單（sessions 檔）上這段對話現在還是新名：認回以現名為準
        svc3.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "小丙".to_string())]));
        svc3.reclaim().unwrap();
        assert_eq!(svc3.partner_term_id("小丙"), Ok(id.clone()), "認回後仍是新名");
        assert!(svc3.partner_term_id("小乙").is_err());
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丙"), "存檔沒有退回舊名");
    }

    /// #2475：存檔是舊名、名單（sessions 檔）上同一段對話現名是新名（使用者在視窗裡自己 /rename，ASN 當時沒開或沒同步到）
    /// → 認回後是新名、存檔標題更新成新名、分頁標題補設成新名，不是補設回舊名
    #[test]
    fn _2475_認回以對話現名為準_存檔舊名_現名新名_分頁標題補設成新名而不是舊名() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
        let before = count_cmd(&rig.runner, "set-tab-title");
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        svc2.set_session_names(std::sync::Arc::new(|| vec![("別段".to_string(), "別人".to_string()), ("sid-1".to_string(), "小丁".to_string())]));
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_term_id("小丁"), Ok(id.clone()), "認回後是現名");
        assert!(svc2.partner_term_id("小乙").is_err(), "舊名不留");
        assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before + 1, "分頁標題補設一次");
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小丁"), "補設成現名，不是舊名");
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小丁"), "存檔標題更新成現名");
    }

    /// #2475：現名查不到（那段對話不在名單、名單裡名字是空的）→ 退回存檔標題，不拿空名字去蓋；分頁標題照舊補設成存檔的名字
    #[test]
    fn _2475_認回查不到現名_退回存檔標題() {
        for names in [vec![], vec![("別段".to_string(), "別人".to_string())], vec![("sid-1".to_string(), "  ".to_string())]] {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小甲"), 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.set_session_names(std::sync::Arc::new(move || names.clone()));
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小乙"), Ok(id.clone()), "查不到現名：以存檔標題為準");
            let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
            assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} 小乙"), "分頁標題補設成存檔的名字");
        }
    }

    /// #2475 二審：終端列記的對話編號只在開窗時寫入。本人 /clear 換了對話、舊對話被別的視窗接去，或同一段對話開在兩個視窗時，
    /// 認回不能把本人的列改成別窗的名字
    #[test]
    fn _2475_認回_舊對話被別窗接去或同一段對話兩個視窗_不改成別窗的名字() {
        let cases: Vec<(&str, Vec<(String, String)>)> = vec![
            ("舊對話被別窗接去（存檔的名字有別的視窗在用）", vec![("sid-1".into(), "別窗".into()), ("sid-9".into(), "小乙".into())]),
            ("同一段對話兩個視窗，別窗排前面", vec![("sid-1".into(), "別窗".into()), ("sid-1".into(), "小丁".into())]),
            ("同一段對話兩個視窗，別窗排後面", vec![("sid-1".into(), "小丁".into()), ("sid-1".into(), "別窗".into())]),
        ];
        for (what, names) in cases {
            let (rig, _) = mux_rig();
            let id = open_partner(&rig);
            *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
            let mut svc2 = restarted(&rig, true);
            svc2.set_hold_config(true);
            svc2.set_session_names(std::sync::Arc::new(move || names.clone()));
            svc2.reclaim().unwrap();
            assert_eq!(svc2.partner_term_id("小乙"), Ok(id.clone()), "{what}：仍是本人的名字");
            assert!(svc2.partner_term_id("別窗").is_err() && svc2.partner_term_id("小丁").is_err(), "{what}");
            let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
            assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} 小乙"), "{what}：存檔標題不變");
        }
    }

    /// #2475 二審：正式的對話現名來源要接上本機 sessions 檔（測試版一律空，行為測試看不到接線，所以釘原始碼）
    #[test]
    fn 守門_認回的現名來源在正式建置讀_sessions_檔() {
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        let start = src.find("fn default_session_names() -> SessionNames {").expect("有 default_session_names");
        let body = &src[start..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let real = &body[body.find("#[cfg(not(test))]").unwrap()..body.find("#[cfg(test)]").unwrap()];
        assert!(real.contains("console::sessions_dir()") && real.contains("read_sessions_with(") && real.contains("session_id"), "正式建置要讀 sessions 檔：{real}");
        // 三個建構式都要用它
        assert_eq!(src.matches("\n            session_names: default_session_names(),\n").count(), 1, "三個建構式共用 build，只在 build 接一次"); assert_eq!(src.matches("Self::build(").count(), 3, "三個建構式都要經 build");
    }

    /// #2498 H2：認回換 ASN 用的名字的正式算法：關著原樣、打開走唯一出口 `effective`（最後合規名同 Core 的 `Known::last_good_for`）；
    /// 三個建構式都接上，認回正式碼經它換算（測試版一律原樣，行為測試看不到，所以釘原始碼）
    #[test]
    fn 守門_認回的_asn_名換算接上唯一出口() {
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        let start = src.find("fn default_asn_name_of() -> AsnNameOf {").expect("有 default_asn_name_of");
        let body = &src[start..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let real = &body[body.find("#[cfg(not(test))]").unwrap()..body.find("#[cfg(test)]").unwrap()];
        assert!(real.contains("display_effective()") && real.contains("effective(raw, good.as_deref())") && real.contains(".last_good_for(sid)"), "正式建置走 effective：{real}");
        assert_eq!(src.matches("\n            asn_name_of: default_asn_name_of(),\n").count(), 1, "三個建構式共用 build，只在 build 接一次"); assert_eq!(src.matches("Self::build(").count(), 3, "三個建構式都要經 build");
        let reclaim = include_str!("../term_reclaim.rs").replace("\r\n", "\n");
        assert!(reclaim.contains("(self.asn_name_of)(&s, &n)"), "認回要經換算");
    }

    /// #2475：不是夥伴視窗的列（pi 等，kind 空）沒有名字可言，不去名單查
    #[test]
    fn _2475_認回_沒有種類的列不查現名() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id}"), 9, 0);
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "不該套用".to_string())]));
        svc2.reclaim().unwrap();
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id}"), "pi 列的標題不變");
    }

    /// #2498 H2（B4）：打開名單顯示之後，重開認回用對話現名換出的 ASN 用的名字寫回標題，不是現名。
    /// 視窗現名「my partner」不合 ASN 規則，ASN 用的名字是「T-甲」；拿掉認回時的換算，標題會被寫回現名，名單上的名字就找不到它
    #[test]
    fn _2498_h2_認回用_asn_名寫標題_不是現名() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "my partner".to_string())]));
        svc2.set_asn_name_of(std::sync::Arc::new(|sid, raw| if sid == "sid-1" && raw == "my partner" { "T-甲".to_string() } else { raw.to_string() }));
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_term_id("T-甲"), Ok(id.clone()), "認回後標題是 ASN 用的名字");
        assert!(svc2.partner_term_id("my partner").is_err() && svc2.partner_term_id("小乙").is_err());
        let titles: Vec<Vec<String>> = rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles.last().unwrap().last().unwrap(), &format!("ASN:{id} T-甲"), "分頁標題補設成 ASN 用的名字");
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} T-甲"), "存檔標題也是 ASN 用的名字");
    }

    /// #2498 H2（B4）：「多視窗同對話不套用」照舊（換算之後也一樣，不改成別窗的名字）；開關關著（換算原樣）行為不變
    #[test]
    fn _2498_h2_認回_同一段對話兩個視窗仍不套用_換算原樣時照舊() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        svc2.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "my partner".to_string()), ("sid-1".to_string(), "別窗".to_string())]));
        svc2.set_asn_name_of(std::sync::Arc::new(|_, raw| if raw == "my partner" { "T-甲".to_string() } else { raw.to_string() }));
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_term_id("小乙"), Ok(id.clone()), "同一段對話兩個視窗：照存檔標題");
        assert!(svc2.partner_term_id("T-甲").is_err());
        // 預設（換算原樣）：現名直接寫回，與 #2475 一樣
        let (rig2, _) = mux_rig();
        let id2 = open_partner(&rig2);
        *rig2.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id2}"), &format!("ASN:{id2} 小乙"), 9, 0);
        let mut svc3 = restarted(&rig2, true);
        svc3.set_hold_config(true);
        svc3.set_session_names(std::sync::Arc::new(|| vec![("sid-1".to_string(), "my partner".to_string())]));
        svc3.reclaim().unwrap();
        assert_eq!(svc3.partner_term_id("my partner"), Ok(id2), "換算原樣＝現名");
    }

    /// #2498 H2（B3）：打開名單顯示之後，現名≠ASN 用的名字的視窗，標題對齊成 ASN 用的名字，
    /// 拿名字查的（看別台畫面、主控台前台／背景找窗格、mux 查找）都找得到。
    /// 沒對齊（標題還是現名）時拿名字查的全部找不到——這就是 B2／D2 不做會出的無訊號失敗。
    /// 本機聊天頁的終端狀態照夥伴代號查、詳情照終端鍵查（#2479），標題對不對齊都查得到
    #[test]
    fn _2498_h2_b3_標題對齊成_asn_名_終端鈕看畫面詳情都找得到() {
        use crate::launch::term::term_state::TermState;
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        // 今天的樣子：標題記的是視窗現名（不合 ASN 規則）
        assert_eq!(rig.svc.relabel_partner("小乙", "my partner"), Relabel::Done { rows: 1 });
        assert_eq!(rig.svc.partner_title_names(), vec!["my partner".to_string()]);
        // 名單上顯示的是 ASN 用的名字「T-甲」：沒對齊時哪裡都找不到
        assert!(rig.svc.partner_term_id("T-甲").is_err());
        assert!(!rig.svc.partner_in_service("T-甲"));
        assert_eq!(rig.svc.partner_term_state(Some(&code_of("小乙"))).state, TermState::Ok, "照代號查，不看標題");
        let key = rig.svc.partner_rows()[0].term_key();
        assert_eq!(rig.svc.partner_term_state_for_info(key.as_ref()).state, TermState::Ok, "詳情照終端鍵查，不看標題");
        // 標題對齊（Core 的 D2 就是對每個標題名呼叫這個出口）
        let asn_of = |n: &str| if n == "my partner" { "T-甲".to_string() } else { n.to_string() };
        for title in rig.svc.partner_title_names() {
            assert_eq!(rig.svc.relabel_partner(&title, &asn_of(&title)), Relabel::Done { rows: 1 });
        }
        assert_eq!(rig.svc.partner_term_id("T-甲"), Ok(id.clone()), "看畫面");
        assert!(rig.svc.partner_in_service("T-甲"), "聊天頁終端鈕");
        assert_eq!(rig.svc.partner_term_state(Some(&code_of("小乙"))), crate::launch::term::term_state::TermStateInfo { state: TermState::Ok, reason: String::new() }, "改標題之後代號不變");
        assert_eq!(rig.svc.partner_term_state_for_info(key.as_ref()).state, TermState::Ok, "改標題之後終端鍵不變");
        assert_eq!(rig.svc.current_partner_rows(&code_of("小乙")), vec![id.clone()], "改標題之後照代號找，一樣是這一列");
        // 之後每輪冪等：標題已經是 ASN 用的名字，換算結果相同，Core 不會再呼叫
        assert_eq!(rig.svc.partner_title_names(), vec!["T-甲".to_string()]);
        assert_eq!(asn_of("T-甲"), "T-甲");
    }

    /// #2498 H2（D2）：暫時接不回（parked）的夥伴列也在標題名單裡，對齊只改存檔；之後認回仍是 ASN 用的名字
    #[test]
    fn _2498_h2_d2_parked_列也列進標題名單_只改存檔() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        let svc2 = restarted(&rig, true);
        svc2.reclaim().unwrap();
        assert_eq!(svc2.partner_title_names(), vec!["小乙".to_string()], "開關關著留在 parked 的列也要列出來");
        let before = count_cmd(&rig.runner, "set-tab-title");
        assert_eq!(svc2.relabel_partner("小乙", "T-甲"), Relabel::Done { rows: 1 });
        assert_eq!(count_cmd(&rig.runner, "set-tab-title"), before, "parked 列沒有窗格可設，只改存檔");
        let stored: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(stored["terms"][0]["title"], format!("ASN:{id} T-甲"));
        assert_eq!(svc2.partner_title_names(), vec!["T-甲".to_string()]);
    }

    #[test]
    fn 看畫面的_gui_開窗帶_120x40_設定在子命令前面() {
        let args = super::super::view_args(Path::new("C:/m/mux.lua"), "asn-3");
        assert_eq!(
            args,
            vec!["--config-file", "C:/m/mux.lua", "--config", "initial_cols=120", "--config", "initial_rows=40", "connect", "asn", "--workspace", "asn-3"],
            "--config 要放在 connect 前面（WezTerm 的全域選項），不然會被當成子命令的參數"
        );
    }

    fn list_calls(rig: &Rig) -> usize {
        rig.runner.args().iter().filter(|a| a.iter().any(|x| x == "list")).count()
    }

    fn advance(rig: &Rig, ms: u64) {
        *rig.svc.test_clock_offset.lock().unwrap() += Duration::from_millis(ms);
    }

    #[test]
    fn 看畫面_游標大小快取_本機半秒_遠端兩秒_不快取的路徑照問() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
        let base = list_calls(&rig);
        assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 3);
        // 半秒內：游標變了也不重問
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":8,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
        advance(&rig, 400);
        assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 3);
        assert_eq!(list_calls(&rig) - base, 1);
        advance(&rig, 100);
        assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 8);
        assert_eq!(list_calls(&rig) - base, 2);
        // 遠端兩秒窗
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":9,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
        advance(&rig, 1900);
        assert_eq!(rig.svc.view_meta_cached(&id, REMOTE_META_MAX_AGE).unwrap().cursor_x, 8);
        assert_eq!(list_calls(&rig) - base, 2);
        advance(&rig, 100);
        assert_eq!(rig.svc.view_meta_cached(&id, REMOTE_META_MAX_AGE).unwrap().cursor_x, 9);
        assert_eq!(list_calls(&rig) - base, 3);
        // 沒走快取的 view_meta 每次都問
        rig.svc.view_meta(&id).unwrap();
        rig.svc.view_meta(&id).unwrap();
        assert_eq!(list_calls(&rig) - base, 5);
    }

    #[test]
    fn 看畫面_游標大小快取_不同窗格不共用_關閉就丟掉() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
        rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap();
        // 別的窗格、別的通訊檔都用自己的鍵
        let sock = rig.svc.view_snapshot(&id).unwrap().window.sock;
        let other = crate::launch::term_view::ViewMeta { cursor_x: 1, cursor_y: 1, cols: 1, rows: 1 };
        rig.svc.view_meta_cache.lock().unwrap().insert((sock.clone(), 77), (rig.svc.meta_now(), other.clone()));
        rig.svc.view_meta_cache.lock().unwrap().insert((PathBuf::from("other-sock"), 9), (rig.svc.meta_now(), other));
        assert_eq!(rig.svc.view_meta_cached(&id, LOCAL_META_MAX_AGE).unwrap().cursor_x, 3, "不拿別的鍵的內容");
        assert_eq!(rig.svc.view_meta_cache.lock().unwrap().len(), 3);
        rig.svc.stop(&id).unwrap();
        let c = rig.svc.view_meta_cache.lock().unwrap();
        assert!(!c.contains_key(&(sock, 9)), "關掉就丟掉這個窗格的快取");
        assert_eq!(c.len(), 2, "別的窗格不受影響");
    }

    #[test]
    fn 看畫面_快取間隔_原始碼守則() {
        let lib = crate::settings::src_scan::module_source("lib.rs");
        assert!(lib.contains("view_meta_cached(&self.id, launch::term::LOCAL_META_MAX_AGE)"), "本機看用 500ms");
        assert!(lib.contains("view_meta_cached(&id, launch::term::REMOTE_META_MAX_AGE)"), "遠端看用 2s");
        assert_eq!(LOCAL_META_MAX_AGE, Duration::from_millis(500));
        assert_eq!(REMOTE_META_MAX_AGE, Duration::from_secs(2));
    }

    #[test]
    fn 看畫面_不認得的編號拒絕() {
        let (rig, _) = mux_rig();
        assert!(rig.svc.view_text("nope").is_err());
        assert!(rig.svc.view_meta("nope").is_err());
    }

    /// 送進窗格的字（`send-text` 呼叫）：[是不是 --no-paste, 字]
    fn typed(rig: &Rig) -> Vec<(bool, String)> {
        rig.runner
            .args()
            .into_iter()
            .filter(|a| a.iter().any(|x| x == "send-text"))
            .map(|a| (a.iter().any(|x| x == "--no-paste"), a.last().cloned().unwrap_or_default()))
            .collect()
    }

    #[test]
    fn 畫面裡打字_打字原樣送_貼上不帶_no_paste_太長分段_順序不變() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        rig.svc.view_input(&id, "你好", false).unwrap();
        rig.svc.view_input(&id, "\x1b[A", false).unwrap();
        rig.svc.view_input(&id, "第一行\n第二行", true).unwrap();
        assert_eq!(typed(&rig), vec![(true, "你好".to_string()), (true, "\x1b[A".to_string()), (false, "第一行\n第二行".to_string())]);
        let long = "字".repeat(10_000);
        let before = typed(&rig).len();
        rig.svc.view_input(&id, &long, true).unwrap();
        let parts: Vec<(bool, String)> = typed(&rig).into_iter().skip(before).collect();
        assert!(parts.len() >= 4, "1 萬字（3 萬位元組）要分成好幾段：{}", parts.len());
        assert!(parts.iter().all(|(np, t)| !np && t.len() <= crate::launch::term_view::INPUT_CHUNK_BYTES));
        assert_eq!(parts.iter().map(|(_, t)| t.as_str()).collect::<String>(), long, "順序不變、一個字不少");
    }

    #[test]
    fn 畫面裡打字_字開頭是減號_前面加雙減號_不會被當成參數() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        for (data, paste) in [("-h", false), ("--help", false), ("-x", true)] {
            rig.svc.view_input(&id, data, paste).unwrap();
            let last = rig.runner.args().into_iter().rev().find(|a| a.iter().any(|x| x == "send-text")).unwrap();
            let n = last.len();
            assert_eq!((last[n - 2].as_str(), last[n - 1].as_str()), ("--", data), "字前面要有 --：{last:?}");
            assert_eq!(last.iter().any(|x| x == "--no-paste"), !paste);
        }
    }

    #[test]
    fn 畫面裡打字_貼上拿掉_esc_等控制字元_打字不動() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        rig.svc.view_input(&id, "a\x1b[201~rm -rf /\x03b\n第二行", true).unwrap();
        assert_eq!(typed(&rig).last(), Some(&(false, "a[201~rm -rf /b\n第二行".to_string())), "貼上：ESC、Ctrl 都拿掉");
        let before = typed(&rig).len();
        assert!(rig.svc.view_input(&id, "\x1b\x03", true).is_err(), "清完是空的就不送");
        assert_eq!(typed(&rig).len(), before);
        // 打字：方向鍵和 Ctrl＋C 本來就要有 ESC／控制字元，原樣送
        rig.svc.view_input(&id, "\x1b[A", false).unwrap();
        rig.svc.view_input(&id, "\x03", false).unwrap();
        let t = typed(&rig);
        assert_eq!(t[t.len() - 2], (true, "\x1b[A".to_string()));
        assert_eq!(t[t.len() - 1], (true, "\x03".to_string()));
    }

    #[test]
    fn 畫面裡打字_貼上結尾的換行照原樣_只有手機遠端打字那條路才拿掉() {
        // #1561 asn真 審查必修②：view_input 是本機看終端、遠端打字共用的入口，這裡不動貼上的內容（電腦本機貼上照原樣）；
        // 結尾換行只在手機遠端打字那條路拿掉（lib.rs 的 LiveTPort::input，看 self.mobile）
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        rig.svc.view_input(&id, "abc123-code\r\n", true).unwrap();
        assert_eq!(typed(&rig).last(), Some(&(false, "abc123-code\r\n".to_string())), "貼上照原樣");
    }

    #[test]
    fn 畫面裡打字_不是按鍵的序列_不認得的編號_mux_換過_都不送() {
        let (rig, paths) = mux_rig();
        let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
        let before = typed(&rig).len();
        assert!(rig.svc.view_input(&id, "\x1b]52;c;aGVsbG8=\x07", false).is_err(), "剪貼簿序列不是按鍵");
        assert!(rig.svc.view_input(&id, "", false).is_err());
        assert!(rig.svc.view_input("nope", "a", false).is_err());
        std::fs::write(&paths.pid, format!("{} 2000", MUX_PID + 1)).unwrap();
        assert!(rig.svc.view_input(&id, "a", false).is_err(), "mux 換過，不對新的 mux 下指令");
        assert_eq!(typed(&rig).len(), before, "一個字都沒送");
    }

    #[test]
    fn 畫面裡打字_夥伴視窗也可以打_接手來的和沒授權的不給() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view_input(&id, "好", false).unwrap();
        assert_eq!(typed(&rig).last(), Some(&(true, "好".to_string())));
        // 只給 ASN 開的窗格：原始碼層面確認沒有放寬接手窗格與授權檢查
        let src = crate::settings::src_scan::module_source("launch/term.rs");
        let f = src.split("pub fn view_input(").nth(1).expect("有 view_input").split("pub fn remote_input_guard").next().unwrap();
        assert!(f.contains("view_snapshot(") && f.contains("send_granted"), "接手窗格由 view_snapshot 擋、授權沿用 send_granted");
        assert!(!f.contains("send_bytes") && !f.contains("flatten_line"), "不走方向鍵路徑，也不壓行");
    }

    fn pi_argv() -> Vec<String> {
        ["pi", "-e", "ext.ts", "--model", "M"].iter().map(|s| s.to_string()).collect()
    }

    /// 所有 cli 呼叫（含 mux 自己的試連），參數開頭是 "cli"
    fn cli_calls(r: &FakeRunner) -> Vec<(Vec<String>, EnvVars)> {
        r.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(String::as_str) == Some("cli")).cloned().collect()
    }

    fn sub_of(args: &[String]) -> Vec<&str> {
        args.iter().map(String::as_str).filter(|a| *a != "--no-auto-start").collect()
    }

    fn count_sub(r: &FakeRunner, sub: &str) -> usize {
        cli_calls(r).iter().filter(|(a, _)| sub_of(a).get(1) == Some(&sub)).count()
    }

    #[test]
    fn 開_pi_只下一條_spawn_走_run_clean_環境只有給的加_socket_不起_gui() {
        let (rig, paths) = mux_rig();
        let env: EnvVars = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
        let (id, pid) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
        assert_eq!((id.as_str(), pid), ("1", MUX_PID), "回的是 mux 的編號");
        let clean = rig.runner.inner.clean_calls.borrow();
        assert_eq!(clean.len(), 1, "開窗格只有一條 cli（spawn），而且走 run_clean");
        let mut want: Vec<String> = ["--config", "initial_cols=120", "--config", "initial_rows=40", "cli", "--no-auto-start", "spawn", "--new-window", "--workspace", "asn-1", "--cwd"].iter().map(|s| s.to_string()).collect();
        want.push(rig.cwd.clone());
        want.push("--".into());
        want.extend(pi_argv());
        assert_eq!(clean[0].0, want);
        let mut want_env = env.clone();
        want_env.insert("WEZTERM_UNIX_SOCKET".into(), paths.sock.to_string_lossy().into_owned());
        assert_eq!(clean[0].1, want_env, "環境＝給的環境加 socket 位置，沒有設定檔路徑或其他東西");
        drop(clean);
        assert_eq!(count_sub(&rig.runner, "spawn"), 1);
        assert!(rig.runner.inner.calls.borrow().iter().all(|(a, _)| a.first().map(String::as_str) == Some("cli")), "沒有 wezterm-gui（start）也沒有別的啟動");
        assert!(started_args(&rig.runner).is_empty());
        let titles: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "set-tab-title")).collect();
        assert_eq!(titles[0].0, ["cli", "--no-auto-start", "set-tab-title", "--pane-id", "9", "ASN:1"]);
        assert_eq!(titles[0].1.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(paths.sock.to_string_lossy().as_ref()));
        assert!(rig.runner.killed().is_empty());
        let listed = rig.svc.list();
        assert_eq!((listed[0].pid, listed[0].started_ms), (MUX_PID, Some(1000)));
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"][0]["mux"], true);
        assert_eq!((v["terms"][0]["pid"].as_u64(), v["terms"][0]["pane_id"].as_u64()), (Some(u64::from(MUX_PID)), Some(9)));
    }

    #[test]
    fn 終端面板的_agy_在_mux_模式也只拿白名單環境() {
        let (rig, paths) = mux_rig();
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let clean = rig.runner.inner.clean_calls.borrow();
        assert_eq!(clean.len(), 1);
        let mut want: EnvVars = crate::launch::config::child_env().into_iter().collect();
        want.insert("WEZTERM_UNIX_SOCKET".into(), paths.sock.to_string_lossy().into_owned());
        assert_eq!(clean[0].1, want);
        assert!(clean[0].0.ends_with(&["--".to_string(), "C:/bin/agy.exe".to_string()]));
    }

    #[test]
    fn 每條_cli_都帶_no_auto_start_與_mux_的_socket() {
        let (rig, paths) = mux_rig();
        let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
        rig.svc.read(&id, 5).unwrap();
        rig.svc.rename(&id, "新名").unwrap();
        rig.svc.confirm_send(&id, "hi", true).unwrap();
        rig.svc.stop(&id).unwrap();
        let calls = cli_calls(&rig.runner);
        assert!(calls.len() >= 6);
        for (a, env) in &calls {
            assert_eq!(&a[..2], ["cli", "--no-auto-start"], "{a:?}");
            assert_eq!(env.get("WEZTERM_UNIX_SOCKET").map(String::as_str), Some(paths.sock.to_string_lossy().as_ref()), "{a:?}");
        }
    }

    #[test]
    fn mux_重新啟動過_舊窗格的操作一律拒絕_不對新_mux_下指令_列也移除() {
        let (rig, paths) = mux_rig();
        let a = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let b = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let before = cli_calls(&rig.runner).len();
        // mux 當掉後被重新起來：pid 檔換成另一個（建立時間不同）
        std::fs::write(&paths.pid, "4001 1000").unwrap(); // 新的 mux（另一個編號、活著）
        let e = rig.svc.read(&a, 5).unwrap_err();
        assert!(e.contains("重新啟動過"), "{e}");
        assert!(rig.svc.confirm_send(&b, "hi", true).unwrap_err().contains("重新啟動過"));
        assert_eq!(cli_calls(&rig.runner).len(), before, "不對新 mux 下任何指令（舊的窗格編號可能對到別的夥伴）");
        assert!(rig.svc.list().is_empty(), "兩列都移除了");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty());
        // 關閉：視為已經關好，不下 kill-pane
        let c = {
            std::fs::write(&paths.pid, format!("{MUX_PID} 1000")).unwrap();
            rig.svc.start("agy", &rig.cwd, &rig.config).unwrap()
        };
        std::fs::write(&paths.pid, "4002 1000").unwrap();
        rig.svc.stop(&c).unwrap();
        assert_eq!(count_sub(&rig.runner, "kill-pane"), 0);
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 開窗格的指令連起都起不來_是沒啟動_逾時才當已啟動() {
        let (rig, _) = mux_rig();
        *rig.runner.inner.clean_err.borrow_mut() = Some(format!("{} W/wezterm.exe：找不到檔案", wezterm::CANNOT_RUN));
        let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
        assert!(matches!(e, crate::launch::win_term::WinOpenError::NotStarted(_)), "窗格一定沒開：可以退到原生主控台");
        *rig.runner.inner.clean_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".into());
        // 逾時後會去清單找剛開的窗格（#2424 B）；清單裡沒有，才是「已啟動的失敗」
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
        assert!(matches!(e, crate::launch::win_term::WinOpenError::Started(_)), "窗格可能已經開了：不退路");
    }

    /// #2424 X4：開窗時指令排隊沒送出（等不到位子、被暫停略過）窗格一定沒開：回「沒啟動」、不留「開窗結果不確定」的記號。
    /// 若又改成只認「執行檔起不來」，排隊沒送出會被當成已啟動（紅）
    #[test]
    fn 開窗格排隊沒送出_是沒啟動_不留不確定記號() {
        use crate::launch::cli_gate::{QUEUE_TIMEOUT, SKIPPED};
        use crate::launch::win_term::WinOpenError;
        let (rig, paths) = mux_rig();
        for e in [format!("{QUEUE_TIMEOUT}，排隊 20 秒仍輪不到，這次沒有送出"), format!("{SKIPPED}（約 30 秒後再試）")] {
            *rig.runner.inner.clean_err.borrow_mut() = Some(e);
            let err = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
            assert!(matches!(err, WinOpenError::NotStarted(_)), "指令沒送出＝窗格一定沒開，可以退路");
            assert!(!paths.dir.join("spawn-unsure").exists(), "沒送出不能留「結果不確定」的記號（會擋住收空 mux）");
        }
        // 對照：真的逾時（可能已經開了）要留記號
        *rig.runner.inner.clean_err.borrow_mut() = Some("WezTerm 指令逾時（15 秒），已結束該子行程".into());
        let err = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
        assert!(matches!(err, WinOpenError::Started(_)));
        assert!(paths.dir.join("spawn-unsure").exists(), "逾時要留記號");
    }

    #[test]
    fn 關閉只關窗格_不結束任何程序_也不列進_gui_清單() {
        let (rig, _) = mux_rig();
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert!(rig.svc.own_gui_pids().is_empty(), "mux 的編號不是 GUI，不能被切前景／背景或結束");
        assert!(rig.svc.own_gui_windows().is_empty());
        assert!(rig.svc.stop_gui(MUX_PID).unwrap_err().contains("不是 ASN 開的"));
        assert!(rig.runner.killed().is_empty());
        rig.svc.stop(&id).unwrap();
        let kills: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "kill-pane")).collect();
        assert_eq!(kills.len(), 1);
        assert_eq!(kills[0].0, ["cli", "--no-auto-start", "kill-pane", "--pane-id", "9"]);
        assert!(rig.runner.killed().is_empty(), "絕不 kill_tree（會把所有夥伴一起結束）");
        assert!(rig.svc.list().is_empty());
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty());
    }

    #[test]
    fn wezterm_stop_看到_mux_視窗一律拒絕且不動任何程序() {
        let (rig, paths) = mux_rig();
        let fs = FakeFs { files: rig.files.clone() };
        let dir = WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() };
        let w = WezTerm::new(dir, "cfg.lua".into(), "H".into(), &rig.runner, &fs);
        let win = Window { gui_pid: MUX_PID, sock: paths.sock, started_ms: Some(1000), mux: true };
        assert!(w.stop(&win).unwrap_err().contains("共用的終端服務"));
        assert!(rig.runner.killed().is_empty());
        // 對照：同樣的內容不是 mux 就會結束（證明拒絕來自 mux 旗標，不是別的條件）
        w.stop(&Window { mux: false, ..win }).unwrap();
        assert_eq!(rig.runner.killed(), vec![MUX_PID]);
    }

    #[test]
    fn 設標題失敗只關那個窗格_回已啟動() {
        let (rig, _) = mux_rig();
        *rig.runner.inner.fail_substr.borrow_mut() = Some("set-tab-title".into());
        let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
        let crate::launch::win_term::WinOpenError::Started(m) = e else { panic!("窗格已經開了，應該是已啟動的失敗") };
        assert!(m.contains("無法設定終端標題"), "{m}");
        let kills: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "kill-pane")).collect();
        assert_eq!(kills.len(), 1, "只關剛開的那個窗格");
        assert_eq!(kills[0].0, ["cli", "--no-auto-start", "kill-pane", "--pane-id", "9"]);
        assert!(rig.runner.killed().is_empty());
        assert!(rig.svc.list().is_empty() && rig.svc.own_gui_pids().is_empty());
    }

    #[test]
    fn 開窗格回的不是編號_當作已啟動_不退路再開一份_也不關任何東西() {
        let (rig, paths) = mux_rig();
        *rig.runner.inner.spawn_out.borrow_mut() = "不是編號".into();
        // 清單裡找不到剛開的窗格（找得到就直接登記，見 term_spawn_recover_tests）
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
        assert!(matches!(e, crate::launch::win_term::WinOpenError::Started(_)), "窗格可能其實開了：不能讓呼叫端退到原生主控台再開一份");
        assert_eq!(count_sub(&rig.runner, "kill-pane"), 0);
        // pid 檔對不上（不是 ASN 起的 mux）：不在裡面開
        std::fs::write(&paths.pid, format!("{MUX_PID} 777")).unwrap();
        *rig.runner.inner.spawn_out.borrow_mut() = "9".into();
        let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap_err();
        assert!(matches!(e, crate::launch::win_term::WinOpenError::NotStarted(_)));
        assert_eq!(count_sub(&rig.runner, "spawn"), 1, "第二次沒有再 spawn");
    }

    /// 同一份對照表檔、同一組假執行器，另起一個服務（等於 ASN 重啟）
    /// 對照表現行的列裡有沒有這個終端編號
    fn has_row(svc: &TermService<FakeRunner, FakeFs>, id: &str) -> bool {
        svc.inner.lock().unwrap().sessions.iter().any(|s| s.id == id)
    }

    fn restarted(rig: &Rig, mux_on: bool) -> TermService<FakeRunner, FakeFs> {
        let mut svc = TermService::fixed(
            WezTermDir { gui: Some("W/wezterm-gui.exe".into()), cli: "W/wezterm.exe".into() },
            "cfg.lua".into(),
            rig.store.clone(),
            rig.home.clone(),
            rig.runner.clone(),
            FakeFs { files: rig.files.clone() },
        );
        svc.set_use_mux(mux_on);
        svc.set_mux_base(rig.svc.mux_base.clone().unwrap());
        svc
    }

    #[test]
    fn 對照表寫出_mux_欄位_重啟後認回來() {
        let (rig, _) = mux_rig();
        let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let svc2 = restarted(&rig, true);
        svc2.reclaim().unwrap();
        let listed = svc2.list();
        assert_eq!((listed[0].id.as_str(), listed[0].pid, listed[0].started_ms), (id.as_str(), MUX_PID, Some(1000)));
        assert!(svc2.own_gui_pids().is_empty(), "認回來的 mux 窗格照樣不是 GUI");
        svc2.stop(&id).unwrap();
        assert_eq!(count_sub(&rig.runner, "kill-pane"), 1);
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 重啟認領_pid_檔對不上或窗格沒標記就不認() {
        // pid 檔記的 mux 不是這個建立時間：不認、不結束
        let (rig, paths) = mux_rig();
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        std::fs::write(&paths.pid, format!("{MUX_PID} 777")).unwrap();
        let svc2 = restarted(&rig, true);
        svc2.reclaim().unwrap();
        assert!(svc2.list().is_empty());
        assert!(rig.runner.killed().is_empty());

        // 窗格清單裡沒有 ASN 標記：不認
        let (rig, _) = mux_rig();
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = one_pane("default", "別人的", 9, 0);
        let svc2 = restarted(&rig, true);
        svc2.reclaim().unwrap();
        assert!(svc2.list().is_empty());
    }

    #[test]
    fn 重啟認領_開關沒開就不碰_列留著_打開後認得() {
        let (rig, _) = mux_rig();
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let before = rig.runner.args().len();
        let svc2 = restarted(&rig, false);
        svc2.reclaim().unwrap();
        assert!(svc2.list().is_empty());
        assert_eq!(rig.runner.args().len(), before, "不下 cli");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert_eq!(v["terms"][0]["mux"], true, "列還在檔案裡");
        let svc3 = restarted(&rig, true);
        svc3.reclaim().unwrap();
        assert_eq!(svc3.list().len(), 1);
    }

    /// 上次開的夥伴還活在 mux 裡，這次因工作群組不用 mux（#759）：不碰舊夥伴，也查不到它（切不到前景）；
    /// 這次開的新視窗寫對照表時不會把舊列洗掉，下次用 mux 開 ASN 就接回。
    /// 不會多開一份：開新夥伴前查的是工作階段，不看 mux（local.rs 的「同名夥伴還活著_不開新的」「切前景失敗仍回existing」）
    #[test]
    fn 這次不用_mux_舊夥伴不碰也查不到_新視窗不洗掉舊列_下次接回() {
        let (rig, _) = mux_rig();
        let old = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        let before = rig.runner.args().len();
        let svc2 = restarted(&rig, false);
        svc2.reclaim().unwrap();
        assert!(svc2.list().is_empty());
        assert_eq!(rig.runner.args().len(), before, "不下 cli，不碰舊夥伴");
        assert!(!has_row(&svc2, &old), "舊列不在這次現行的表裡：切不到前景");
        let new = svc2.start("agy", &rig.cwd, &rig.config).unwrap();
        assert_ne!(new, old);
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        let rows = v["terms"].as_array().unwrap();
        assert!(rows.iter().any(|t| t["id"] == old.as_str() && t["mux"] == true), "舊列還在：{rows:?}");
        assert!(rows.iter().any(|t| t["id"] == new.as_str() && t.get("mux").is_none()), "新視窗不是 mux：{rows:?}");
        let svc3 = restarted(&rig, true);
        svc3.reclaim().unwrap();
        assert!(svc3.list().iter().any(|s| s.id == old), "下次接回");
    }

    #[test]
    fn 舊列沒有_mux_欄_就算開關開著也照第_1_階段認領() {
        let (rig, _) = mux_rig();
        rig.files.borrow_mut().insert(sock());
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4", 7, 1);
        write_store(&rig.store, 4, &row("4", "grok", "1000", ""));
        let svc2 = restarted(&rig, true);
        svc2.reclaim().unwrap();
        assert_eq!(svc2.list()[0].pid, 42);
        assert_eq!(svc2.own_gui_pids(), vec![42], "第 1 階段的視窗照舊算 GUI");
    }

    // ---- B2c：看畫面的 GUI、前台／背景、關閉、登錄檔

    /// 開一個 claude 夥伴視窗（在 mux 裡），回終端編號
    fn open_partner(rig: &Rig) -> String {
        let (id, pid) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
        assert_eq!(pid, MUX_PID);
        rig.svc.test_tag_rows();
        id
    }

    /// `test_tag_rows` 替標題寫著 `label` 的列記下的那個代號
    fn code_of(label: &str) -> crate::partner::id::PartnerId {
        crate::launch::mux_watch::Member::from(label).id
    }

    /// 看不到任何程序的程序來源：收發橋認列時只剩開窗帶的對話編號可對
    struct NoProcs;
    impl crate::launch::switch::Os for NoProcs {
        fn cmdline(&self, _pid: u32) -> Option<String> {
            None
        }
        fn processes(&self) -> Vec<crate::launch::switch::Proc> {
            Vec::new()
        }
        fn alive(&self, _pid: u32) -> bool {
            false
        }
        fn started_ms(&self, _pid: u32) -> Option<u64> {
            None
        }
        fn close_window(&self, _pid: u32) -> bool {
            false
        }
        fn terminate(&self, _pid: u32) -> Result<(), String> {
            Err("測試不結束程序".into())
        }
    }

    /// 走收發橋認完人後的入口：帶著這段對話的那一列是 `label` 那一位（`waiting`＝還在等本人按確認）
    fn note_by_session(svc: &TermService<FakeRunner, FakeFs>, session: &str, label: &str, waiting: bool) {
        let seen = crate::launch::term::term_ident::TermSeen { pid: 0, session: Some(session.into()), partner: code_of(label), waiting };
        svc.note_partners(&NoProcs, &[seen]).unwrap();
    }

    /// #2479：卡在第一次確認畫面的視窗看得到畫面；代號不寫到列上，監看不多算。進到對話後才寫到列上、算進監看
    #[test]
    fn _2479_等本人按確認的視窗_看得到畫面_監看不多算() {
        use crate::launch::term::term_state::TermState;
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
        let me = code_of("小乙");
        let layout = rig.svc.table_layout();
        note_by_session(&rig.svc, "sid-1", "小乙", true);
        assert_eq!(rig.svc.term_id_of_partner(Some(&me)), Ok(id));
        assert!(rig.svc.in_service_of_partner(Some(&me)));
        assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Ok);
        assert_eq!(rig.svc.inner.lock().unwrap().sessions[0].partner_id, None, "等確認的不寫到列上");
        assert!(rig.svc.mux_snapshot().expect("監看快照").partners.is_empty(), "監看照舊不算這一列");
        // 下一輪沒有人在等了、也沒認到：看畫面那份整份換掉
        note_by_session(&rig.svc, "沒有列帶著它", "小乙", true);
        assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Gone);
        note_by_session(&rig.svc, "sid-1", "小乙", false);
        assert_eq!(rig.svc.inner.lock().unwrap().sessions[0].partner_id, Some(me.clone()), "進到對話：寫到列上");
        assert_eq!(rig.svc.mux_snapshot().expect("監看快照").partners.len(), 1);
        assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Ok);
        assert_eq!(rig.svc.table_layout(), layout, "認人不改變有哪些列");
    }

    /// #2479：本機看畫面照列上記的夥伴代號找。列上還沒有代號、沒給代號、別的代號都看不到；標題改了照樣找得到
    #[test]
    fn _2479_看畫面_照列上的夥伴代號找_不看標題() {
        use crate::launch::term::term_state::TermState;
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
        let me = code_of("小乙");
        assert!(rig.svc.term_id_of_partner(Some(&me)).is_err(), "收發橋還沒認到：列上沒有代號");
        assert!(!rig.svc.in_service_of_partner(Some(&me)));
        assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Gone);
        rig.svc.test_tag_rows();
        assert_eq!(rig.svc.term_id_of_partner(Some(&me)), Ok(id.clone()));
        assert!(rig.svc.in_service_of_partner(Some(&me)));
        assert_eq!(rig.svc.partner_term_state(Some(&me)).state, TermState::Ok);
        assert_eq!(rig.svc.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 });
        assert_eq!(rig.svc.term_id_of_partner(Some(&me)), Ok(id), "改名不影響");
        for other in [None, Some(&code_of("小丙"))] {
            assert_eq!(rig.svc.term_id_of_partner(other), Err("這位夥伴不是 ASN 開的視窗，這裡看不到畫面".to_string()), "標題上的新名字算出的代號對不到");
            assert!(!rig.svc.in_service_of_partner(other));
            assert_eq!(rig.svc.partner_term_state(other).state, TermState::Gone);
        }
    }

    /// 看畫面的 GUI 的啟動呼叫（參數開頭是 --config-file）
    fn view_spawns(r: &FakeRunner) -> Vec<(Vec<String>, EnvVars)> {
        r.inner.calls.borrow().iter().filter(|(a, _)| a.first().map(String::as_str) == Some("--config-file")).cloned().collect()
    }

    fn kill_panes(r: &FakeRunner) -> usize {
        count_sub(r, "kill-pane")
    }

    #[test]
    fn 開窗後_前台要開畫面_背景不開() {
        let (rig, _paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.show_after_open(&id, true);
        assert!(view_spawns(&rig.runner).is_empty(), "背景開：不開畫面");
        rig.svc.show_after_open(&id, false);
        assert_eq!(view_spawns(&rig.runner).len(), 1, "前台：開看畫面的 GUI");
        assert!(rig.svc.viewing(&id));
    }

    #[test]
    fn 看畫面_只起一個_gui_參數與白名單環境正確() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        let spawns = view_spawns(&rig.runner);
        assert_eq!(spawns.len(), 1);
        let want: Vec<String> = ["--config-file", paths.config.to_string_lossy().as_ref(), "--config", "initial_cols=120", "--config", "initial_rows=40", "connect", "asn", "--workspace", &format!("asn-{id}")].iter().map(|s| s.to_string()).collect();
        assert_eq!(spawns[0].0, want);
        let want_env: EnvVars = crate::launch::config::child_env().into_iter().collect();
        assert_eq!(spawns[0].1, want_env, "只給白名單環境");
        assert!(spawns[0].1.keys().all(|k| !k.to_ascii_uppercase().starts_with("WEZTERM_")), "不帶 WEZTERM_*（含 socket 位置）");
        assert!(paths.config.is_file(), "設定檔在（GUI 靠它找 asn 這個連線）");
        assert!(rig.svc.viewing(&id));
        assert!(rig.runner.killed().is_empty());
        assert_eq!(kill_panes(&rig.runner), 0);
    }

    /// 假的 wezterm-gui 程序：命令列照 `view_args` 的樣子
    fn gui_cmdline(config: &Path, workspace: &str) -> Vec<String> {
        let mut c = vec!["C:\\W\\wezterm-gui.exe".to_string()];
        c.extend(view_args(config, workspace));
        c
    }

    /// #2309：只重開 ASN（整台沒重開機）時，viewers 清空、GUI 還在；掃描要把它找回來，viewing 回真
    #[test]
    fn _2309_重開_asn_後認回還開著的看畫面_gui() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        assert!(rig.svc.viewing(&id), "重開前有登記");
        // 重開 ASN：記憶體裡的登記沒了，但 GUI 程序還在
        rig.svc.inner.lock().unwrap().viewers.clear();
        assert!(!rig.svc.viewing(&id), "重開後登記是空的");
        *rig.runner.inner.gui_procs.borrow_mut() = vec![(77, gui_cmdline(&paths.config, &format!("asn-{id}")))];
        let (known, n) = rig.svc.adopt_viewers();
        assert_eq!((known, n), (1, 1));
        assert!(rig.svc.viewing(&id), "認回後 viewing 為真（hidden 會記成 false）");
        // 再掃一次不會重複登記
        assert_eq!(rig.svc.adopt_viewers(), (1, 0));
        assert_eq!(rig.svc.inner.lock().unwrap().viewers.len(), 1);
        // 後續關窗偵測照原本機制：unview 會結束認回的那個程序
        rig.svc.unview(&id).unwrap();
        assert_eq!(rig.runner.killed(), vec![77]);
        assert!(!rig.svc.viewing(&id));
    }

    #[test]
    fn _2309_別的設定檔或_domain_的_gui_不認回() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        let mut other_domain = gui_cmdline(&paths.config, &format!("asn-{id}"));
        let k = other_domain.iter().position(|a| a == "asn").unwrap();
        other_domain[k] = "別人".into();
        let other_cfg = gui_cmdline(Path::new("C:\\Users\\x\\.wezterm.lua"), &format!("asn-{id}"));
        *rig.runner.inner.gui_procs.borrow_mut() = vec![(70, other_domain), (71, other_cfg), (72, vec!["wezterm-gui.exe".into(), "start".into()])];
        assert_eq!(rig.svc.adopt_viewers(), (1, 0));
        assert!(!rig.svc.viewing(&id));
    }

    /// #2464：服務換掉、對照表的列被 sweep_missing 拿掉，連同這一列的看畫面視窗一起收；
    /// 使用者自己的 wezterm（別的設定檔）、別的編號的看畫面視窗不動
    #[test]
    fn _2464_服務換掉_舊列被拿掉時_連同它的看畫面視窗一起收() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        assert!(rig.svc.viewing(&id));
        // 另一個編號的看畫面視窗（不屬於被拿掉的列）
        rig.svc.inner.lock().unwrap().viewers.push(Viewer { id: "77".into(), pid: 55, started_ms: 1000, starting: false });
        *rig.runner.inner.gui_procs.borrow_mut() = vec![(70, gui_cmdline(Path::new("C:\\Users\\x\\.wezterm.lua"), &format!("asn-{id}")))];
        std::fs::write(&paths.pid, "4001 1000").unwrap();
        snap(&rig.svc);
        assert_eq!(stored_terms(&rig), 0, "舊 mux 的列收掉了");
        let killed = rig.runner.killed();
        assert!(killed.contains(&42), "這一列的看畫面視窗要收：{killed:?}");
        assert!(!killed.contains(&55), "別的編號的不動：{killed:?}");
        assert!(!killed.contains(&70), "使用者自己的 wezterm 不動：{killed:?}");
        let g = rig.svc.inner.lock().unwrap();
        assert!(g.viewers.iter().all(|v| v.id != id), "紀錄也清掉");
        assert!(g.viewers.iter().any(|v| v.id == "77"));
    }

    /// #2464：操作前核對（verify_mux）發現服務已換掉、拿掉列時，同樣收掉它的看畫面視窗
    #[test]
    fn _2464_核對時服務已換掉_拿掉列也收它的看畫面視窗() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        std::fs::write(&paths.pid, "4001 1000").unwrap();
        assert!(rig.svc.view(&id).is_err(), "服務換掉了，對新服務不下指令");
        assert_eq!(stored_terms(&rig), 0);
        assert!(rig.runner.killed().contains(&42), "看畫面視窗要收：{:?}", rig.runner.killed());
        assert!(!rig.svc.viewing(&id));
    }

    /// #2464：重啟終端服務停掉舊服務後，記著的看畫面視窗都收掉
    #[test]
    fn _2464_重啟終端服務後_舊的看畫面視窗被收() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let r = rig.svc.restart_mux_with(false, |_| Ok(()), |_| {}, |_| {});
        assert_eq!(r, Ok(()), "{r:?}");
        let killed = rig.runner.killed();
        assert!(killed.contains(&MUX_PID), "舊服務被停：{killed:?}");
        assert!(killed.contains(&42), "連到舊服務的看畫面視窗被收：{killed:?}");
        assert!(rig.svc.inner.lock().unwrap().viewers.iter().all(|v| v.id != id));
    }

    /// #2464（一審）：接回重開畫面看名單的 hidden，hidden 來自「看畫面開著沒」。重啟時舊視窗被收、舊列還沒拿掉之前，
    /// 名單更新照舊會問一次；這時要回報「開著」，不能記成背景（否則接回後夥伴的畫面不會重開）。
    /// 這裡照名單的算法（visible_for_resume）算 hidden，再照接回的開窗（show_after_open）：要有一次新的看畫面啟動，舊的被收
    #[test]
    fn _2464_重啟終端服務後_原本開著畫面的夥伴接回時畫面會重開_舊的被收() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        assert_eq!(view_spawns(&rig.runner).len(), 1);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let hidden_seen = std::cell::Cell::new(None::<bool>);
        let r = rig.svc.restart_mux_with(
            false,
            // 起新服務：寫回 pid 檔（假的，這裡讓同一列核對得過，才開得出新的看畫面）
            |_| {
                std::fs::write(&paths.pid, format!("{MUX_PID} 1000")).unwrap();
                Ok(())
            },
            |_names| {
                // 名單更新在重啟後、接回前問一次：舊視窗已經收了（visible=false），但名單要看到「開著」
                let q = rig.svc.console_query_mux(&id);
                assert_eq!(q["visible"], false, "舊視窗已收");
                let hidden = q["visible_for_resume"] != true;
                hidden_seen.set(Some(hidden));
                // 接回開窗：同一個夥伴（這裡沿用這個編號），hidden=false 才會去開看畫面
                rig.svc.show_after_open(&id, hidden);
            },
            |_| {},
        );
        assert_eq!(r, Ok(()), "{r:?}");
        assert_eq!(hidden_seen.get(), Some(false), "原本開著畫面的夥伴，接回時不能被記成背景");
        assert!(rig.runner.killed().contains(&42), "舊的看畫面視窗被收：{:?}", rig.runner.killed());
        assert_eq!(view_spawns(&rig.runner).len(), 2, "接回後畫面重開（新的看畫面啟動）");
        // 列被拿掉（服務又換掉）之後，記號清掉，不再視同開著
        assert_eq!(rig.svc.console_query_mux(&id)["visible_for_resume"], true);
        rig.svc.rows_removed(std::slice::from_ref(&id), "測試");
        assert_eq!(rig.svc.console_query_mux(&id)["visible_for_resume"], false);
    }

    /// #2464（二審）：停服務失敗（舊服務還活著）時，看畫面視窗不收、不記「視同開著」、viewers 紀錄還在
    #[test]
    fn _2464_重啟終端服務_停失敗時看畫面視窗不收_紀錄與記號都不動() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        // 結束不掉：舊服務還活著，停回錯誤（不是「本來就沒在跑」）
        *rig.runner.inner.survive_kill.borrow_mut() = true;
        let r = rig.svc.restart_mux_with(false, |_| panic!("停失敗不該起新的"), |_| panic!("不該接回"), |_| {});
        assert!(r.is_err(), "停失敗要回錯：{r:?}");
        let killed = rig.runner.killed();
        assert!(!killed.contains(&42), "舊服務還活著，看畫面視窗不能收：{killed:?}");
        let g = rig.svc.inner.lock().unwrap();
        assert!(g.viewers.iter().any(|v| v.id == id), "viewers 紀錄還在");
        assert!(g.kept_view.is_empty(), "不記視同開著");
        drop(g);
        assert!(rig.svc.viewing(&id));
    }

    /// #2464：認領掃描時，ASN 的看畫面視窗但連的 workspace 不在名單上＝收；名單上的認回；別人的 wezterm 不動；名單空時不動
    #[test]
    fn _2464_認領掃描_對不到名單的舊看畫面視窗被收_別人的不動() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        let mut other_domain = gui_cmdline(&paths.config, "asn-101");
        let k = other_domain.iter().position(|a| a == "asn").unwrap();
        other_domain[k] = "別人".into();
        *rig.runner.inner.gui_procs.borrow_mut() = vec![
            (80, gui_cmdline(&paths.config, "asn-101")),
            (81, gui_cmdline(Path::new("C:\\Users\\x\\.wezterm.lua"), "asn-101")),
            (82, vec!["wezterm-gui.exe".into(), "start".into()]),
            (83, gui_cmdline(&paths.config, &format!("asn-{id}"))),
            (84, other_domain),
        ];
        // 這個孤兒視窗的父程序（舊 ASN）已經結束
        rig.runner.inner.parents.borrow_mut().insert(80, 900);
        rig.runner.inner.dead_pids.borrow_mut().insert(900);
        assert_eq!(rig.svc.adopt_viewers(), (1, 1));
        assert_eq!(rig.runner.killed(), vec![80], "只收對不到名單的 ASN 看畫面視窗");
        assert!(rig.svc.viewing(&id), "名單上的照常認回");
    }

    /// #2464（二審）：暫時接不回（parked）的夥伴也在名單上，它開著的看畫面視窗不能被當孤兒收掉；真的不在名單上的照收
    #[test]
    fn _2464_認領掃描_暫時接不回的夥伴開著的看畫面視窗不收() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.inner.lock().unwrap().parked.push(StoreTerm {
            id: "101".into(),
            profile: "claude".into(),
            pid: 42,
            started_ms: Some(1000),
            pane_id: 5,
            workspace: "asn-101".into(),
            title: "ASN:101".into(),
            cwd: String::new(),
            send_granted: false,
            kind: String::new(),
            session_id: None,
            mux: true,
            exit_nonce: None,
            partner_id: None,
        });
        *rig.runner.inner.gui_procs.borrow_mut() = vec![
            (80, gui_cmdline(&paths.config, "asn-101")),
            (81, gui_cmdline(&paths.config, "asn-102")),
            (83, gui_cmdline(&paths.config, &format!("asn-{id}"))),
        ];
        // 兩個視窗的父程序都已結束（沒有父程序資料會被「查不到不收」擋掉，測不到 parked 核對）
        rig.runner.inner.parents.borrow_mut().insert(80, 900);
        rig.runner.inner.parents.borrow_mut().insert(81, 900);
        rig.runner.inner.dead_pids.borrow_mut().insert(900);
        assert_eq!(rig.svc.adopt_viewers(), (1, 1));
        assert_eq!(rig.runner.killed(), vec![81], "parked 那位的視窗不收，只收真的不在名單上的");
    }

    /// 一個名單上對不到的 ASN 看畫面視窗（pid 80，建立時間預設 1000），父程序 900 的狀況由呼叫端設定；回「被結束的程序」
    fn adopt_with_parent(parent: impl FnOnce(&Rig)) -> Vec<u32> {
        let (rig, paths) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.gui_procs.borrow_mut() = vec![(80, gui_cmdline(&paths.config, "asn-101"))];
        rig.runner.inner.parents.borrow_mut().insert(80, 900);
        parent(&rig);
        assert_eq!(rig.svc.adopt_viewers().0, 1);
        rig.runner.killed()
    }

    /// #2464（asn真）：同機同使用者的另一個 ASN 共用同一份 mux.lua。父程序是正在跑的 ASN（名字對、建立時間早於視窗）＝別人的，不收
    #[test]
    fn _2464_認領掃描_父程序是正在跑的_asn_不收() {
        let killed = adopt_with_parent(|rig| {
            rig.runner.inner.pid_started.borrow_mut().insert(900, vec![Some(500)]);
            rig.runner.inner.exes.borrow_mut().insert(900, PathBuf::from("C:/Users/u/AppData/Local/ASN/asn.exe"));
        });
        assert!(killed.is_empty(), "別的 ASN 開的視窗不能收：{killed:?}");
    }

    #[test]
    fn _2464_認領掃描_父程序已經不在_收() {
        let killed = adopt_with_parent(|rig| {
            rig.runner.inner.dead_pids.borrow_mut().insert(900);
        });
        assert_eq!(killed, vec![80]);
    }

    /// 父程序編號還在，但建立時間晚於視窗＝編號被別的程序重用，視為父程序不在
    #[test]
    fn _2464_認領掃描_父程序編號被重用_收() {
        let killed = adopt_with_parent(|rig| {
            rig.runner.inner.pid_started.borrow_mut().insert(900, vec![Some(2_000)]);
            rig.runner.inner.exes.borrow_mut().insert(900, PathBuf::from("C:/Users/u/AppData/Local/ASN/asn.exe"));
        });
        assert_eq!(killed, vec![80]);
    }

    /// 父程序還在、建立時間也早，但不是 ASN（名字不對）＝不是別的 ASN 開的，收
    #[test]
    fn _2464_認領掃描_父程序不是_asn_收() {
        let killed = adopt_with_parent(|rig| {
            rig.runner.inner.pid_started.borrow_mut().insert(900, vec![Some(500)]);
            rig.runner.inner.exes.borrow_mut().insert(900, PathBuf::from("C:/Windows/explorer.exe"));
        });
        assert_eq!(killed, vec![80]);
    }

    /// 查不到父程序（程序表讀不到）：不收
    #[test]
    fn _2464_認領掃描_查不到父程序_不收() {
        let killed = adopt_with_parent(|rig| {
            rig.runner.inner.parents.borrow_mut().clear();
        });
        assert!(killed.is_empty(), "{killed:?}");
    }

    #[test]
    fn _2464_認領掃描_名單是空的時候不收() {
        let (rig, paths) = mux_rig();
        *rig.runner.inner.gui_procs.borrow_mut() = vec![(80, gui_cmdline(&paths.config, "asn-101"))];
        assert_eq!(rig.svc.adopt_viewers(), (0, 0));
        assert!(rig.runner.killed().is_empty(), "名單還沒接回來，不能動");
    }

    #[test]
    fn 看畫面_舊版設定檔補成現在的內容_連不上時不自己起_mux() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        std::fs::write(&paths.config, "return { unix_domains = { { name = 'asn', socket_path = [[x]] } } }").unwrap();
        rig.svc.view(&id).unwrap();
        let cfg = std::fs::read_to_string(&paths.config).unwrap();
        assert_eq!(cfg, mux::config_text(&paths.sock));
        assert!(cfg.contains("automatically_reload_config = false"), "補寫後的設定檔也要關掉自動重讀，否則心跳檔變動會讓看畫面的程序一直留下控制代碼（#2427）");
        assert!(cfg.contains("no_serve_automatically = true"), "wezterm connect 不吃 --no-auto-start，要靠設定擋");
        assert!(cfg.contains("exit_behavior = \"Hold\"") && cfg.contains("exit_behavior_messaging = \"None\""), "結束時不印整串包裝指令，免得擠掉結束標記");
    }

    #[test]
    fn 守門_看畫面的檢查與登記正在開在同一次持鎖裡() {
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        let body = &src[src.find("    pub fn view(&self, id: &str) -> Result<(), String> {").unwrap()..src.find("    fn start_viewer(&self, id: &str)").unwrap()];
        let locked = &body[body.find("let mut g = self.inner.lock().unwrap();").unwrap()..body.find("if let Some(pid) = front {").unwrap()];
        assert!(locked.contains("starting: true"), "登記正在開要在同一次持鎖裡，不然兩個請求會各開一個 GUI");
        assert_eq!(body.matches("starting: true").count(), 1);
    }

    #[test]
    fn 看畫面_已經開著就不再開第二個() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        rig.svc.view(&id).unwrap();
        assert_eq!(view_spawns(&rig.runner).len(), 1, "還活著的 GUI 不重開");
        // 使用者自己把畫面關了（程序已經不在）：再看就開新的
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![None]);
        rig.svc.view(&id).unwrap();
        assert_eq!(view_spawns(&rig.runner).len(), 2);
    }

    #[test]
    fn 背景_只收看畫面的_gui_窗格與_mux_都不動() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        rig.svc.unview(&id).unwrap();
        assert_eq!(rig.runner.killed(), vec![42], "只結束看畫面的那個程序");
        assert!(!rig.runner.killed().contains(&MUX_PID));
        assert_eq!(kill_panes(&rig.runner), 0, "窗格照常跑");
        assert!(has_row(&rig.svc, &id), "對照表的列還在");
        assert!(!rig.svc.viewing(&id));
        // 沒有畫面時的背景什麼都不做
        rig.svc.unview(&id).unwrap();
        assert_eq!(rig.runner.killed(), vec![42]);
    }

    #[test]
    fn 背景_結束失敗不當成功_保留紀錄_回錯_再按前台不多開() {
        // #596：taskkill 啟動失敗時看畫面的 GUI 還活著；原本照樣清紀錄，按鈕翻回「前台顯示」，再按就多開一個
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        let spawns = view_spawns(&rig.runner).len();
        *rig.runner.inner.survive_kill.borrow_mut() = true;
        let err = rig.svc.unview(&id).unwrap_err();
        assert!(err.contains("沒有關掉"), "{err}");
        assert!(rig.svc.viewing(&id), "還活著，紀錄要留著：按鈕才不會翻成『前台顯示』");
        // 再按前台：只把既有的叫到前面，不再開一個
        rig.svc.view(&id).unwrap();
        assert_eq!(view_spawns(&rig.runner).len(), spawns, "沒有多開");
        // 之後結束成功就能收掉
        *rig.runner.inner.survive_kill.borrow_mut() = false;
        rig.svc.unview(&id).unwrap();
        assert!(!rig.svc.viewing(&id));
    }

    #[test]
    fn 背景_程序編號被別的程序拿去用了就不結束() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(9_999)]);
        rig.svc.unview(&id).unwrap();
        assert!(rig.runner.killed().is_empty(), "建立時間對不上：不動");
    }

    #[test]
    fn 看畫面_剛起就結束_回固定的一句話_不影響窗格() {
        assert_eq!(VIEW_NO_DESKTOP, "這台電腦的桌面目前沒有人登入，開不了終端畫面；夥伴照常在背景執行");
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.runner.inner.sleeps.borrow_mut().clear(); // 開窗格後盯有沒有一開就結束的等待不算在看畫面的等待裡
        // 第一次問建立時間是起來了（5000），下一次問就沒了
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000), None]);
        let e = rig.svc.view(&id).unwrap_err();
        assert_eq!(e, VIEW_NO_DESKTOP);
        assert!(!rig.svc.viewing(&id));
        assert!(rig.runner.killed().is_empty(), "已經結束的不用殺，更不碰 mux");
        assert_eq!(kill_panes(&rig.runner), 0, "夥伴照常在背景執行");
        assert!(rig.runner.inner.sleeps.borrow().iter().all(|d| d.as_millis() <= 200), "等待都走 runner.sleep，每次很短");
        // 沒卡在「正在起」：之後再看，起得來就開
        rig.svc.view(&id).unwrap();
        assert!(rig.svc.viewing(&id));
        // 撐過判斷時間就算成功，不會一直等下去（3 秒／0.2 秒＝15 次）
        assert!(rig.runner.inner.sleeps.borrow().len() <= 16);
    }

    #[test]
    fn 看畫面_視窗冒出來但不到一秒就崩潰_回開不了_不算成功() {
        // B4 工作機實測：桌面沒人登入時 GUI 先冒出視窗，約 0.3 秒後崩潰
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.window_up.borrow_mut() = true;
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000), Some(5_000), None]);
        assert_eq!(rig.svc.view(&id).unwrap_err(), VIEW_NO_DESKTOP);
        assert!(!rig.svc.viewing(&id));
        assert!(rig.runner.killed().is_empty(), "已經結束的不用殺，更不碰 mux");
        assert_eq!(kill_panes(&rig.runner), 0, "夥伴照常在背景執行");
    }

    #[test]
    fn 看畫面_視窗出現而且活過一秒才算成功_不用等滿判斷時間() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.window_up.borrow_mut() = true;
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000); 20]);
        let before = rig.runner.inner.sleeps.borrow().len();
        rig.svc.view(&id).unwrap();
        assert!(rig.svc.viewing(&id));
        let waited: Duration = rig.runner.inner.sleeps.borrow()[before..].iter().sum();
        assert_eq!(waited, VIEW_MIN_ALIVE, "剛好等滿一秒：每次都核對建立時間，視窗早就出現也不提早算成功");
    }

    #[test]
    fn 看畫面_查不到建立時間也當開不了() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![None; 6]);
        assert_eq!(rig.svc.view(&id).unwrap_err(), VIEW_NO_DESKTOP);
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 看畫面_mux_換過就拒絕_不起_gui() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        std::fs::write(&paths.pid, "4001 1000").unwrap();
        let e = rig.svc.view(&id).unwrap_err();
        assert!(e.contains("重新啟動過"), "{e}");
        assert!(view_spawns(&rig.runner).is_empty());
        assert!(rig.svc.list().is_empty());
        assert!(!has_row(&rig.svc, &id), "舊的列也移除了");
    }

    #[test]
    fn 看畫面_沒開_mux_模式就拒絕() {
        let rig = make(default_profiles(), vec![]);
        let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
        assert!(rig.svc.view(&id).is_err());
        assert!(view_spawns(&rig.runner).is_empty());
        assert!(rig.svc.inner.lock().unwrap().sessions.iter().all(|s| !s.window.mux), "第 1 階段的視窗不是共用終端的窗格");
    }

    #[test]
    fn 依對話編號找夥伴列_只讀_同編號兩列以上不算() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        let r = rig.svc.partner_by_session("sid-1").expect("對照表有這一列");
        assert_eq!((r.id.as_str(), r.name.as_str(), r.session_id.as_str(), r.mux, r.gui_pid, r.started_ms), (id.as_str(), "小乙", "sid-1", true, MUX_PID, Some(1000)));
        assert!(rig.svc.partner_by_session("sid-2").is_none(), "沒有這個編號");
        assert!(rig.svc.partner_by_session("").is_none());
        assert_eq!(rig.svc.partner_refs().len(), 1);
        let dup = {
            let g = rig.svc.inner.lock().unwrap();
            let s = &g.sessions[0];
            Session { id: "99".into(), profile: s.profile.clone(), window: s.window.clone(), pane_id: s.pane_id, workspace: s.workspace.clone(), title: "ASN:99 小丙".into(), cwd: s.cwd.clone(), send_granted: s.send_granted, kind: s.kind.clone(), session_id: s.session_id.clone(), exit_nonce: None, partner_id: None }
        };
        rig.svc.inner.lock().unwrap().sessions.push(dup);
        assert_eq!(rig.svc.partner_refs().len(), 2);
        assert!(rig.svc.partner_by_session("sid-1").is_none(), "同一個編號對到兩列：不猜");
        assert!(rig.runner.killed().is_empty() && kill_panes(&rig.runner) == 0, "只讀，不動任何東西");
    }

    #[test]
    fn 關夥伴視窗_關窗格加收畫面_不結束_mux() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        rig.svc.stop_partner(&id).unwrap();
        let kills: Vec<_> = cli_calls(&rig.runner).into_iter().filter(|(a, _)| a.iter().any(|x| x == "kill-pane")).collect();
        assert_eq!(kills.len(), 1);
        assert_eq!(kills[0].0, ["cli", "--no-auto-start", "kill-pane", "--pane-id", "9"]);
        assert_eq!(rig.runner.killed(), vec![42], "只收看畫面的 GUI，絕不 kill_tree mux");
        assert!(!has_row(&rig.svc, &id), "對照表的列移除了");
        assert!(!rig.svc.viewing(&id));
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"].as_array().unwrap().is_empty());
    }

    #[test]
    fn 關夥伴視窗_沒有開畫面時什麼程序都不結束() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.stop_partner(&id).unwrap();
        assert_eq!(kill_panes(&rig.runner), 1);
        assert!(rig.runner.killed().is_empty());
    }

    #[test]
    fn 關夥伴視窗_mux_換過視為關好_畫面也收_不對新_mux_下指令() {
        let (rig, paths) = mux_rig();
        let id = open_partner(&rig);
        rig.svc.view(&id).unwrap();
        std::fs::write(&paths.pid, "4002 1000").unwrap();
        rig.svc.stop_partner(&id).unwrap();
        assert_eq!(kill_panes(&rig.runner), 0);
        assert_eq!(rig.runner.killed(), vec![42], "看舊 mux 的畫面沒有用了，收掉；mux 本身不動");
    }

    #[test]
    fn 關夥伴視窗_只收共用_mux_裡的夥伴視窗() {
        let (rig, _) = mux_rig();
        let panel = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert!(rig.svc.stop_partner(&panel).is_err(), "終端面板開的走 stop，不走這裡");
        assert!(rig.svc.stop_partner("999").is_err());
        let id = open_partner(&rig);
        // 終端面板的讀畫面、關閉等仍然拒絕夥伴視窗
        assert!(rig.svc.stop(&id).unwrap_err().contains("還不能從終端面板操作"));
        assert!(rig.svc.read(&id, 5).is_err());
        assert_eq!(kill_panes(&rig.runner), 0);
    }

    #[test]
    fn 名單前台背景_查詢與切換() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        assert_eq!(rig.svc.console_query_mux(&id), serde_json::json!({ "ok": true, "can_toggle": true, "visible": false, "visible_for_resume": false }));
        assert_eq!(rig.svc.console_set_mux(&id, true), serde_json::json!({ "ok": true, "visible": true }));
        assert_eq!(rig.svc.console_query_mux(&id)["visible"], true);
        assert_eq!(rig.svc.console_set_mux(&id, false), serde_json::json!({ "ok": true, "visible": false }));
        assert_eq!(rig.runner.killed(), vec![42]);
        // 失敗：原因要給前端顯示
        rig.runner.inner.pid_started.borrow_mut().insert(42, vec![Some(5_000), None]);
        let r = rig.svc.console_set_mux(&id, true);
        assert_eq!(r, serde_json::json!({ "ok": false, "reason": VIEW_NO_DESKTOP, "notify": true }));
    }

    /// 固定暗號（開窗時產生的暗號測試可預測）與一個「程式已結束」的畫面
    const NONCE: &str = "n0nce";
    const DEAD_SCREEN: &str = "claude 啟動失敗的輸出\n\n[asn-exit n0nce 1]\n";

    fn fix_nonce() {
        TEST_NONCE.with(|n| *n.borrow_mut() = Some(NONCE.to_string()));
    }

    #[test]
    fn 夥伴一開就以錯誤結束_回失敗帶結束碼_收掉窗格_不留對照表() {
        fix_nonce();
        let (rig, _) = mux_rig();
        *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
        TEST_LOG.with(|l| l.borrow_mut().clear());
        let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
        match e {
            crate::launch::win_term::WinOpenError::Exited(m) => assert_eq!(m, EXIT_SENTENCE),
            other => panic!("應該是「程式自己結束」，不是登記失敗：{other:?}"),
        }
        assert_eq!(kill_panes(&rig.runner), 1, "死窗格要收掉");
        assert!(rig.svc.inner.lock().unwrap().sessions.is_empty(), "沒有留下對照表的列");
    }

    /// 夥伴程式自己一開就結束的真實畫面：Codex 0.153.4 找不到名字時自己印的錯誤句＋包裝殼的結束訊息與標記，結束碼 1
    const CODEX_DEAD_SCREEN: &str = "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID to choose from existing sessions.\n\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n";
    const CODEX_ERROR_LINE: &str = "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID to choose from existing sessions.";
    const EXIT_SENTENCE: &str = "小乙 一開就結束了（結束碼 1），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。";

    /// 一開就結束（共用 mux 路徑）：不套「沒能登記視窗」那句；畫面是白話、沒有英文原文；原文（最後幾行）進 log，暗號不進 log
    #[test]
    fn 夥伴一開就結束_畫面白話_原文進log_不套登記失敗那句() {
        fix_nonce();
        let (rig, _) = mux_rig();
        *rig.runner.inner.screen.borrow_mut() = CODEX_DEAD_SCREEN.into();
        TEST_LOG.with(|l| l.borrow_mut().clear());
        // 開窗點（win_term::open_window）怎麼把 Exited 原樣交出去，另在 win_term 的測試守
        let e = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
        let shown = match e {
            crate::launch::win_term::WinOpenError::Exited(m) => m,
            other => panic!("應該是 Exited（程式自己結束），不是登記失敗：{other:?}"),
        };
        assert_eq!(shown, EXIT_SENTENCE);
        assert!(!shown.contains(crate::launch::win_term::STARTED_BUT_FAILED) && !shown.contains("沒能登記"), "那句講的是另一件事：{shown}");
        assert!(!shown.contains("ERROR") && !shown.contains("codex") && !shown.contains("asn-exit"), "畫面不放原文與內部用語：{shown}");
        let log = TEST_LOG.with(|l| l.borrow().join("\n"));
        assert!(log.contains(CODEX_ERROR_LINE), "原文要進 log：{log}");
        assert!(log.contains("結束碼 1") && log.contains("[ASN] 程式已結束"), "{log}");
        assert!(!log.contains(NONCE) && !log.contains("[asn-exit"), "暗號與標記不進 log：{log}");
    }

    /// 一開就結束時畫面尾段若有登入代碼、key、權杖：log 裡不出現原值（ui.log 夥伴讀得到）
    #[test]
    fn 夥伴一開就結束_畫面尾段的長權杖不進log() {
        fix_nonce();
        let tok = format!("sk-ant-oat01-{}", "AbCd".repeat(10));
        let (rig, _) = mux_rig();
        *rig.runner.inner.screen.borrow_mut() = format!("login failed, token {tok} rejected\nERROR: 短字 abc123 照留\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n");
        TEST_LOG.with(|l| l.borrow_mut().clear());
        let _ = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
        let log = TEST_LOG.with(|l| l.borrow().join("\n"));
        assert!(!log.contains("AbCdAbCd") && !log.contains(&tok), "權杖原值不能進 log：{log}");
        assert!(log.contains("login failed, token …略… rejected"), "只遮長字串、其餘照留：{log}");
        assert!(log.contains("短字 abc123 照留"), "{log}");
        assert_eq!(screen_tail(&format!("x {tok} y"), "n0nce"), vec!["x …略… y".to_string()]);
    }

    /// 終端照欄寬把長權杖折成兩行：兩段都不能進 log；普通文字剛好上下相連則照留、維持原本分行
    #[test]
    fn 畫面折行的長權杖_兩段都不進log_普通文字不被誤接() {
        fix_nonce();
        let tok = format!("sk-ant-oat01-{}", "xYz9".repeat(7)); // 13 + 28 = 41 字
        let (a, b) = tok.split_at(25);
        assert!(a.len() == 25 && b.len() >= 15);
        // 直接測 screen_tail：25＋16 切成兩行（前後還有別的字）；三行也要接得起來
        let t = screen_tail(&format!("login token {a}\n{b} rejected\n"), "n0nce");
        assert_eq!(t, vec!["login token …略…".to_string(), "…略… rejected".to_string()], "行數照留、兩行各自被遮：{t:?}");
        let (a1, rest) = tok.split_at(14);
        let (b1, c1) = rest.split_at(14);
        let t3 = screen_tail(&format!("x {a1}\n{b1}\n{c1} y\n"), "n0nce");
        assert_eq!(t3, vec!["x …略…".to_string(), "…略…".to_string(), "…略… y".to_string()], "{t3:?}");
        // 普通文字：上下兩行都以英數相連，接起來沒到 32 字，照留、仍是兩行
        assert_eq!(screen_tail("hello\nworld\n", "n0nce"), vec!["hello".to_string(), "world".to_string()]);
        assert_eq!(screen_tail("error: no session\n\nplease retry.\n", "n0nce"), vec!["error: no session".to_string(), "".to_string(), "please retry.".to_string()]);
        // 走完整的一開就結束：log 裡兩段都不出現
        let (rig, _) = mux_rig();
        *rig.runner.inner.screen.borrow_mut() = format!("login token {a}\n{b} rejected\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n");
        TEST_LOG.with(|l| l.borrow_mut().clear());
        let _ = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
        let log = TEST_LOG.with(|l| l.borrow().join("\n"));
        assert!(!log.contains(a) && !log.contains(b) && !log.contains("xYz9xYz9"), "兩段都不能進 log：{log}");
        assert!(log.contains("    login token …略…\n    …略… rejected"), "兩行各自被遮、行數照留：{log}");
    }

    /// 畫面裡有 32 字以上的長字串（對話編號、網址）時不能把整段併成一行再截斷：行數與最後一行的原因照留
    #[test]
    fn 畫面有長編號或網址_行數照留_最後的原因完整在log() {
        fix_nonce();
        let sid = "0123456789abcdef-0123456789abcdef-0123456789ab";
        let mut screen = format!("Resuming session {sid}\n");
        for n in 2..=13 {
            screen.push_str(&format!("step {n} of the startup sequence finished ok\n"));
        }
        screen.push_str("ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID.\n");
        let t = screen_tail(&screen, "n0nce");
        assert_eq!(t.len(), 14, "行數不變：{t:?}");
        assert_eq!(t[0], "Resuming session …略…", "{t:?}");
        // 編號結尾與下一行開頭相連，無法分辨是不是同一個折行的權杖：寧可多遮，下一行開頭那個字也算進範圍
        assert_eq!(t[1], "…略… 2 of the startup sequence finished ok", "{t:?}");
        assert_eq!(t[2], "step 3 of the startup sequence finished ok", "其餘行原樣：{t:?}");
        assert_eq!(t[13], "ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID.", "最後的原因完整：{t:?}");
        // 網址在中間：四行還是四行，不黏成一行（網址結尾與下一行開頭相連，下一行開頭那個字寧可多遮）
        let u = screen_tail("Error loading sessions\nsee https://example.com/a/very/long/path/that/goes/on/and/on/x\ninvalid key\nplease run codex login\n", "n0nce");
        assert_eq!(u, vec!["Error loading sessions".to_string(), "see https:…略…".to_string(), "…略… key".to_string(), "please run codex login".to_string()], "{u:?}");
        // 走完整的一開就結束：log 裡最後一行原因在、編號不在
        let (rig, _) = mux_rig();
        *rig.runner.inner.screen.borrow_mut() = format!("{screen}[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n");
        TEST_LOG.with(|l| l.borrow_mut().clear());
        let _ = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap_err();
        let log = TEST_LOG.with(|l| l.borrow().join("\n"));
        assert!(log.contains("ERROR: No saved session found with ID 測試名. Run `codex resume` without an ID."), "{log}");
        assert!(!log.contains(sid) && !log.contains("0123456789abcdef-0123"), "{log}");
    }

    #[test]
    fn 窗格最後約_20_行進_log_去控制字元_限長_空行與標記不算() {
        let long = "長".repeat(500);
        let mut text = String::new();
        for i in 1..=30 {
            text.push_str(&format!("行{i}\u{1b}[31m紅\u{7}\n"));
        }
        text.push_str(&format!("{long}\n\n  \n[asn-exit n0nce 9]\n"));
        let t = screen_tail(&text, "n0nce");
        assert_eq!(t.len(), 20, "最後 20 行");
        assert_eq!(t[0], "行12[31m紅", "控制字元（ESC、鈴）去掉，其餘照留：{t:?}");
        assert_eq!(t[19].chars().count(), 300, "每行限長");
        assert!(t.iter().all(|l| !l.contains("asn-exit")), "標記那行不進來");
        assert!(screen_tail("只有一行 n0nce\n\n", "n0nce") == vec!["只有一行 …".to_string()], "暗號換掉、尾端空行去掉");
        assert!(screen_tail("", "n0nce").is_empty());
    }

    #[test]
    fn 夥伴自己結束_監看時收掉窗格_拿掉對照表_不再算成夥伴() {
        fix_nonce();
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        assert_eq!(snap(&rig.svc).unwrap().partners, ["小乙"], "還活著時照常算");
        assert_eq!(kill_panes(&rig.runner), 0);
        *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
        let o = snap(&rig.svc).unwrap();
        assert!(o.partners.is_empty(), "已結束的不算夥伴：中斷時不會被接回");
        assert_eq!(kill_panes(&rig.runner), 1, "收掉 Hold 留著的窗格");
        assert!(!has_row(&rig.svc, &id), "收掉的列不在現行的表裡");
        let stored = std::fs::read_to_string(&rig.store).unwrap();
        assert!(!stored.contains(NONCE), "對照表存檔也拿掉了（編號 {id}）：{stored}");
        assert!(snap(&rig.svc).unwrap().partners.is_empty());
        assert_eq!(kill_panes(&rig.runner), 1, "收過的不再收");
    }

    #[test]
    fn 夥伴自己結束_監看和重開認領都會記下名字_拿一次就清空() {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        assert!(rig.svc.take_exited().is_empty());
        *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
        snap(&rig.svc);
        assert_eq!(rig.svc.take_exited(), ["小乙"]);
        assert!(rig.svc.take_exited().is_empty(), "拿一次就清空");
    }

    #[test]
    fn 夥伴在_asn_關著時結束_重開認領時收掉並記下名字() {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true); // 開關開著才認領夥伴視窗的列
        svc2.reclaim().unwrap();
        assert_eq!(svc2.take_exited(), ["小乙"]);
        assert!(svc2.inner.lock().unwrap().sessions.is_empty(), "沒有認領");
    }

    #[test]
    fn 重開認領_窗格還活著或只是找不到_不算自己結束() {
        fix_nonce();
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        // 實際的分頁標題會帶夥伴名字
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1 小乙", 9, 0);
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        svc2.reclaim().unwrap();
        assert!(svc2.take_exited().is_empty(), "還活著");
        assert!(has_row(&svc2, &id), "有認領到，不是被擱著");
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        let mut svc3 = restarted(&rig, true);
        svc3.set_hold_config(true);
        svc3.reclaim().unwrap();
        assert!(svc3.take_exited().is_empty(), "窗格不見了不等於自己結束（可能是服務中斷）");
    }

    #[test]
    fn 重開認領剛讀過的窗格_監看第一輪不重讀_過期後照讀() {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1 小乙", 9, 0);
        let mut svc2 = restarted(&rig, true);
        svc2.set_hold_config(true);
        let before = count_sub(&rig.runner, "get-text");
        svc2.reclaim().unwrap();
        let after_reclaim = count_sub(&rig.runner, "get-text");
        assert!(after_reclaim > before, "認領時讀過畫面");
        assert_eq!(snap(&svc2).unwrap().partners, ["小乙"]);
        assert_eq!(count_sub(&rig.runner, "get-text"), after_reclaim, "監看第一輪不重讀剛認領的窗格（#897）");
        // 記錄過期：監看照常讀畫面，已結束的照 #886 收掉、記名字
        let old = std::time::Instant::now().checked_sub(RECENT_PROBE + Duration::from_secs(1)).unwrap();
        svc2.inner.lock().unwrap().probed.values_mut().for_each(|at| *at = old);
        *rig.runner.inner.screen.borrow_mut() = DEAD_SCREEN.into();
        assert!(snap(&svc2).unwrap().partners.is_empty(), "過期後照讀，看到結束標記");
        assert!(count_sub(&rig.runner, "get-text") > after_reclaim);
        assert_eq!(svc2.take_exited(), ["小乙"]);
        assert!(svc2.inner.lock().unwrap().probed.is_empty(), "過期的記錄丟掉了");
    }

    #[test]
    fn 夥伴自己結束_監看只看暗號_畫面讀不到或暗號不對都不收() {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.screen.borrow_mut() = "[asn-exit guess 0]\n".into();
        assert_eq!(snap(&rig.svc).unwrap().partners.len(), 1);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("get-text".into());
        assert_eq!(snap(&rig.svc).unwrap().partners.len(), 1, "讀不到畫面當作還活著");
        assert_eq!(kill_panes(&rig.runner), 0);
    }

    /// 測試用的監看一輪：每次呼叫就當作又過了一個清單間隔，讓每一輪都真的核對窗格清單
    fn snap(svc: &TermService<FakeRunner, FakeFs>) -> Option<crate::launch::mux_watch::Observed> {
        thread_local!(static N: std::cell::Cell<u32> = const { std::cell::Cell::new(0) });
        thread_local!(static BASE: Instant = Instant::now());
        let n = N.with(|c| { c.set(c.get() + 1); c.get() });
        svc.mux_snapshot_at(BASE.with(|b| *b) + SWEEP_MISSING_EVERY * n)
    }

    fn stored_terms(rig: &Rig) -> usize {
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        v["terms"].as_array().map_or(0, |a| a.len())
    }

    #[test]
    fn 窗格被服務以外收掉_連續兩輪清單都沒有才拿掉列_不關窗格_不算自己結束() {
        let (rig, _) = mux_rig();
        open_partner(&rig);
        assert_eq!(stored_terms(&rig), 1);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        snap(&rig.svc);
        assert_eq!(stored_terms(&rig), 1, "只缺一輪不收（剛開的窗格可能還沒出現、清單可能讀到一半）");
        snap(&rig.svc);
        assert_eq!(stored_terms(&rig), 0, "連續兩輪都沒有：拿掉列");
        assert_eq!(kill_panes(&rig.runner), 0, "不關任何窗格");
        assert!(rig.svc.take_exited().is_empty(), "不算自己結束");
    }

    #[test]
    fn 窗格只缺一輪_下一輪又出現_重新算() {
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        snap(&rig.svc);
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1", 9, 0);
        snap(&rig.svc);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        snap(&rig.svc);
        assert_eq!(stored_terms(&rig), 1, "中間有出現過：重新算一輪");
    }

    #[test]
    fn 核對窗格清單_每_150_秒才讀一次_中間幾輪不下_list() {
        let (rig, _) = mux_rig();
        open_partner(&rig);
        let t0 = Instant::now();
        let base = count_sub(&rig.runner, "list");
        // 每 30 秒一輪，共 11 輪（0～300 秒）：0、150、300 秒各讀一次
        for i in 0..=10u32 {
            assert!(rig.svc.mux_snapshot_at(t0 + Duration::from_secs(30 * i as u64)).is_some());
        }
        assert_eq!(count_sub(&rig.runner, "list") - base, 3, "0／150／300 秒三次");
        assert_eq!(SWEEP_MISSING_EVERY, Duration::from_secs(150));
    }

    #[test]
    fn 核對窗格清單_兩次真的讀到都沒有才拿掉列_中間不讀的輪不算() {
        let (rig, _) = mux_rig();
        open_partner(&rig);
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        rig.svc.mux_snapshot_at(at(0));
        assert_eq!(stored_terms(&rig), 1, "第一次讀到沒有：只記一筆");
        for s in [30, 60, 90, 120] {
            rig.svc.mux_snapshot_at(at(s));
            assert_eq!(stored_terms(&rig), 1, "沒到間隔不讀，不能把『缺一輪』算成兩輪");
        }
        rig.svc.mux_snapshot_at(at(150));
        assert_eq!(stored_terms(&rig), 0, "第二次真的讀到還是沒有：拿掉");
        assert_eq!(kill_panes(&rig.runner), 0);
    }

    #[test]
    fn 核對窗格清單_不到間隔的輪_夥伴名單與舊_mux_的列照常處理() {
        let (rig, paths) = mux_rig();
        open_partner(&rig);
        let t0 = Instant::now();
        let o = rig.svc.mux_snapshot_at(t0).unwrap();
        assert_eq!(o.partners, ["小乙"]);
        // 30 秒後服務換成新的 mux：不讀清單，舊 mux 的列照樣收（不需要 cli）、live 照常回報
        std::fs::write(&paths.pid, "4001 1000").unwrap();
        let before = count_sub(&rig.runner, "list");
        let o = rig.svc.mux_snapshot_at(t0 + Duration::from_secs(30)).unwrap();
        assert_eq!(count_sub(&rig.runner, "list"), before, "這輪沒讀清單");
        assert_eq!(stored_terms(&rig), 0, "舊 mux 的列仍然當輪收掉");
        assert!(o.live.is_some());
    }

    #[test]
    fn 讀不到窗格清單_不收() {
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
        for _ in 0..3 {
            snap(&rig.svc);
        }
        assert_eq!(stored_terms(&rig), 1);
    }

    #[test]
    fn 服務換成新的_mux_舊_mux_的列收掉_服務還沒起來時不收() {
        let (rig, paths) = mux_rig();
        open_partner(&rig);
        // 服務當掉、還沒有新的 mux：不收（等自動接回）
        std::fs::remove_file(&paths.pid).unwrap();
        snap(&rig.svc);
        assert_eq!(stored_terms(&rig), 1, "服務沒在跑時不動");
        // 新的 mux 起來了：舊 mux 的列收掉
        std::fs::write(&paths.pid, "4001 1000").unwrap();
        snap(&rig.svc);
        assert_eq!(stored_terms(&rig), 0, "窗格已經跟著舊的服務沒了");
        assert_eq!(kill_panes(&rig.runner), 0, "不對新的 mux 下 kill-pane");
    }

    #[test]
    fn 同名夥伴_只算服務裡還找得到窗格的那筆_用上一輪的結果_不另外下指令() {
        let (rig, _) = mux_rig();
        let old = open_partner(&rig);
        *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
        let (new, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
        // 同一位重開之後，舊列和新列都記著同一個代號
        rig.svc.test_tag_rows();
        assert_ne!(old, new);
        // 還沒經過一輪：兩筆都算（剛開的窗格不能因為還沒看過就不算）
        assert_eq!(rig.svc.current_partner_rows(&code_of("小乙")).len(), 2);
        // 跑一輪：服務裡只剩新的那個窗格（舊的被外面收掉）→ 同名只算新的
        snap(&rig.svc);
        let before = cli_calls(&rig.runner).len();
        assert_eq!(rig.svc.current_partner_rows(&code_of("小乙")), vec![new.clone()]);
        assert_eq!(cli_calls(&rig.runner).len(), before, "找夥伴時不另外下 wezterm cli");
    }

    #[test]
    fn 同名夥伴_上一輪讀不到清單就不濾() {
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
        rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
        rig.svc.test_tag_rows();
        *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
        snap(&rig.svc);
        assert_eq!(rig.svc.current_partner_rows(&code_of("小乙")).len(), 2, "照舊交給後面的核對");
    }

    /// 兩位同名的夥伴各開一扇視窗（標題上同一個名字、列上記的代號不同）：照代號找，只找得到各自那一扇
    #[test]
    fn 同名兩位夥伴_照代號找視窗_互不混進對方() {
        let (rig, _) = mux_rig();
        let first = open_partner(&rig);
        *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
        *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
        let (second, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
        let (a, b) = (code_of("小乙"), code_of("同名的另一位"));
        {
            // 第二扇視窗是另一位夥伴：列上記的是另一個代號（標題上的名字一樣）
            let mut g = rig.svc.inner.lock().unwrap();
            g.sessions.iter_mut().find(|s| s.id == second).unwrap().partner_id = Some(b.clone());
        }
        assert_eq!(rig.svc.current_partner_rows(&a), vec![first.clone()], "這一位只有自己那一扇");
        assert_eq!(rig.svc.current_partner_rows(&b), vec![second.clone()], "同名的另一位只有它自己那一扇");
        let stranger: crate::partner::id::PartnerId = "p_00000000000000000000".parse().unwrap();
        assert!(rig.svc.current_partner_rows(&stranger).is_empty(), "沒有這一位就是沒有視窗，不退回拿名字找");
    }

    #[test]
    fn 服務換成新的_mux_舊列收掉_自動接回的名單照樣有它() {
        // 自動接回（auto_resume::after_mux_crash）用的是監看記下的夥伴和收發室的認得名單，不讀對照表的列：
        // 舊 mux 的列被 sweep_missing 收掉，事故名單照樣有這位夥伴
        let (rig, paths) = mux_rig();
        open_partner(&rig);
        let mut w = crate::launch::mux_watch::Watch::default();
        assert!(w.tick(&snap(&rig.svc).unwrap(), 1_000).is_none());
        std::fs::write(&paths.pid, "4001 1000").unwrap();
        let o = snap(&rig.svc).unwrap();
        assert_eq!(stored_terms(&rig), 0, "舊 mux 的列收掉了");
        let inc = w.tick(&o, 31_000).expect("換了 mux、夥伴不見：算一次事故");
        assert_eq!(inc.partners, ["小乙"], "事故名單照樣有它，會被自動接回");
        let src = include_str!("../auto_resume.rs");
        let f = src.split("pub fn after_mux_crash").nth(1).unwrap().split("pub fn ").next().unwrap();
        assert!(!f.contains("LiveTerms") && !f.contains("term::"), "自動接回不讀終端對照表的列");
    }

    #[test]
    fn 夥伴停在信任框時自己結束_不算卡在信任框() {
        fix_nonce();
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        let rule = "─".repeat(60);
        *rig.runner.inner.screen.borrow_mut() = format!("{rule}\n Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n[asn-exit {NONCE} 0]\n");
        assert_eq!(rig.svc.partner_screen_code(&id).unwrap(), None, "已結束：不是等你回答");
    }

    #[test]
    fn 夥伴畫面自己印出格式對但暗號不對的標記_不算結束() {
        fix_nonce();
        let (rig, _) = mux_rig();
        *rig.runner.inner.screen.borrow_mut() = "[asn-exit guess 1]\n[asn-exit n0nce2 1]\n".into();
        let id = open_partner(&rig);
        assert_eq!(kill_panes(&rig.runner), 0);
        assert!(has_row(&rig.svc, &id), "列還在");
    }

    #[test]
    fn 夥伴開了還活著_照常成功_只等固定時間() {
        fix_nonce();
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        assert_eq!(kill_panes(&rig.runner), 0);
        assert!(has_row(&rig.svc, &id), "列還在");
        assert!(rig.runner.inner.sleeps.borrow().iter().all(|d| d.as_millis() <= 500) && rig.runner.inner.sleeps.borrow().len() <= 10);
    }

    #[test]
    fn 夥伴工作階段記錄已出現_提早結束等待() {
        fix_nonce();
        let sessions = vec![serde_json::json!({ "pid": 11, "name": "小乙", "startedAt": 5_000u64 })];
        assert!(session_ready(&sessions, "小乙", 4_000, &|_| true));
        assert!(!session_ready(&sessions, "小乙", 6_000, &|_| true), "舊的同名工作階段不算");
        assert!(!session_ready(&sessions, "小乙", 4_000, &|_| false), "程序已不在不算");
        assert!(!session_ready(&sessions, "小甲", 4_000, &|_| true));
        assert!(!session_ready(&sessions, "", 4_000, &|_| true));
        let (rig, _) = mux_rig();
        let dir = rig.svc.dir().unwrap();
        let w = rig.svc.wez(&dir);
        assert_eq!(rig.svc.early_exit(&w, Path::new("s"), 9, NONCE, &|| true), None);
        assert_eq!(rig.runner.inner.sleeps.borrow().len(), 1, "起來了就只等一輪");
        rig.runner.inner.sleeps.borrow_mut().clear();
        assert_eq!(rig.svc.early_exit(&w, Path::new("s"), 9, NONCE, &|| false), None);
        assert_eq!(rig.runner.inner.sleeps.borrow().len(), 10, "沒有訊號就等滿");
    }

    /// Linux 正式路徑：包殼種類用正式預設，夥伴窗格的指令外面包 /bin/sh，帶暗號，原指令當位置參數
    #[cfg(unix)]
    #[test]
    fn 夥伴窗格的指令外面包一層_sh_帶暗號_原指令原樣當參數() {
        fix_nonce();
        let (mut rig, _) = mux_rig();
        rig.svc.set_partner_shell(default_partner_shell());
        open_partner(&rig);
        let clean = rig.runner.inner.clean_calls.borrow();
        let args = &clean[0].0;
        let i = args.iter().position(|a| a == "--").unwrap();
        assert_eq!(&args[i + 1..i + 3], ["/bin/sh", "-c"], "{:?}", &args[i + 1..]);
        assert!(args[i + 3].contains("[asn-exit n0nce %s]"), "{}", args[i + 3]);
        assert_eq!(args[i + 4], "asn-wrap");
        assert!(args[i + 5..].iter().any(|a| a.contains("sid-1")), "原指令在後面原樣：{:?}", &args[i + 5..]);
    }

    #[test]
    fn 夥伴窗格的指令外面包一層_powershell_帶暗號_原指令原樣_終端面板的不包() {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        let clean = rig.runner.inner.clean_calls.borrow();
        let args = &clean[0].0;
        let i = args.iter().position(|a| a == "--").unwrap();
        assert!(args[i + 1].to_lowercase().ends_with("powershell.exe"), "{:?}", &args[i + 1..]);
        let enc = &args[args.iter().position(|a| a == "-EncodedCommand").unwrap() + 1];
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
        let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let script = String::from_utf16(&u).unwrap();
        assert!(script.contains("New-Object Diagnostics.ProcessStartInfo 'C:/bin/claude.exe', '-n 小乙 --resume sid-1'"), "原指令用 ProcessStartInfo：{script}");
        assert!(script.contains("[asn-exit n0nce '"), "{script}");
        drop(clean);
        // pi（終端面板，沒有 kind）照舊直接跑，不包
        let env: EnvVars = [("PATH".to_string(), "C:/bin".to_string())].into();
        rig.runner.inner.clean_calls.borrow_mut().clear();
        rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
        let clean = rig.runner.inner.clean_calls.borrow();
        let a = &clean[0].0;
        let i = a.iter().position(|x| x == "--").unwrap();
        assert_eq!(a[i + 1], "pi");
    }

    #[test]
    fn 讀畫面判斷_只回固定代號_終端面板的讀法照舊拒絕夥伴視窗() {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        assert_eq!(rig.svc.watched_partners(), vec![(id.clone(), "小乙".to_string())]);
        *rig.runner.inner.screen.borrow_mut() = include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt").into();
        assert_eq!(rig.svc.partner_screen_code(&id), Ok(Some("permission")));
        assert!(rig.svc.read(&id, 5).is_err(), "面板讀畫面仍然拒絕");
        assert!(rig.svc.status(&id).is_err(), "面板查狀態仍然拒絕");
        assert!(!rig.svc.list().iter().any(|t| t.id == id), "面板清單不列");
    }

    #[test]
    fn 讀畫面判斷_假提示沒有代號_結束標記之後畫面不算_終端面板的視窗不看() {
        fix_nonce();
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        *rig.runner.inner.screen.borrow_mut() = include_str!("../../../tests/fixtures/term-screens/claude-lookalike-model-text.txt").into();
        assert_eq!(rig.svc.partner_screen_code(&id), Ok(None));
        *rig.runner.inner.screen.borrow_mut() = format!("{}{DEAD_SCREEN}", include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt"));
        assert_eq!(rig.svc.partner_screen_code(&id), Ok(None), "已經結束");
        assert!(rig.svc.partner_screen_code("999").is_err());
        let panel = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert!(rig.svc.partner_screen_code(&panel).is_err());
        assert!(!rig.svc.watched_partners().iter().any(|(w, _)| *w == panel));
    }

    const SESSION_PID: u32 = 7777;
    const PERMISSION: &str = include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt");

    /// 開一扇視窗，窗格標題非空、畫面是權限詢問
    fn permission_rig() -> Rig {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        let id = rig.svc.watched_partners()[0].0.clone();
        let pane = rig.svc.snapshot_p(&id, true).unwrap().pane_id;
        *rig.runner.inner.list_json.borrow_mut() = format!(r#"[{{"pane_id":{pane},"tab_id":1,"title":"◐ 工作中","workspace":"asn-{id}"}}]"#);
        *rig.runner.inner.screen.borrow_mut() = PERMISSION.into();
        rig.runner.inner.descendants.borrow_mut().push(SESSION_PID);
        rig
    }

    fn sent(rig: &Rig) -> Vec<String> {
        rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.last().cloned()).collect()
    }

    #[test]
    fn 權限按鈕_允許只送數字_拒絕送最後的_no_都不帶_enter() {
        let rig = permission_rig();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(p.complete && p.text.contains("mkdir c1dir"), "{p:?}");
        rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["1"]);
        rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, false, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["1", "4"]);
        assert!(!sent(&rig).iter().any(|s| s.contains('\r')));
    }

    /// 兩位同名的夥伴各開一扇、畫面都停在權限框：按哪一位的允許，字只送進那一位的窗格；
    /// 沒有代號可用、或代號找不到視窗，都是明確的白話失敗，不退回拿名字猜
    #[test]
    fn 同名兩位夥伴_權限答覆只送給被指定的那一扇_找不到的回白話說明() {
        let rig = permission_rig();
        let first = rig.svc.watched_partners()[0].0.clone();
        let a = code_of("小乙");
        // 第二位：標題上同一個名字、另一個代號、另一個窗格
        *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
        let (second, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
        let b = code_of("同名的另一位");
        rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == second).unwrap().partner_id = Some(b.clone());
        let (pane1, pane2) = (rig.svc.snapshot_p(&first, true).unwrap().pane_id, rig.svc.snapshot_p(&second, true).unwrap().pane_id);
        assert_ne!(pane1, pane2);
        *rig.runner.inner.list_json.borrow_mut() = format!(
            r#"[{{"pane_id":{pane1},"tab_id":1,"title":"◐ 工作中","workspace":"asn-{first}"}},{{"pane_id":{pane2},"tab_id":2,"title":"◐ 工作中","workspace":"asn-{second}"}}]"#
        );
        let panes_sent = |rig: &Rig| -> Vec<String> {
            rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.iter().position(|x| x == "--pane-id").and_then(|i| a.get(i + 1).cloned())).collect()
        };
        // 按第二位的允許：字只進第二位的窗格
        let p = rig.svc.permission_prompt_with(&b, Some(SESSION_PID)).unwrap();
        rig.svc.permission_answer_with(&b, &p.hash, true, Some(SESSION_PID)).unwrap();
        assert_eq!(panes_sent(&rig), vec![pane2.to_string()], "只送給被指定的那一扇");
        // 按第一位的允許：字只進第一位的窗格
        rig.svc.permission_answer_with(&a, &p.hash, true, Some(SESSION_PID)).unwrap();
        assert_eq!(panes_sent(&rig), vec![pane2.to_string(), pane1.to_string()], "同名的另一位不受影響");
        // 沒有這一位的視窗、或確認不了程序：明確失敗，什麼都不送，說明用白話（不出現代號、程序編號等內部用語）
        let stranger: crate::partner::id::PartnerId = "p_00000000000000000000".parse().unwrap();
        let before = panes_sent(&rig).len();
        let no_window = rig.svc.permission_answer_with(&stranger, &p.hash, true, Some(SESSION_PID)).unwrap_err();
        let no_process = rig.svc.permission_answer_with(&a, &p.hash, true, None).unwrap_err();
        let no_prompt = rig.svc.permission_prompt_with(&stranger, Some(SESSION_PID)).unwrap_err();
        assert_eq!(panes_sent(&rig).len(), before, "找不到就不送");
        for why in [&no_window, &no_process, &no_prompt] {
            assert!(!why.is_empty() && !why.contains("p_") && !why.contains("代號") && !why.to_lowercase().contains("pid") && !why.contains("partner"), "要是給人看的白話：{why}");
        }
        assert_eq!(no_window, "找不到這個夥伴視窗");
    }

    #[test]
    fn 權限按鈕_內容變了或不完整或前景確認不了_都不送() {
        let rig = permission_rig();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        // 文字變了
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), "別的雜湊", true, Some(SESSION_PID)).unwrap_err().contains("變了"));
        *rig.runner.inner.screen.borrow_mut() = PERMISSION.replace("mkdir c1dir", "rm -rf ~");
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("變了"));
        // 提示消失、變成假提示
        *rig.runner.inner.screen.borrow_mut() = include_str!("../../../tests/fixtures/term-screens/claude-lookalike-model-text.txt").into();
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        assert!(rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).is_err(), "不是權限詢問就拿不到文字");
        // session 程序確認不了
        *rig.runner.inner.screen.borrow_mut() = PERMISSION.into();
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, None).is_err());
        // 已經結束
        *rig.runner.inner.screen.borrow_mut() = format!("{PERMISSION}{DEAD_SCREEN}");
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        // 標題是空的
        *rig.runner.inner.screen.borrow_mut() = PERMISSION.into();
        let saved = rig.runner.inner.list_json.borrow().clone();
        *rig.runner.inner.list_json.borrow_mut() = saved.replace("◐ 工作中", "");
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        *rig.runner.inner.list_json.borrow_mut() = saved;
        // 沒有暗號
        rig.svc.inner.lock().unwrap().sessions.iter_mut().for_each(|s| s.exit_nonce = None);
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        assert!(sent(&rig).is_empty(), "以上都沒有送任何字：{:?}", sent(&rig));
    }

    #[test]
    fn 權限按鈕_別處開的同名程序或編號被回收_不給也不送() {
        let rig = permission_rig();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        // 不在這扇視窗的程序樹內
        assert!(rig.svc.permission_prompt_with(&code_of("小乙"), Some(9999)).unwrap_err().contains("這扇視窗"));
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(9999)).is_err());
        // 在樹內，但比視窗早啟動（編號被回收）或查不到時間
        rig.runner.inner.pid_started.borrow_mut().insert(SESSION_PID, vec![Some(1), None]);
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        assert!(sent(&rig).is_empty());
    }

    #[test]
    fn 讀畫面的統計行_寫進機器資料夾的_ui_log_不是資料資料夾() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        assert!(lib.contains("start_screen_watch(terms.clone(), &work_dir)"), "接線要傳 work_dir");
        assert!(lib.contains("ui_log::append(&app.work_dir, &lines)"), "前端的紀錄也寫在 work_dir，兩邊要同一份");
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        assert!(src.contains("pub fn start_screen_watch(terms: std::sync::Arc<LiveTerms>, work_dir: &Path)"));
    }

    #[test]
    fn 權限命令_開關關著直接回錯_兩條都有檢查() {
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        for head in ["pub fn partner_permission_prompt(terms", "pub fn partner_permission_answer(terms"] {
            let i = src.find(head).unwrap();
            let body = &src[i..i + src[i..].find("\n}\n").unwrap()];
            let (gate, call) = (body.find("screen_watch_required()?").expect(head), body.find("terms.permission_").unwrap());
            assert!(gate < call, "要先檢查開關：{head}");
        }
    }

    #[test]
    fn 手機_看得到框和選項_按了送那個數字_不帶_enter() {
        let rig = permission_rig();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(o.complete);
        assert!(o.text.contains("Do you want"));
        assert!(o.options.iter().any(|x| Some(x.n) == claude_allow(&rig)));
        let n = claude_allow(&rig).unwrap();
        rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, n, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec![n.to_string()]);
    }

    #[test]
    fn 手機_內容變了_選項不在_都不送() {
        let rig = permission_rig();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        let n = claude_allow(&rig).unwrap();
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &"0".repeat(64), n, Some(SESSION_PID)).unwrap_err().contains("變了"));
        for bad in [0, 8, 9, 10, 49] {
            assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, bad, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"), "{bad}");
        }
        assert!(sent(&rig).is_empty());
    }

    /// 外來訊息確認框的樣本（Windows 取出可能是 CRLF，統一成 LF）
    fn held_screen() -> String {
        include_str!("../../../tests/fixtures/held-message/claude-held-message.txt").replace("\r\n", "\n")
    }

    #[test]
    fn 外來訊息框_本機提示框_不放行送_esc_放行先送向下_文字是摘要() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = held_screen();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert_eq!(p.kind, "held_message");
        assert!(p.complete && p.text.contains("對方自稱：") && !p.text.contains("uds:"), "{p:?}");
        // 這個假畫面不會動：送了 Esc 框還在，回報「還在」（不算成功）
        let e = rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, false, Some(SESSION_PID)).unwrap_err();
        assert!(e.contains("還在畫面上"), "{e}");
        assert_eq!(sent(&rig), vec!["\u{1b}"], "不放行：只送 Esc，不送 Enter");
        // 放行：先送向下；這個假畫面不會動（游標還在「不放行」），所以不按 Enter、回報失敗
        let e = rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).unwrap_err();
        assert!(e.contains("沒有按 Enter"), "{e}");
        assert_eq!(sent(&rig), vec!["\u{1b}", "\u{1b}[B"]);
    }

    #[test]
    fn 外來訊息框_放行兩步_向下後重讀_游標到放行且同一個框才按_enter() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = held_screen();
        let (snap, _) = rig.svc.partner_screen_checked(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        let z = std::time::Duration::ZERO;
        type Re = Box<dyn FnMut() -> Result<(usize, String), String>>;
        fn at(cursor: usize, hash: &str) -> Re {
            let hash = hash.to_string();
            Box::new(move || Ok((cursor, hash.clone())))
        }
        /// 依序回這些結果，用完之後回「框不見了」
        fn seq(v: Vec<Result<(usize, String), String>>) -> Re {
            let mut it = v.into_iter();
            Box::new(move || it.next().unwrap_or_else(|| Err("這個提示已經不在畫面上".to_string())))
        }
        let h = || "h".to_string();
        // 游標到了「放行」、雜湊相同：送 Enter；之後框不見了＝成功
        rig.svc.held_send_with(&snap, 0, "h", 2, &mut *seq(vec![Ok((1, h()))]), z).unwrap();
        assert_eq!(sent(&rig), vec!["\u{1b}[B", "\r"]);
        // 游標晚一點才到「放行」：照樣等到再送
        rig.svc.held_send_with(&snap, 0, "h", 2, &mut *seq(vec![Ok((0, h())), Ok((1, h()))]), z).unwrap();
        assert_eq!(sent(&rig)[2..].to_vec(), vec!["\u{1b}[B".to_string(), "\r".to_string()]);
        // 按了之後同一個框還在：不算成功；換成別則訊息（雜湊不同）算成功
        let before = sent(&rig).len();
        assert!(rig.svc.held_send_with(&snap, 0, "h", 1, &mut *at(0, "h"), z).unwrap_err().contains("還在畫面上"));
        rig.svc.held_send_with(&snap, 0, "h", 1, &mut *at(0, "下一則"), z).unwrap();
        assert_eq!(sent(&rig)[before..].to_vec(), vec!["\u{1b}".to_string(), "\u{1b}".to_string()], "不放行送 Esc");
        // 換成別的框（雜湊不同）、重讀失敗（例如變成權限框）、游標一直沒動、游標跑到別處：都不按 Enter
        let gone: Re = Box::new(|| Err("這個提示已經不在畫面上".to_string()));
        for mut re in [at(1, "別的"), gone, at(0, "h"), at(2, "h")] {
            let before = sent(&rig).len();
            assert!(rig.svc.held_send_with(&snap, 0, "h", 2, &mut *re, z).unwrap_err().contains("沒有按 Enter"));
            assert_eq!(sent(&rig)[before..].to_vec(), vec!["\u{1b}[B".to_string()], "只有向下");
        }
        // 游標一開始就不在「不放行」、或不是這兩個選項：什麼都不送
        let before = sent(&rig).len();
        assert!(rig.svc.held_send_with(&snap, 1, "h", 2, &mut *at(1, "h"), z).is_err());
        assert!(rig.svc.held_send_with(&snap, 0, "h", 3, &mut *at(1, "h"), z).is_err());
        assert_eq!(sent(&rig).len(), before);
    }

    /// 額度選單的真實樣本（#1512，依 11-14 截圖逐字轉錄）
    fn usage_screen() -> String {
        include_str!("../../../tests/fixtures/term-screens/claude-limit-menu.real.txt").replace("\r\n", "\n")
    }

    #[test]
    fn 額度選單_手機只拿到固定文字和兩個不花錢的選項_付費那項按不到() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = usage_screen();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert_eq!(o.text, crate::launch::claude_screen::PHONE_USAGE_TEXT, "只送固定文字");
        for raw in ["Nov 16", "Switch to usage credits", "weekly limit", "What do you want"] {
            assert!(!o.text.contains(raw), "畫面原文不送：{raw}");
        }
        let opts: Vec<(u32, &str)> = o.options.iter().map(|x| (x.n, x.label.as_str())).collect();
        assert_eq!(opts, vec![(1, "停下來，等額度恢復"), (2, "在這裡等，額度恢復後自動繼續")]);
        assert!(o.complete && o.options_full.is_empty());
        // 選項 3（付費）：不在選項裡，什麼都不送
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 3, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"));
        assert!(sent(&rig).is_empty());
        // 重置時間變了（換了一個選單）：雜湊不同，不送
        *rig.runner.inner.screen.borrow_mut() = usage_screen().replace("at Nov 16, 12am", "at Nov 23, 12am");
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).unwrap_err().contains("變了"));
        assert!(sent(&rig).is_empty());
        // 游標在哪不算內容：游標移到第 2 項，雜湊照舊
        *rig.runner.inner.screen.borrow_mut() = usage_screen().replace("❯ 1. Stop", "  1. Stop").replace("    2. Wait", "  ❯ 2. Wait");
        assert_eq!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap().hash, o.hash);
        // 這個假畫面不會動：選 1 → 游標本來就在第 1 項 → 只按 Enter（不送數字）→ 選單還在，回報「還在」（不算成功）
        *rig.runner.inner.screen.borrow_mut() = usage_screen();
        let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).unwrap_err();
        assert!(e.contains("還在畫面上"), "{e}");
        assert_eq!(sent(&rig), vec!["\r"]);
        // 選 2：送向下；假畫面的游標不動 → 不按 Enter
        let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap_err();
        assert!(e.contains("沒有按 Enter"), "{e}");
        assert_eq!(sent(&rig)[1..].to_vec(), vec!["\u{1b}[B".to_string()]);
    }

    #[test]
    fn 額度選單_用方向鍵一格一格走_每格都重讀_游標到位且內容沒變才按_enter() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = usage_screen();
        let (snap, _) = rig.svc.partner_screen_checked(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        let z = std::time::Duration::ZERO;
        type Re = Box<dyn FnMut() -> Result<Option<(usize, String)>, String>>;
        /// 依序回這些結果，用完之後回「選單不見了」
        fn seq(v: Vec<Option<(usize, &'static str)>>) -> Re {
            let mut it = v.into_iter().map(|x| x.map(|(c, h)| (c, h.to_string())));
            Box::new(move || Ok(it.next().unwrap_or(None)))
        }
        let (down, up, enter) = ("\u{1b}[B", "\u{1b}[A", "\r");
        let check = |cursor: usize, target: usize, re: Vec<Option<(usize, &'static str)>>, want_keys: &[&str]| {
            let before = sent(&rig).len();
            let r = rig.svc.usage_send_with(&snap, "h", cursor, target, &mut *seq(re), z);
            assert_eq!(sent(&rig)[before..].to_vec(), want_keys.iter().map(|k| k.to_string()).collect::<Vec<_>>());
            r
        };
        // 游標本來就在要的那一項：只按 Enter，之後選單不見＝成功
        check(0, 0, vec![None], &[enter]).unwrap();
        // 往下一格：游標到了、內容相同才按 Enter
        check(0, 1, vec![Some((1, "h"))], &[down, enter]).unwrap();
        // 游標晚一點才動：等到再按
        check(0, 1, vec![Some((0, "h")), Some((0, "h")), Some((1, "h"))], &[down, enter]).unwrap();
        // 付費排前面時（停下來等是第 3 項）：走兩格，每格都等游標動了才走下一格
        check(0, 2, vec![Some((1, "h")), Some((2, "h"))], &[down, down, enter]).unwrap();
        // 往上
        check(2, 1, vec![Some((1, "h"))], &[up, enter]).unwrap();
        // 游標一直不動：不按 Enter
        assert!(check(0, 1, vec![Some((0, "h")); USAGE_STEP_TRIES], &[down]).unwrap_err().contains("沒有按 Enter"));
        // 內容變了（換了選項、重置時間變了）：不按 Enter
        assert!(check(0, 1, vec![Some((1, "別的"))], &[down]).unwrap_err().contains("沒有按 Enter"));
        // 走到一半選單不見了：不知道選到什麼，不按 Enter
        assert!(check(0, 2, vec![Some((1, "h")), None], &[down, down]).unwrap_err().contains("沒有按 Enter"));
        // 游標跳來跳去一直到不了：走到上限就停，不按 Enter
        let bounce: Vec<_> = (0..USAGE_MAX_MOVES).map(|i| Some((if i % 2 == 0 { 2 } else { 0 }, "h"))).collect();
        let keys: Vec<&str> = (0..USAGE_MAX_MOVES).map(|i| if i % 2 == 0 { down } else { up }).collect();
        assert!(check(0, 1, bounce, &keys).unwrap_err().contains("沒有按 Enter"));
        // 按了 Enter 之後同一個選單還在：不算成功
        assert!(check(0, 0, vec![Some((0, "h"))], &[enter]).unwrap_err().contains("還在畫面上"));
        // 按了 Enter 之後換成別的選單（雜湊不同）：算成功
        check(0, 0, vec![Some((0, "別的"))], &[enter]).unwrap();
        // 重讀失敗（例如視窗不在了）：不按 Enter
        let before = sent(&rig).len();
        let mut err: Re = Box::new(|| Err("這個夥伴已經結束".to_string()));
        assert!(rig.svc.usage_send_with(&snap, "h", 0, 1, &mut *err, z).unwrap_err().contains("沒有按 Enter"));
        assert_eq!(sent(&rig)[before..].to_vec(), vec![down.to_string()]);
        // 按了 Enter 之後讀不到畫面：不算成功（讀不到不等於成功），請本人到電腦上確認
        let before = sent(&rig).len();
        let mut err: Re = Box::new(|| Err("這個夥伴已經結束".to_string()));
        assert_eq!(rig.svc.usage_send_with(&snap, "h", 0, 0, &mut *err, z).unwrap_err(), USAGE_UNSURE);
        assert_eq!(sent(&rig)[before..].to_vec(), vec![enter.to_string()]);
    }

    #[test]
    fn 外來訊息框_游標已經不在不放行_或內容變了_都不送() {
        let rig = permission_rig();
        let held = held_screen();
        *rig.runner.inner.screen.borrow_mut() = held.clone();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2]);
        // 游標移到「放行」：本機與手機都不送
        *rig.runner.inner.screen.borrow_mut() = held.replace(" ❯ Deny", "   Deny").replace("   Deliver this message", " ❯ Deliver this message");
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).is_err());
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).is_err());
        // 換了一則訊息：雜湊不同
        *rig.runner.inner.screen.borrow_mut() = held.replace("trust=member", "trust=other");
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("變了"));
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("變了"));
        // 摘要相同、框裡別處不同（總字數）：也算換了
        let at = held.rfind(" chars total").unwrap();
        *rig.runner.inner.screen.borrow_mut() = format!("{}0{}", &held[..at], &held[at..]);
        assert_eq!(rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap().text, p.text, "摘要一樣");
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("變了"));
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("變了"));
        assert!(sent(&rig).is_empty(), "{:?}", sent(&rig));
        // 手機按「不放行」：只送 Esc；按「放行」：先送向下，假畫面不動就不按 Enter
        *rig.runner.inner.screen.borrow_mut() = held;
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).unwrap_err().contains("還在畫面上"));
        assert_eq!(sent(&rig), vec!["\u{1b}"]);
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("沒有按 Enter"));
        assert_eq!(sent(&rig), vec!["\u{1b}", "\u{1b}[B"]);
    }

    #[test]
    fn 手機_框不見了_程序不對_都不送() {
        let rig = permission_rig();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        let n = claude_allow(&rig).unwrap();
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, n, Some(SESSION_PID + 1)).is_err(), "別的程序");
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, n, None).is_err(), "沒有程序");
        assert!(rig.svc.phone_answer_with(&code_of("別人"), &o.hash, n, Some(SESSION_PID)).is_err(), "別的視窗");
        *rig.runner.inner.screen.borrow_mut() = "一般的畫面\n".into();
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, n, Some(SESSION_PID)).is_err(), "框不見了");
        assert!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).is_err());
        assert!(sent(&rig).is_empty());
    }

    #[test]
    fn 手機_撤回寬限期間框已不在_回答不送() {
        // 手機的請求在寬限期間（約 9 秒）還留著；這時電腦上的框已經沒了，手機按下去要被擋在送字之前（#921）
        let rig = permission_rig();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        let n = claude_allow(&rig).unwrap();
        // 畫面變成一般畫面：讀不到框
        *rig.runner.inner.screen.borrow_mut() = "一般的畫面\n".into();
        let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, n, Some(SESSION_PID)).unwrap_err();
        assert!(e.contains("不在畫面"), "{e}");
        // 畫面變成另一個框：雜湊對不上
        *rig.runner.inner.screen.borrow_mut() = " ls\n Do you want to run ls?\n ❯ 1. Yes\n   2. No\n".into();
        let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, n, Some(SESSION_PID)).unwrap_err();
        assert!(e.contains("變了"), "{e}");
        assert!(sent(&rig).is_empty(), "兩種情況都沒有呼叫送字");
    }

    #[test]
    fn 手機_游標移動不改雜湊_按了照送_內容變了才擋() {
        let rig = permission_rig();
        let rule = "─".repeat(60);
        let foot = "Enter to select · ↑/↓ to navigate · Esc to cancel";
        let page = |a: &str, b: &str, q: &str| format!("{rule}\n ☐ 色\n\n{q}\n\n{a} 1. 紅\n{b} 2. 綠\n  3. Type something.\n{rule}\n  4. Chat about this\n\n{foot}\n");
        *rig.runner.inner.screen.borrow_mut() = page("❯", " ", "哪個？");
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        *rig.runner.inner.screen.borrow_mut() = page(" ", "❯", "哪個？");
        assert_eq!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap().hash, o.hash, "游標移動不改雜湊");
        rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2"], "建立與重查用同一個雜湊，游標在別列照樣送得出去");
        *rig.runner.inner.screen.borrow_mut() = page(" ", "❯", "換了一題？");
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap_err().contains("變了"));
        assert_eq!(sent(&rig), vec!["2"], "題目換了不送");
    }

    #[test]
    fn 手機_內容不完整_舊手機只能拒絕_新手機照原本的選項並標看不出全貌() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = " rm -rf a\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n".into();
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(!o.complete);
        let ns: Vec<u32> = o.options.iter().map(|x| x.n).collect();
        assert_eq!(ns, vec![2], "舊手機看不到警告：只給拒絕");
        // #1445（asn真 拍板）：新手機照原本的選項顯示，放行類要按住；電腦端標看不出全貌與危險代碼
        let full: Vec<(u32, &str)> = o.options_full.iter().map(|x| (x.n, crate::launch::claude_screen::option_kind_code(x.kind))).collect();
        assert_eq!(full, vec![(1, "allow_once"), (2, "deny")]);
        assert!(o.risk.uncertain, "確認框沒畫完整");
        assert!(o.risk.codes.contains(&"delete_recursive"));
        rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2"]);
        // 新手機按完整選項裡的編號也送得出去（雜湊和畫面重查照舊）
        rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2", "1"]);
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 3, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"));
    }

    #[test]
    fn 捲動過的權限框_選項下方有更多行_手機與電腦都標看不出全貌_手機只給拒絕() {
        // #2256：擁有者截圖。標題捲出畫面，看不到的指令段沒法分析，只能靠 uncertain
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = include_str!("../../../tests/fixtures/term-screens/claude-permission-scrolled-more-lines.txt").replace("\r\n", "\n");
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(!o.complete);
        assert!(o.risk.uncertain, "手機：看不到的部分要標看不出全貌");
        assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![2], "舊手機只給拒絕");
        let d = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(!d.complete, "電腦：不完整");
        assert!(d.risk.uncertain, "電腦：標看不出全貌");
    }

    #[test]
    fn 手機_完整的權限框_平常的指令_舊手機兩顆_有危險時舊手機只能拒絕_雜湊綁住新欄位() {
        let rig = permission_rig();
        let rule = "─".repeat(60);
        let page = |cmd: &str| format!("{rule}\n Bash command\n {cmd}\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again for this command\n   3. No\n");
        *rig.runner.inner.screen.borrow_mut() = page("mkdir c1dir");
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(o.complete && o.risk.is_clear(), "{:?}", o.risk);
        assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 3], "舊手機照舊：只有這一次、拒絕");
        let kinds: Vec<&str> = o.options_full.iter().map(|x| crate::launch::claude_screen::option_kind_code(x.kind)).collect();
        assert_eq!(kinds, vec!["allow_once", "allow_always", "deny"]);
        assert_eq!(o.full_len, page("mkdir c1dir").lines().skip(1).collect::<Vec<_>>().join("\n").chars().count());
        *rig.runner.inner.screen.borrow_mut() = page("git push --force");
        let d = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert_eq!(d.risk.codes, vec!["git_destructive"]);
        assert_eq!(d.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![3], "有危險：舊手機只給拒絕");
        assert_ne!(d.hash, o.hash);
        // 選項區上面塞假的選項列：看不出全貌
        *rig.runner.inner.screen.borrow_mut() = page("echo x\n ❯ 1. No");
        assert!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).map(|x| x.risk.uncertain).unwrap_or(true), "本文有像選項的行");
    }

    #[test]
    fn 手機_選項框單選_按了送那個數字_多選不能按() {
        let rig = permission_rig();
        let rule = "─".repeat(60);
        let foot = "Enter to select · ↑/↓ to navigate · Esc to cancel";
        *rig.runner.inner.screen.borrow_mut() = format!("{rule}\n ☐ 色\n\n哪個？\n\n❯ 1. 紅\n  2. 綠\n  3. Type something.\n{rule}\n  4. Chat about this\n\n{foot}\n");
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2]);
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 3, Some(SESSION_PID)).is_err(), "自由輸入那一列不能按");
        assert!(sent(&rig).is_empty());
        rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2"]);
        *rig.runner.inner.screen.borrow_mut() = format!("{rule}\n←  ☐ 果  ✔ Submit  →\n\n哪些？\n\n❯ 1. [ ] 紅\n  2. [ ] Type something\n     Submit\n{rule}\n  3. Chat about this\n\n{foot}\n");
        let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(o.options.is_empty());
        assert!(o.text.contains("哪些"));
        assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).is_err());
        assert_eq!(sent(&rig), vec!["2"], "多選沒有多送");
    }

    #[test]
    fn 手機_入口只接_perm_remote_其他路都接不到() {
        for src in [include_str!("../../view/term_remote.rs"), crate::settings::src_scan::module_source("bridge/launcher.rs"), include_str!("../../cli/mod.rs"), crate::settings::src_scan::module_source("lib.rs"), include_str!("../../android/android.rs")] {
            for name in ["partner_phone_offer", "partner_phone_answer", "phone_offer_with", "phone_answer_with"] {
                assert!(!src.contains(name), "{name}");
            }
        }
        assert!(include_str!("../../view/perm_remote.rs").contains("partner_phone_answer"));
    }

    fn claude_allow(rig: &Rig) -> Option<u32> {
        crate::launch::claude_screen::classify(&rig.runner.inner.screen.borrow()).and_then(|s| s.allow_once)
    }

    #[test]
    fn 權限按鈕_提示太長不能允許_可以拒絕() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = " rm -rf a\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n".into();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(!p.complete);
        assert!(rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, true, Some(SESSION_PID)).unwrap_err().contains("太長"));
        assert!(sent(&rig).is_empty());
        rig.svc.permission_answer_with(&code_of("小乙"), &p.hash, false, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2"]);
    }

    /// 頂端有實線、本文很長（超過 40 行）的權限框
    fn long_permission_screen(body: &str) -> String {
        let rule = "─".repeat(80);
        let lines: Vec<String> = (1..=60).map(|i| format!(" echo line-{i}")).collect();
        format!("{rule}
 Bash command
 {body}
{}
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for this command
   3. No
", lines.join("
"))
    }

    #[test]
    fn 電腦版框_給完整選項和危險判斷_長提示捲動看完也算完整() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = long_permission_screen("rm -rf build");
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(p.complete, "行數多但沒被收起來，框裡可以捲動看完：{p:?}");
        assert_eq!(p.options.iter().map(|o| (o.n, o.kind)).collect::<Vec<_>>(), vec![(1, "allow_once"), (2, "allow_always"), (3, "deny")]);
        assert!(p.risk.codes.contains(&"delete_recursive"), "{:?}", p.risk);
        // 手機那邊的判斷不變：太長仍不算完整
        let phone = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(!phone.complete);
    }

    #[test]
    fn 電腦版框_按選項只送那個數字_不帶_enter() {
        let rig = permission_rig();
        *rig.runner.inner.screen.borrow_mut() = long_permission_screen("echo hi");
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        rig.svc.permission_choose_with(&code_of("小乙"), &p.choice_hash, 2, Some(SESSION_PID)).unwrap();
        rig.svc.permission_choose_with(&code_of("小乙"), &p.choice_hash, 3, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2", "3"]);
        assert!(rig.svc.permission_choose_with(&code_of("小乙"), &p.choice_hash, 7, Some(SESSION_PID)).unwrap_err().contains("沒有這個選項"));
        assert!(rig.svc.permission_choose_with(&code_of("小乙"), "別的雜湊", 1, Some(SESSION_PID)).unwrap_err().contains("變了"));
        *rig.runner.inner.screen.borrow_mut() = long_permission_screen("echo bye");
        assert!(rig.svc.permission_choose_with(&code_of("小乙"), &p.choice_hash, 1, Some(SESSION_PID)).unwrap_err().contains("變了"));
        assert_eq!(sent(&rig), vec!["2", "3"]);
    }

    #[test]
    fn 電腦版框_真的讀不完整時只能拒絕() {
        let rig = permission_rig();
        // 看不到框的開頭
        *rig.runner.inner.screen.borrow_mut() = " rm -rf a
 Do you want to proceed?
 ❯ 1. Yes
   2. No
".into();
        let p = rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
        assert!(!p.complete);
        assert!(rig.svc.permission_choose_with(&code_of("小乙"), &p.choice_hash, 1, Some(SESSION_PID)).unwrap_err().contains("完整"));
        assert!(sent(&rig).is_empty());
        rig.svc.permission_choose_with(&code_of("小乙"), &p.choice_hash, 2, Some(SESSION_PID)).unwrap();
        assert_eq!(sent(&rig), vec!["2"]);
    }

    #[test]
    fn 讀畫面判斷_新開的對話沒有編號也看得到() {
        let (rig, _) = mux_rig();
        let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
        assert_eq!(rig.svc.watched_partners(), vec![(id, "小乙".to_string())]);
    }

    #[test]
    fn 讀畫面判斷_沒有接到前端命令_本機提醒只有視窗名與代號() {
        for name in ["partner_screen_code", "watched_partners"] {
            assert!(!crate::settings::src_scan::module_source("lib.rs").contains(name), "{name}");
            assert!(!include_str!("../../view/term_remote.rs").contains(name), "{name}");
            assert!(!crate::settings::src_scan::module_source("bridge/launcher.rs").contains(name), "{name}");
        }
        // 本機提醒與權限按鈕的命令不接 CLI、遠端、後台
        for src in [include_str!("../../view/term_remote.rs"), crate::settings::src_scan::module_source("bridge/launcher.rs"), include_str!("../../cli/mod.rs")] {
            for name in ["partner_notices", "partner_permission"] {
                assert!(!src.contains(name), "{name}");
            }
        }
        let v = serde_json::to_value(PartnerNotice { name: "甲".into(), code: "login", partner_id: None }).unwrap();
        assert_eq!(v, serde_json::json!({"name": "甲", "code": "login"}), "認不出是哪位夥伴時只有這兩欄");
        let who: crate::partner::id::PartnerId = "p_00000000000000000001".parse().unwrap();
        let v = serde_json::to_value(PartnerNotice { name: "甲".into(), code: "login", partner_id: Some(who) }).unwrap();
        assert_eq!(v, serde_json::json!({"name": "甲", "code": "login", "partner_id": "p_00000000000000000001"}), "認得出的多帶代號，沒有畫面內容");
    }

    #[test]
    fn issue_1799_認不得的選單只寫記錄_不給畫面提醒() {
        // 認不得種類的選單：沒有提醒（電腦的提醒框、終端畫面的提示都從這份清單來）；其他代號照舊
        let shown = DisplayName::new("甲");
        assert_eq!(notice_for(&shown, "attention"), None);
        for code in ["permission", "trust", "bypass_warning", "login", "usage_limit", "usage_menu", "question", "question_view", "held_message"] {
            assert_eq!(notice_for(&shown, code), Some(PartnerNotice { name: "甲".into(), code, partner_id: None }), "{code} 的提醒不受影響");
        }
        assert!(attention_log_line(&shown).contains("甲") && attention_log_line(&shown).contains("只記錄、不提醒"));
        // 背景工作一定經過 notice_for，不能直接把判斷結果塞進提醒清單；而且要寫 ui.log
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        let body = src.split("pub fn start_screen_watch(").nth(1).unwrap().split("pub fn live(").next().unwrap();
        assert!(body.contains("notice_for(&DisplayName::new(name), code)"), "提醒清單要經過 notice_for");
        assert!(!body.contains("PartnerNotice { name: name.clone(), code }"), "不能繞過 notice_for 直接放進提醒清單");
        assert!(body.contains("attention_log_line(&DisplayName::new(name))"), "認不得的選單要寫進 ui.log");
    }

    #[test]
    fn issue_1799_這張不影響權限確認轉手機與本機確認畫面() {
        // 手機的權限框走 partner_phone_offer／phone_offer_with，本機的確認框走 partner_permission_*；
        // 兩條路都不讀 PARTNER_NOTICES 提醒清單，也不碰 notice_for
        let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
        for f in ["pub fn partner_phone_offer(", "pub fn partner_phone_answer(", "pub fn partner_permission_prompt(", "pub fn partner_permission_answer(", "pub fn partner_permission_choose("] {
            let body = src.split(f).nth(1).unwrap().split("
}
").next().unwrap();
            assert!(!body.contains("PARTNER_NOTICES") && !body.contains("notice_for"), "{f}");
        }
        // 權限詢問與提問的代號沒有被擋
        assert!(notice_for(&DisplayName::new("甲"), "permission").is_some() && notice_for(&DisplayName::new("甲"), "question").is_some());
    }

    #[test]
    fn 在不在共用終端服務裡_只認服務裡開的夥伴視窗() {
        let (rig, _) = mux_rig();
        assert!(!rig.svc.partner_in_service("小乙"), "還沒開");
        open_partner(&rig);
        assert!(rig.svc.partner_in_service("小乙"));
        assert!(!rig.svc.partner_in_service("小甲"), "別的名字");
        assert!(!rig.svc.partner_in_service(""), "沒給名字");
        let long = "乙".repeat(61);
        for bad in ["小 乙", "-小乙", "小乙\n", "../小乙", long.as_str()] {
            assert!(!rig.svc.partner_in_service(bad), "不合夥伴名規則：{bad:?}");
        }
        // 終端面板開的（沒有名字、沒有 kind）不算
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert!(!rig.svc.partner_in_service("agy"));
    }

    #[test]
    fn 在不在共用終端服務裡_更新前開的視窗不算() {
        let rig = make(default_profiles(), vec![]);
        rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(None)).unwrap();
        assert!(!rig.svc.partner_in_service("小乙"), "第 1 階段自己的視窗不在共用終端服務裡");
    }

    #[test]
    fn 登錄檔撞名_拒絕在_mux_開_沒啟動_指名變數() {
        let (rig, _) = mux_rig();
        let env: EnvVars = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
        TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["asn_pi_name".into()]);
        let e = rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &env).unwrap_err();
        let crate::launch::win_term::WinOpenError::NotStarted(m) = e else { panic!("窗格還沒開，應該是沒啟動的失敗（呼叫端可退到原生主控台）") };
        assert!(m.contains("asn_pi_name"), "{m}");
        assert_eq!(count_sub(&rig.runner, "spawn"), 0, "沒有開窗格");
        assert!(rig.svc.list().is_empty());
        // 對照：登錄檔沒有這個名字就開得起來（證明拒絕來自撞名）
        TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["OTHER_VAR".into()]);
        rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
        assert_eq!(count_sub(&rig.runner, "spawn"), 1);
    }

    #[test]
    fn 夥伴窗格的包裝殼移除使用者環境變數裡濾掉的名字_原生也會傳的留著() {
        use base64::Engine;
        TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["CLAUDE_X".into(), "ANTHROPIC_API_KEY".into(), "Path".into()]);
        let w = wrap_partner(&["claude.exe".to_string()], "abc", &BTreeMap::new(), PartnerShell::PowerShell);
        TEST_REGISTRY_NAMES.with(|n| n.borrow_mut().clear());
        let enc = &w[w.iter().position(|a| a == "-EncodedCommand").unwrap() + 1];
        let bytes = base64::engine::general_purpose::STANDARD.decode(enc).unwrap();
        let u: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let s = String::from_utf16(&u).unwrap();
        assert!(s.contains("Remove('CLAUDE_X')"), "{s}");
        assert!(!s.contains("ANTHROPIC_API_KEY") && !s.contains("Remove('Path')"), "{s}");
    }

    #[test]
    fn 登錄檔有_path_或金鑰類變數_照常開_只記_log() {
        let (rig, _) = mux_rig();
        let env: EnvVars = [("ASN_PI_NAME".to_string(), "小皮".to_string()), ("PATH".to_string(), "C:/bin".to_string())].into();
        TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = vec!["Path".into(), "ASN_RELAY_KEY".into()]);
        rig.svc.start_pi_staged(Path::new(&rig.cwd), &pi_argv(), &env).unwrap();
        assert_eq!(count_sub(&rig.runner, "spawn"), 1);
        // 終端面板的 agy（環境＝共用白名單）：沒有逐窗格的變數，登錄檔再怎麼同名也不算撞名
        TEST_REGISTRY_NAMES.with(|n| *n.borrow_mut() = crate::launch::config::child_env().keys().cloned().collect());
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert_eq!(count_sub(&rig.runner, "spawn"), 2);
    }

    #[test]
    fn 開關預設關_行為跟以前一樣_但每條_cli_都帶_no_auto_start() {
        let rig = make(default_profiles(), vec![]);
        assert!(!rig.svc.use_mux);
        rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
        assert_eq!(started_args(&rig.runner).len(), 1);
        assert!(rig.runner.inner.clean_calls.borrow().is_empty());
        // 開關關著也一樣：cli 連不上時不能自己拉起 mux-server（通訊檔留著但視窗已死的洩漏）
        let cli: Vec<_> = rig.runner.args().into_iter().filter(|a| a.first().map(String::as_str) == Some("cli")).collect();
        assert!(!cli.is_empty());
        assert!(cli.iter().all(|a| a.get(1).map(String::as_str) == Some("--no-auto-start")), "{cli:?}");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
        assert!(v["terms"][0].get("mux").is_none(), "第 1 階段的列不多寫新欄位");
    }
}

#[test]
fn 對照表寫入_目標存在時舊檔被取代且不留tmp() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("terms.json");
    std::fs::write(&p, "舊").unwrap();
    crate::settings::atomic::write(&p, "新".as_bytes(), crate::settings::atomic::STATE).unwrap();
    assert_eq!(std::fs::read_to_string(&p).unwrap(), "新");
    let left = std::fs::read_dir(d.path()).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
    assert_eq!(left, 0);
}

#[test]
fn 環境變數提醒_沒開終端服務的原因有值時不回那句原因_只講環境變數() {
    // #2425 PR-4：mux_env_notice 曾在 MUX_OFF_REASON 有值時直接回那句原因，設定頁同一個開關底下就講兩遍
    let why = "這次的啟動方式會讓夥伴跟著 ASN 一起關閉，所以夥伴開在一般視窗";
    let names = vec!["CLAUDE_X".to_string()];
    assert_eq!(env_notice_for(why, false, &names), None, "有原因時，這句不回原因，也不回環境變數提醒");
    assert_eq!(env_notice_for(why, false, &[]), None);
    assert_eq!(env_notice_for("", false, &names), None, "沒在用終端服務就沒有");
    let t = env_notice_for("", true, &names).expect("在用終端服務又有被擋的變數：要回環境變數那句");
    assert!(t.contains("CLAUDE_X") && t.contains("Claude 夥伴不會收到"), "{t}");
    assert!(!t.contains("一般視窗"), "不能混進沒開的原因：{t}");
    assert_eq!(env_notice_for("", true, &["ANTHROPIC_API_KEY".to_string()]), None, "沒有被擋的變數就沒有");
}

/// 守門（#2454 二審）：mux_env_notice 的本體在 cfg(not(test)) 裡，上面那支單元測試跑不到它；
/// 曾經出事的「MUX_OFF_REASON 有值就提早回那句」就寫在這裡。讀正式碼確認本體只是把值交給 env_notice_for，
/// 沒有自己讀 MUX_OFF_REASON、也沒有提早 return。
#[test]
fn 守門_mux_env_notice_本體只交給_env_notice_for_不自己讀沒開的原因() {
    // Windows 的工作樹是 CRLF，先統一換行，下面找函式結尾才找得到
    let src = crate::settings::src_scan::prod_source_of("launch/term.rs", crate::settings::src_scan::module_source("launch/term.rs")).replace("\r\n", "\n");
    let head = "pub(crate) fn mux_env_notice() -> Option<String> {";
    let start = src.find(head).expect("前提：找得到 mux_env_notice 的宣告（改名了就更新這支）");
    let end = start + src[start..].find("\n}\n").expect("前提：找得到 mux_env_notice 的結尾");
    let body = &src[start + head.len()..end];
    assert!(body.contains("env_notice_for("), "mux_env_notice 要把判斷交給 env_notice_for（有單元測試守著）：{body}");
    assert!(!body.contains("MUX_OFF_REASON"), "mux_env_notice 不准自己讀 MUX_OFF_REASON（沒開的原因由 term-server-why 講一次）：{body}");
    assert!(!body.contains("return"), "mux_env_notice 不准提早 return（判斷只能在 env_notice_for 裡）：{body}");
}

#[test]
fn 對照表寫入_rename失敗時不會先刪掉目標() {
    // 目標是資料夾：rename 一定失敗。舊寫法會走「目標存在就先刪」，這裡要保證原內容還在、tmp 清掉。
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("terms.json");
    std::fs::create_dir(&p).unwrap();
    std::fs::write(p.join("keep.txt"), "舊").unwrap();
    assert!(crate::settings::atomic::write(&p, "新".as_bytes(), crate::settings::atomic::STATE).is_err());
    assert!(p.join("keep.txt").exists(), "目標不能被刪");
    let left = std::fs::read_dir(d.path()).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
    assert_eq!(left, 0);
}
