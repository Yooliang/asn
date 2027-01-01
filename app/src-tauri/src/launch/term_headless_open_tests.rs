use super::*;

#[test]
fn _2863_無視窗版下載只看遠端總開關() {
    let run = |headless: bool, remote: bool, env: Option<&str>, found: bool| {
        let n = std::cell::Cell::new(0);
        let s = crate::bridge::BridgeSettings { allow_remote_launch: remote, ..Default::default() };
        super::super::super::watch::fetch_if_wanted(headless, headless, &s, env, env, found, &|force| {
            assert!(!force, "自動取得照退避，不強制");
            n.set(n.get() + 1);
        });
        n.get()
    };
    assert_eq!(run(true, false, None, false), 0, "總開關關著＝0 次網路");
    assert_eq!(run(true, false, Some("1"), false), 0, "環境變數 =1 也不能繞過總開關");
    assert_eq!(run(true, true, None, false), 1, "開著而且缺：觸發一次");
    assert_eq!(run(true, true, None, true), 0, "找得到就不下載");
    assert_eq!(run(true, true, Some("0"), false), 0, "環境變數關掉就不下載");
    assert_eq!(run(false, true, None, false), 0, "視窗版照舊看自己的開關，不看遠端總開關");
}

#[test]
fn _4972_linux_一律開共用終端服務() {
    use super::super::super::watch::unix_inputs;
    use crate::launch::win_term::{term_server_wanted, unix_switches};
    let go = |forced, env: Option<&str>| {
        let (on, found) = unix_inputs(forced, false, false);
        unix_switches(None, env, on, found)
    };
    assert_eq!(go(true, None), (true, true));
    assert_eq!(go(true, Some("0")), (false, false));
    assert_eq!(go(false, None), (false, false), "其他平台照舊預設關");
    assert_eq!(term_server_wanted(Some("0"), false), (false, true));
    let term = crate::settings::src_scan::module_source("launch/term.rs");
    let live = term.split("fn live_with(").nth(1).unwrap();
    assert!(live.contains("unix_inputs(cfg!(linux_term)") && live.contains("fetch_if_wanted(cfg!(headless_term), cfg!(linux_term),"));
    assert!(live.contains("!cfg!(linux_term) && crate::bridge::read_settings(data_dir).term_server_off"));
}

#[test]
fn _4972_linux_電腦版缺程式就下載_舊開關與遠端總開關都不擋() {
    let n = std::cell::Cell::new(0);
    let s = crate::bridge::BridgeSettings { allow_remote_launch: false, term_server_on: false, ..Default::default() };
    super::super::super::watch::fetch_if_wanted(false, true, &s, None, None, false, &|_| n.set(n.get() + 1));
    assert_eq!(n.get(), 1);
}

#[test]
fn _2863_run_在啟動橋之前接內建終端服務() {
    let src = crate::settings::src_scan::prod_source(include_str!("../headless.rs"));
    let at = src.find("connect_terminal(&work_dir);").expect("run 要接內建終端服務");
    assert!(src.contains("if wants_terminal(&o) {\n        connect_terminal(&work_dir);"), "接不接要看模式");
    assert!(at < src.find("crate::bridge::start_with(cfg").unwrap(), "橋啟動時才有服務可以收夥伴目錄");
}

#[test]
fn _2863_自動回信模式不接終端服務() {
    use crate::headless::{wants_terminal, RunOpts};
    assert!(wants_terminal(&RunOpts::default()));
    assert!(wants_terminal(&RunOpts { engine_only: true, ..Default::default() }));
    assert!(!wants_terminal(&RunOpts { respond: true, ..Default::default() }));
}

#[cfg(target_os = "linux")]
mod headless {
    use super::*;
    use crate::launch::local::headless_open::TEST_HOST;
    use crate::launch::win_term::{self, WinOpenError, WinSpec, WinTermHost};

    struct Host(std::rc::Rc<Rig>);
    thread_local! {
        static HIDDEN: RefCell<Vec<bool>> = const { RefCell::new(Vec::new()) };
    }
    unsafe impl Send for Host {}
    unsafe impl Sync for Host {}
    impl WinTermHost for Host {
        fn available(&self) -> bool {
            self.0.svc.dir().is_ok()
        }
        fn ensure_ready(&self) -> Result<(), String> {
            self.0.svc.ensure_ready()
        }
        fn open_window(&self, cwd: &Path, spec: &WinSpec) -> Result<u32, WinOpenError> {
            HIDDEN.with(|h| h.borrow_mut().push(spec.hidden));
            self.0.svc.start_window(cwd, spec).map(|(_, pid)| pid)
        }
    }

    struct Installed;
    impl Drop for Installed {
        fn drop(&mut self) {
            TEST_HOST.with(|h| *h.borrow_mut() = None);
        }
    }
    fn install(rig: &std::rc::Rc<Rig>) -> Installed {
        TEST_HOST.with(|h| *h.borrow_mut() = Some(std::sync::Arc::new(Host(rig.clone()))));
        Installed
    }

    fn rig() -> (std::rc::Rc<Rig>, mux::MuxPaths) {
        let (mut rig, paths) = mux_rig();
        rig.svc.set_partner_shell(PartnerShell::Sh);
        rig.svc.config_file = paths.dir.join("cfg.lua");
        (std::rc::Rc::new(rig), paths)
    }

    fn agent(dir: &Path) -> (String, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let (exe, mark) = (dir.join("agent.sh"), dir.join("direct-spawned"));
        std::fs::write(&exe, format!("#!/bin/sh\n: > '{}'\n", mark.display())).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        (exe.to_string_lossy().into_owned(), mark)
    }

    fn assert_never_spawned(mark: &Path) {
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!mark.exists(), "不能沒有終端地直接啟動程式");
    }

    fn spawns(rig: &Rig) -> Vec<Vec<String>> {
        rig.runner.inner.clean_calls.borrow().iter().map(|(a, _)| a.clone()).filter(|a| a.iter().any(|x| x == "spawn")).collect()
    }

    #[test]
    fn _2863_無視窗版開窗與重開都走內建終端() {
        let (rig, _) = rig();
        let _h = install(&rig);
        let work = tempfile::tempdir().unwrap();
        let (exe, mark) = agent(work.path());
        crate::launch::local::start_window_split("小無頭", &exe, &[], work.path(), false, false).expect("開新夥伴要開得起來");
        crate::launch::local::start_window_relaunch("小重開", &exe, &[], work.path()).expect("喚醒、重開、換班走的路");
        let got = spawns(&rig);
        assert_eq!(got.len(), 2, "兩條路都是 cli spawn：{got:?}");
        assert!(got.iter().all(|a| a.iter().any(|x| x.contains("agent.sh"))), "窗格裡跑的是指定的程式：{got:?}");
        assert_eq!(HIDDEN.with(|h| h.take()), vec![true, true], "無頭機沒有畫面可看，一律當背景開");
        assert_never_spawned(&mark);
    }

    #[test]
    fn _2863_終端服務起不來_回白話錯誤_不直接啟動() {
        let (rig, paths) = rig();
        std::fs::remove_file(&paths.pid).unwrap();
        rig.files.borrow_mut().remove(&paths.sock);
        *rig.runner.inner.spawn_fail.borrow_mut() = true;
        *rig.runner.inner.list_down.borrow_mut() = true;
        let _h = install(&rig);
        let work = tempfile::tempdir().unwrap();
        let (exe, mark) = agent(work.path());
        TEST_LOG.with(|l| l.borrow_mut().clear());
        let e = crate::launch::local::start_window_relaunch("小起不來", &exe, &[], work.path()).unwrap_err();
        assert_eq!(e, win_term::HEADLESS_OPEN_FAILED);
        assert!(spawns(&rig).is_empty());
        assert!(TEST_LOG.with(|l| l.borrow().iter().any(|l| l.contains("小起不來") && l.contains("沒開成"))), "原文要寫紀錄");
        let e = crate::launch::local::start_console_window_env("小皮", &exe, &[], work.path(), false, &[]).unwrap_err();
        assert!(e.contains("沒有開窗") || e.contains("開不起來"), "{e}");
        assert_never_spawned(&mark);
    }

    #[test]
    fn _4972_開在終端服務時回報給畫面() {
        let (rig, _) = rig();
        let _h = install(&rig);
        let work = tempfile::tempdir().unwrap();
        let (exe, mark) = agent(work.path());
        let opened = crate::launch::local::start_window_noted("小回報", &exe, &[], work.path(), false).unwrap();
        assert!(opened.in_term_service);
        assert_never_spawned(&mark);
    }

    #[test]
    fn _4972_電腦版開不了的說明不叫人去打無視窗版指令() {
        let e = crate::launch::local::start_window_split("小沒服務", "x", &[], Path::new("/"), false, false).unwrap_err();
        assert_eq!(e.contains("asn-bridge"), !cfg!(feature = "gui"), "{e}");
    }

    #[test]
    fn _2863_服務沒啟動或缺_wezterm_講缺什麼與怎麼辦() {
        let work = tempfile::tempdir().unwrap();
        let (exe, mark) = agent(work.path());
        let e = crate::launch::local::start_window_split("小沒服務", &exe, &[], work.path(), false, false).unwrap_err();
        assert_eq!(e, win_term::HEADLESS_NOT_READY);
        let d = tempfile::tempdir().unwrap();
        let fs = FakeFs { files: Rc::new(RefCell::new(HashSet::new())) };
        let runner = FakeRunner { inner: Rc::new(fake_inner(vec![], "[]".into(), String::new())) };
        let (mut missing, _) = mux_rig();
        missing.svc = TermService::without_wezterm(d.path().join("wezterm-terms.json"), "H".into(), runner, fs);
        let _h = install(&std::rc::Rc::new(missing));
        let e = crate::launch::local::start_window_split("小缺程式", &exe, &[], work.path(), false, false).unwrap_err();
        assert!(e.contains("WezTerm") && e.contains("沒有開窗"), "{e}");
        assert_never_spawned(&mark);
    }

    #[test]
    fn _4972_同名即時防護在_linux_對真程序有效() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("claude");
        std::fs::copy("/bin/sleep", &exe).unwrap();
        use crate::nowin::NoWindow;
        let writer = std::fs::OpenOptions::new().append(true).open(&exe).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            drop(writer);
        });
        let mut kid = crate::agent_setup::proc::spawn_retrying_busy(|| std::process::Command::new(&exe).no_window().arg("30").spawn()).unwrap();
        release.join().unwrap();
        let pid = kid.id();
        let record = serde_json::json!({ "pid": pid, "name": "小同名", "kind": "interactive", "startedAt": 1 }).to_string();
        crate::settings::atomic::write(&d.path().join(format!("{pid}.json")), record.as_bytes(), crate::settings::atomic::STATE).unwrap();
        let ask = |req: &crate::launch::PartnerConsoleReq| crate::launch::console::live_partner_pid_in(Some(d.path().into()), req);
        let asked = crate::launch::PartnerConsoleReq { engine: "claude".into(), name: "小同名".into(), ..Default::default() };
        let nobody = crate::launch::PartnerConsoleReq { engine: "claude".into(), name: "沒這個人".into(), ..Default::default() };
        std::thread::sleep(std::time::Duration::from_millis(300));
        let alive = ask(&asked);
        let other = ask(&nobody);
        let _ = kid.kill();
        let _ = kid.wait();
        let gone = ask(&asked);
        assert_eq!((alive, other, gone), (Some(pid), None, None));
    }

    #[test]
    fn _2863_3c_關舊視窗前問得到開不開得了() {
        use crate::bridge::partner_ops::{OpsEnv, SystemOpsEnv};
        let relay = std::sync::Arc::new(crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
        let env = SystemOpsEnv { data_dir: std::env::temp_dir(), relay, local_mail: Default::default() };
        assert_eq!(env.relaunch_blocked().as_deref(), Some(win_term::HEADLESS_NOT_READY), "服務沒啟動");
        let (rig, _paths) = rig();
        let _i = install(&rig);
        assert_eq!(env.relaunch_blocked(), None, "開得成");
        #[cfg(headless_term)]
        assert!(env.allow_folder_hint().contains("執行一次 claude"), "{}", env.allow_folder_hint());
    }

    #[test]
    fn _2863_4_關舊視窗前真的把終端服務起一次() {
        use crate::bridge::partner_ops::{OpsEnv, SystemOpsEnv};
        let relay = std::sync::Arc::new(crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()));
        let env = SystemOpsEnv { data_dir: std::env::temp_dir(), relay, local_mail: Default::default() };
        let d = tempfile::tempdir().unwrap();
        let blocker = d.path().join("not-a-dir");
        std::fs::write(&blocker, "x").unwrap();
        let broken_config: fn(&mut Rig, &Path) = |r, p| r.svc.config_file = p.join("wezterm.lua");
        let broken_service: fn(&mut Rig, &Path) = |r, p| r.svc.set_mux_base(p.to_path_buf());
        let dead_server: fn(&mut Rig, &Path) = |r, _| *r.runner.inner.list_down.borrow_mut() = true;
        for (what, damage) in [("終端設定寫不進去", broken_config), ("服務資料夾壞掉", broken_service), ("終端服務連不上也起不來", dead_server)] {
            TEST_LOG.with(|l| l.borrow_mut().clear());
            let (rig, _) = rig();
            let mut rig = std::rc::Rc::into_inner(rig).unwrap();
            damage(&mut rig, &blocker);
            let _i = install(&std::rc::Rc::new(rig));
            assert_eq!(env.relaunch_blocked().as_deref(), Some(win_term::HEADLESS_OPEN_FAILED), "{what}");
            assert!(TEST_LOG.with(|l| l.borrow().iter().any(|l| l.contains("重開前確認終端服務沒成功"))), "{what}：原文要寫紀錄");
        }
    }

    #[test]
    #[cfg(headless_term)]
    fn _2937_拿不到收信鎖就不接終端服務() {
        use crate::bridge::lock::BridgeLock;
        let d = tempfile::tempdir().unwrap();
        use crate::nowin::NoWindow;
        let mut running = std::process::Command::new("sleep").no_window().arg("60").spawn().unwrap();
        let other = running.id();
        let held = BridgeLock::acquire(d.path(), other, |_| true).ok().expect("先讓別人拿著鎖");
        let calls = std::cell::Cell::new(0);
        crate::headless::connect_terminal_with(d.path(), |_| calls.set(calls.get() + 1));
        assert_eq!(calls.get(), 0, "鎖在別人手上");
        held.release();
        crate::headless::connect_terminal_with(d.path(), |_| calls.set(calls.get() + 1));
        assert_eq!(calls.get(), 1, "拿得到鎖就接");
        assert!(BridgeLock::acquire(d.path(), other, |_| true).is_ok(), "接完把鎖還回去，start_with 才拿得到");
        running.kill().unwrap();
        running.wait().unwrap();
    }

    #[test]
    fn _2937_環境變數關掉內建終端_開窗入口直接擋下() {
        use crate::launch::local::headless_open::TEST_ENV;
        let (rig, _paths) = rig();
        let _i = install(&rig);
        let d = tempfile::tempdir().unwrap();
        for name in [win_term::ENV_WEZTERM, win_term::ENV_MUX] {
            TEST_ENV.with(|e| *e.borrow_mut() = vec![(name, "0")]);
            let got = crate::launch::local::start_window("夥伴", "/bin/true", &[], d.path(), true);
            TEST_ENV.with(|e| e.borrow_mut().clear());
            let restart = if cfg!(feature = "gui") { "重開 ASN" } else { "重新啟動 asn-bridge run" };
            assert_eq!(got, Err(format!("內建終端被環境變數 {name}=0 關掉了，這次沒有開窗。請拿掉它再{restart}")), "{name}");
        }
        HIDDEN.with(|h| assert!(h.borrow().is_empty(), "沒有交給終端服務"));
    }
}
