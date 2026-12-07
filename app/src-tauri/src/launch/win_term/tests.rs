use super::*;
use crate::env_table::ChildEnv;
use std::collections::BTreeMap;
use std::sync::Mutex;

struct FakeHost {
    available: bool,
    result: Result<u32, WinOpenError>,
    got: Mutex<Vec<(String, WinSpec)>>,
}
impl WinTermHost for FakeHost {
    fn available(&self) -> bool {
        self.available
    }
    fn open_window(&self, cwd: &Path, spec: &WinSpec) -> Result<u32, WinOpenError> {
        self.got.lock().unwrap().push((cwd.to_string_lossy().into_owned(), spec.clone()));
        self.result.clone()
    }
}
fn host(available: bool, result: Result<u32, WinOpenError>) -> FakeHost {
    FakeHost { available, result, got: Mutex::new(vec![]) }
}
fn sv(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}
/// 照真的路徑：先過 child_env 的過濾
fn base() -> ChildEnv {
    super::super::config::child_env_from(
        [("PATH", "C:\\bin"), ("ASN_RELAY_KEY", "不能外流"), ("IRORI_RELAY_KEY", "舊名也不行"), ("ASN_RELAY_ANON_KEY", "也不行"), ("CLAUDECODE", "1"), ("USERPROFILE", "C:\\Users\\u")].into_iter().map(|(k, v)| (k.to_string(), v.to_string())),
    )
}

#[test]
fn 對話編號從參數取_沒有就是none() {
    assert_eq!(session_id_of(&sv(&["-n", "甲", "--resume", "abc-1"])), Some("abc-1".into()));
    assert_eq!(session_id_of(&sv(&["--resume=abc-2"])), Some("abc-2".into()));
    assert_eq!(session_id_of(&sv(&["--session-id", "abc-3", "-n", "x"])), Some("abc-3".into()));
    assert_eq!(session_id_of(&sv(&["--resume"])), None, "缺值");
    assert_eq!(session_id_of(&sv(&["--resume", "--model", "x"])), None, "下一個是旗標不算");
    assert_eq!(session_id_of(&sv(&["--", "--resume", "x"])), None, "-- 之後是第一句話，不算");
    assert_eq!(session_id_of(&[]), None);
}

#[test]
fn claude_記成_claude_並帶對話編號_其他程式記成_window() {
    let s = spec_for("小乙", r"C:\bin\claude.exe", &sv(&["-n", "小乙", "--resume", "sid-9"]), true, BTreeMap::new());
    assert_eq!((s.kind, s.session_id.as_deref(), s.hidden), (KIND_CLAUDE, Some("sid-9"), true));
    assert_eq!(s.argv, sv(&[r"C:\bin\claude.exe", "-n", "小乙", "--resume", "sid-9"]), "指令與參數原樣，一個字都不改");
    let c = spec_for("小丙", "cmd.exe", &sv(&["/c", "codex", "resume", "t1"]), false, BTreeMap::new());
    assert_eq!((c.kind, c.session_id), (KIND_WINDOW, None));
    // 外殼包著的 claude 也記成 claude（#622）；包著 cd x; claude 的不算
    let p = spec_for("小丁", "powershell", &sv(&["-NoExit", "-Command", "claude -n 小丁"]), false, BTreeMap::new());
    assert_eq!(p.kind, KIND_CLAUDE);
    assert_eq!(p.argv, sv(&["powershell", "-NoExit", "-Command", "claude -n 小丁"]), "指令與參數原樣");
    let q = spec_for("小戊", "powershell", &sv(&["-Command", "cd x; claude"]), false, BTreeMap::new());
    assert_eq!(q.kind, KIND_WINDOW);
}

#[test]
fn 有自帶終端_開在裡面_環境經過_child_env_金鑰類一律不帶() {
    let h = host(true, Ok(4321));
    let noted = AtomicBool::new(false);
    let env = term_env(base(), &[("ASN_X".into(), "1".into()), ("ASN_RELAY_KEY".into(), "硬塞也不收".into())]);
    let spec = spec_for("小乙", "claude.exe", &sv(&["-n", "小乙"]), false, env);
    let fb = std::cell::Cell::new(false);
    let r = open_window(Some(&h), Path::new("D:\\proj"), &spec, &noted, &|| {
        fb.set(true);
        Ok(1)
    })
    .unwrap();
    assert_eq!(r, Opened { pid: 4321, note: None });
    assert!(!fb.get(), "開成功就不開原生主控台");
    let got = h.got.lock().unwrap();
    let (cwd, s) = &got[0];
    assert_eq!(cwd, "D:\\proj");
    assert_eq!(s.env.get("PATH").map(String::as_str), Some("C:\\bin"));
    assert_eq!(s.env.get("ASN_X").map(String::as_str), Some("1"));
    for k in ["ASN_RELAY_KEY", "IRORI_RELAY_KEY", "ASN_RELAY_ANON_KEY", "CLAUDECODE"] {
        assert!(!s.env.contains_key(k), "{k} 不能帶進 claude 視窗：{:?}", s.env);
    }
    assert!(!noted.load(Ordering::SeqCst), "沒改用一般視窗就不算提示過");
}

#[test]
fn 找不到或開不起來_退回原生主控台_只提示一次() {
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    let cases: Vec<Option<FakeHost>> = vec![None, Some(host(false, Ok(1))), Some(host(true, Err(WinOpenError::NotStarted("wezterm-gui.exe 錯誤碼 5".into()))))];
    let mut notes = Vec::new();
    for h in &cases {
        let r = open_window(h.as_ref().map(|x| x as &dyn WinTermHost), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap();
        assert_eq!(r.pid, 77);
        notes.push(r.note);
    }
    assert_eq!(notes, vec![Some(WIN_TERM_FALLBACK), None, None], "只在第一次提示");
    assert!(!WIN_TERM_FALLBACK.contains("wezterm") && !WIN_TERM_FALLBACK.contains("錯誤碼"), "說明不帶技術細節");
    assert!(cases[1].as_ref().unwrap().got.lock().unwrap().is_empty(), "找不到就不去開");
}

#[test]
fn 自帶終端已啟動之後才失敗_不走退路_不開第二份() {
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &sv(&["-n", "小乙", "--resume", "sid-1"]), false, BTreeMap::new());
    let h = host(true, Err(WinOpenError::Started("無法設定終端標題：假的失敗".into())));
    let fb = std::cell::Cell::new(0);
    let e = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| {
        fb.set(fb.get() + 1);
        Ok(77)
    })
    .unwrap_err();
    assert_eq!(fb.get(), 0, "GUI 已經啟動就不能再開原生主控台（同一個 --resume 會有兩份）");
    assert!(e.starts_with(STARTED_BUT_FAILED) && e.contains("無法設定終端標題"), "照實說原因：{e}");
    assert!(!noted.load(Ordering::SeqCst), "沒改用一般視窗");
    assert_eq!(h.got.lock().unwrap().len(), 1, "只開過一次");
}

/// 程式自己一開就結束：不走退路、不開第二份，字串原樣交給使用者，不套「沒能登記這扇視窗」那句（那句講的是另一件事）
#[test]
fn 夥伴一開就結束_不走退路_不套登記失敗那句() {
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "codex.exe", &sv(&["resume", "測試名"]), false, BTreeMap::new());
    let said = "小乙 一開就結束了（結束碼 1），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。";
    let h = host(true, Err(WinOpenError::Exited(said.into())));
    let fb = std::cell::Cell::new(0);
    let e = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| {
        fb.set(fb.get() + 1);
        Ok(77)
    })
    .unwrap_err();
    assert_eq!(fb.get(), 0, "窗格已經開過又收掉：不能再開原生主控台");
    assert_eq!(e, said);
    assert!(!e.contains(STARTED_BUT_FAILED) && !e.contains("沒能登記"), "{e}");
    assert!(!noted.load(Ordering::SeqCst));
    assert_eq!(h.got.lock().unwrap().len(), 1, "只開過一次");
}

/// 開窗格逾時、已記成暫時接不回（背景會接）：不走退路、不開第二份，字串原樣交出（不套「沒能登記這扇視窗」那句），
/// 並立「暫時接不回」旗標讓換班、喚醒照常等新視窗；其他失敗不立旗標；開下一個窗前旗標清掉（#2358）
#[test]
fn _2358_開窗格逾時已記成暫時接不回_不走退路_不套登記失敗那句_立旗標_其他失敗不立() {
    let spec = spec_for("小乙", "claude.exe", &sv(&["-n", "小乙", "--resume", "sid-1"]), false, BTreeMap::new());
    let said = "終端服務回應得比較慢，這位夥伴的終端稍後會自己接回來，不用重開";
    clear_native_why();
    let noted = AtomicBool::new(false);
    let h = host(true, Err(WinOpenError::Parked(said.into())));
    let fb = std::cell::Cell::new(0);
    let e = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| {
        fb.set(fb.get() + 1);
        Ok(77)
    })
    .unwrap_err();
    assert_eq!(fb.get(), 0, "窗格多半已經開好：不能再開原生主控台（同一個 --resume 會有兩份）");
    assert_eq!(e, said);
    assert!(!e.contains(STARTED_BUT_FAILED) && !e.contains("沒能登記"), "{e}");
    assert!(!noted.load(Ordering::SeqCst) && h.got.lock().unwrap().len() == 1, "沒改用一般視窗、只開過一次");
    assert!(take_parked(), "立了「暫時接不回」旗標");
    assert!(!take_parked(), "讀了就清掉");
    // 其他失敗：不立旗標
    for err in [WinOpenError::Started("無法設定終端標題：假的失敗".into()), WinOpenError::Exited("一開就結束".into())] {
        let h = host(true, Err(err));
        let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();
        assert!(!take_parked(), "真的失敗不立旗標");
    }
    // 上一個窗留下的旗標，開下一個窗前由 clear_native_why 清掉
    let h = host(true, Err(WinOpenError::Parked(said.into())));
    let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();
    clear_native_why();
    assert!(!take_parked(), "開下一個窗前清掉");
}

#[test]
fn 退路也開不起來_照實回錯_不算提示過() {
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    let e = open_window(None, Path::new("D:\\p"), &spec, &noted, &|| Err("開不起來：找不到檔案".into())).unwrap_err();
    assert!(e.contains("開不起來"));
    assert!(!noted.load(Ordering::SeqCst));
}

// ---- #1698：喚醒時終端設定還沒載入，要等，不能當成「關掉」直接退回系統終端

/// 第 n 次檢查才載好的假狀態；睡眠只計次數不真的睡
fn fake_wait(loaded_after: Option<usize>, expected: bool, limit: u64) -> (bool, usize, Vec<String>) {
    let checks = std::cell::Cell::new(0usize);
    let sleeps = std::cell::Cell::new(0usize);
    let logs = std::cell::RefCell::new(Vec::new());
    let ok = wait_term_config(
        &|| {
            let n = checks.get();
            checks.set(n + 1);
            loaded_after.is_some_and(|k| sleeps.get() >= k)
        },
        &|_ms| sleeps.set(sleeps.get() + 1),
        expected,
        limit,
        &|s| logs.borrow_mut().push(s.to_string()),
    );
    (ok, sleeps.get(), logs.into_inner())
}

#[test]
fn 設定還沒載入_等到載好就開在自帶終端() {
    let (ok, sleeps, logs) = fake_wait(Some(3), true, RELAUNCH_WAIT_MS);
    assert!(ok);
    assert_eq!(sleeps, 3, "每 100 毫秒看一次，第 3 次睡完就載好了");
    assert!(logs.iter().any(|l| l.contains("還沒載入")) && logs.iter().any(|l| l.contains("載入完成")), "{logs:?}");
    // 載好之後開關是開的：照常開在自帶終端，不退原生主控台
    let h = host(true, Ok(4321));
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    clear_native_why();
    let r = open_window_gated(true, Some(&h), Path::new("D:\\proj"), &spec, &noted, &|| Ok(1)).unwrap();
    assert_eq!(r, Opened { pid: 4321, note: None });
    assert_eq!(take_native_why(), None, "開在自帶終端就沒有退路原因");
}

#[test]
fn 等滿二十秒還沒載入_退回系統終端_留_log_原因是等不到服務() {
    let (ok, sleeps, logs) = fake_wait(None, true, RELAUNCH_WAIT_MS);
    assert!(!ok);
    assert_eq!(sleeps as u64, RELAUNCH_WAIT_MS / 100, "等滿上限才放棄");
    assert!(logs.last().unwrap().contains("20000") && logs.last().unwrap().contains("原生主控台"), "{logs:?}");
    assert_eq!(native_reason_when_off(false, true), NATIVE_NO_SERVICE);
    // 開關還是 false（沒載入）：走原生主控台、有退路原因
    let h = host(true, Ok(4321));
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    let r = open_window_gated(false, Some(&h), Path::new("D:\\proj"), &spec, &noted, &|| Ok(77)).unwrap();
    assert_eq!(r.pid, 77);
}

#[test]
fn 設定已經載入而且關掉_不等_原因是設定關掉() {
    // 已載入：一次都不睡、不留等待的 log
    let (ok, sleeps, logs) = fake_wait(Some(0), true, RELAUNCH_WAIT_MS);
    assert!(ok && sleeps == 0 && logs.is_empty(), "{ok} {sleeps} {logs:?}");
    assert_eq!(native_reason_when_off(true, true), NATIVE_OFF, "載入完了還是關著＝本人或系統關掉的");
}

#[test]
fn 這個建置不會載設定_不等() {
    // 無視窗橋、測試：沒有人會把設定載入，等也是白等
    let (ok, sleeps, logs) = fake_wait(None, false, RELAUNCH_WAIT_MS);
    assert!(!ok && sleeps == 0 && logs.is_empty());
    assert!(!config_expected(), "測試建置不等");
    assert_eq!(native_reason_when_off(false, false), NATIVE_OFF);
}

#[test]
fn 自帶終端找不到或還沒啟動_記下退路原因_開在裡面就沒有() {
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    for h in [None, Some(host(false, Ok(1))), Some(host(true, Err(WinOpenError::NotStarted("x".into()))))] {
        clear_native_why();
        open_window(h.as_ref().map(|x| x as &dyn WinTermHost), Path::new("D:\\p"), &spec, &noted, &|| Ok(9)).unwrap();
        assert_eq!(take_native_why(), Some(NATIVE_NO_SERVICE));
        assert_eq!(take_native_why(), None, "讀過就清掉");
    }
    clear_native_why();
    open_window(Some(&host(true, Ok(5))), Path::new("D:\\p"), &spec, &noted, &|| Ok(9)).unwrap();
    assert_eq!(take_native_why(), None);
}

#[test]
fn 重開先等設定再算背景與前景_原始碼守衛() {
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let relaunch = local.split("pub(super) fn start_window_relaunch").nth(1).unwrap().split("
}
").next().unwrap();
    let wait = relaunch.find("wait_term_config_real()").expect("重開要先等終端設定（#1698）");
    let hidden = relaunch.find("relaunch_hidden(").unwrap();
    assert!(wait < hidden, "relaunch_hidden 讀的服務狀態要等設定載入後才準");
}

// ---- #611：開關（ASN_TERM_WEZTERM，預設關）

#[test]
fn 開關關著_開窗直接走原生主控台_不碰自帶終端_不提示() {
    let h = host(true, Ok(4321));
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &sv(&["-n", "小乙"]), false, BTreeMap::new());
    let r = open_window_gated(false, Some(&h), Path::new("D:\\proj"), &spec, &noted, &|| Ok(77)).unwrap();
    assert_eq!(r, Opened { pid: 77, note: None }, "跟 0.1.113 一樣：回承載殼的 pid、沒有說明");
    assert!(h.got.lock().unwrap().is_empty(), "關著不能去開自帶終端");
    assert!(!noted.load(Ordering::SeqCst));
    // 退路自己失敗就照實回錯
    assert!(open_window_gated(false, Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Err("開不起來：x".into())).is_err());
}

#[test]
fn 開關開著_開窗走自帶終端() {
    let h = host(true, Ok(4321));
    let noted = AtomicBool::new(false);
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    let r = open_window_gated(true, Some(&h), Path::new("D:\\proj"), &spec, &noted, &|| Ok(77)).unwrap();
    assert_eq!(r.pid, 4321);
    assert_eq!(h.got.lock().unwrap().len(), 1);
}

#[test]
fn 兩個開關的關係_mux_要_wezterm_也開才算() {
    let win = |w, m| switches_on(true, w, m);
    assert_eq!(win(None, None), (true, true), "Windows 預設：WezTerm 與 mux 都開");
    assert_eq!(win(None, Some("0")), (true, false), "mux=0 只關 mux，夥伴開在各自的 WezTerm 視窗");
    assert_eq!(win(Some("0"), None), (false, false), "WezTerm=0 退回原生主控台，mux 也跟著關");
    assert_eq!(win(Some("0"), Some("1")), (false, false), "WezTerm 關著時 ASN_TERM_MUX=1 無效");
    assert_eq!(win(Some("1"), None), (true, true));
    assert_eq!(win(Some("1"), Some("1")), (true, true));
    assert_eq!(win(Some("true"), Some("true")), (true, true), "只有 0 算關，打錯字不會悄悄退回舊路");
    let other = |w, m| switches_on(false, w, m);
    assert_eq!(other(None, None), (false, false), "其他平台照舊：預設關");
    assert_eq!(other(None, Some("1")), (false, false));
    assert_eq!(other(Some("1"), None), (true, false));
    assert_eq!(other(Some("1"), Some("1")), (true, true));
}

#[test]
fn 守門_開關預設關_開窗與關閉的分岔點都看同一個開關() {
    assert!(!wezterm_windows(), "沒人設定時預設關");
    let wt = &crate::settings::src_scan::prod_source(include_str!("../win_term.rs"));
    assert!(wt.contains("open_window_gated(wezterm_windows(),"), "open_window_real 用開關決定");
    let term = crate::settings::src_scan::module_source("launch/term.rs");
    let live = term.split("fn live_with(").nth(1).unwrap().split("#[cfg(feature = \"gui\")]").next().unwrap();
    assert!(live.contains("switches_from(") && live.contains("set_wezterm_windows(wez)") && live.contains("set_use_mux(mux)") && live.contains("set_hold_config(wez)"), "live() 讀一次、mux 只吃 switches_from 算出來的值");
    assert!(!live.contains("set_use_mux(std::env"), "mux 不能直接吃環境變數");
    let own = term.split("pub(crate) fn own_gui_windows()").nth(1).unwrap().split("pub(crate) fn stop_own_gui").next().unwrap();
    assert!(own.contains("!super::win_term::wezterm_windows()"), "關著時不認自帶終端裡的夥伴視窗（關閉、opened_by_asn 都靠這個）");
    let stop = term.split("pub(crate) fn stop_own_gui").nth(1).unwrap().split("/// 背景開").next().unwrap();
    assert!(stop.contains("!super::win_term::wezterm_windows()"), "關著時不收 GUI");
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let win = local.split("fn start_window_windows").nth(1).unwrap().split("fn start_console_window_windows").next().unwrap();
    assert!(win.contains("start_console_window_windows(title, command, args, cwd, console_hidden, &[])"), "退路＝0.1.113 的開法，參數原樣（顯示方式由呼叫端指定）");
    let noted = local.split("pub(super) fn start_window_noted").nth(1).unwrap().split("fn start_window_windows").next().unwrap();
    assert!(noted.contains("start_window_windows(title, command, args, cwd, hidden, hidden)"), "一般開新夥伴：自帶終端與退路主控台用同一個顯示方式（和 0.1.113 一樣）");
    let pi = include_str!("../pi_term.rs");
    assert!(pi.contains("open_pi_gated(super::win_term::wezterm_windows(),"), "經 pi 的正式入口用開關");
}

/// 守門（1.1）：各條路都經 local::start_window 這一個開窗點，不各自開 WezTerm 或主控台
#[test]
fn 守門_各條路都走同一個開窗點() {
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let switch = crate::settings::src_scan::module_source("launch/switch.rs");
    let launch_rs = crate::settings::src_scan::module_source("bridge/partner_ops.rs");
    // 開新夥伴（本機、遠端）都進 start_window
    let local_fn = local.split("pub fn partner_launch_local").nth(1).unwrap().split("pub(crate) enum ModelPlan").next().unwrap();
    assert!(local_fn.contains("start_window_noted("), "本機開新夥伴走開窗點");
    let remote_fn = local.split("pub fn start_remote_window").nth(1).unwrap().split("pub fn start_pi_session").next().unwrap();
    assert!(remote_fn.contains("start_window_split(name, &command, &args, &cwd, show.in_term, show.in_console)"), "遠端開新夥伴走開窗點（自帶終端與退路主控台的顯示方式分開給）");
    let split = local.split("pub(super) fn start_window_split").nth(1).unwrap().split("pub(super) fn start_console_window_env").next().unwrap();
    assert!(split.contains("start_window_windows(title, command, args, cwd, in_term, in_console)"), "遠端開也走同一個 Windows 開窗點");
    // 換模型重開、接回對話、改名退路、接班換手都進 switch::real_launch → local::start_window
    let real = switch.split("pub(crate) fn real_launch").nth(1).unwrap().split("pub(crate) struct RealOs").next().unwrap();
    assert!(real.contains("local::start_window_relaunch("), "real_launch 走重開專用的開窗點");
    assert!(launch_rs.contains("switch::real_launch"), "遠端管理夥伴視窗的重開走 real_launch");
    let relaunch = local.split("pub(super) fn start_window_relaunch").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(relaunch.contains("start_window_windows(title, command, args, cwd, in_term, in_console)"), "重開也走同一個 Windows 開窗點，只是顯示方式不同");
    assert!(relaunch.contains("relaunch_hidden(super::win_term::term_server_active())"), "背景與否看這次執行有沒有在用共用終端服務");
    // 開窗點的 Windows 底層：先開自帶終端，退路才是原生主控台
    let win = local.split("fn start_window_windows").nth(1).unwrap().split("fn start_console_window_windows").next().unwrap();
    assert!(win.contains("win_term::open_window_real("), "Windows 開窗走 WezTerm");
    assert!(win.contains("start_console_window_windows("), "退路才用原生主控台");
    // 除了開窗點的退路與 pi 的退路入口，local.rs 沒有別的地方直接開原生主控台（測試不算）
    let body = &crate::settings::src_scan::prod_source(&local);
    assert_eq!(body.matches("start_console_window_windows(").count(), 3, "定義、開窗點的退路、pi 的退路入口；不能有其他人直接開主控台");
}

#[test]
fn 重開的視窗_在服務裡放背景_沒有服務或退回主控台開前台() {
    assert_eq!(relaunch_hidden(true), (true, false), "在用共用終端服務：開在背景；萬一退回原生主控台仍開前台");
    assert_eq!(relaunch_hidden(false), (false, false), "沒有共用終端服務：看不到 ASN 裡的畫面，開前台");
}

/// #931：遠端開新夥伴照這台的設定決定背景與否；終端服務沒在用時不管偏好一律前台
#[test]
fn 遠端開新夥伴_照這台設定_沒有終端服務一律前台() {
    for pref in [None, Some("foreground"), Some("background"), Some("怪值")] {
        assert!(!remote_hidden(pref, false), "沒有共用終端服務：{pref:?} 也開前台");
    }
    assert!(remote_hidden(Some("background"), true), "這台設成背景、服務在用：背景");
    assert!(remote_hidden(Some("foreground"), true), "foreground 分不出是選的還是預設寫入的：不算數，服務在用就背景");
    assert!(remote_hidden(None, true), "沒存過：跟重開一樣，服務在用就背景");
    assert!(remote_hidden(Some("怪值"), true), "看不懂的值：當沒存過");
    for pref in [None, Some("foreground"), Some("怪值")] {
        assert_eq!(remote_hidden(pref, true), relaunch_hidden(true).0, "{pref:?}：照重開的規則");
    }
}

/// #931：正式的遠端開一律走真實的 Codex 出口（背景開也是；開新夥伴一律是新對話，不依名字接舊的）；只有測試用的隱藏視窗不碰真實的 app-server；退回原生主控台一律前台
#[test]
fn 遠端開新夥伴_背景開仍走真實出口() {
    use super::super::local::RemoteShow;
    for bg in [true, false] {
        let s = RemoteShow::real(bg);
        assert!(s.real_resume, "正式路徑（背景={bg}）要走真實出口");
        assert_eq!((s.in_term, s.in_console), (bg, false), "背景只放在自帶終端；退回原生主控台一律前台");
    }
    let t = RemoteShow::test_hidden();
    assert!(!t.real_resume && t.in_term && t.in_console, "測試用：整個藏起來、不碰真實的 app-server");
    // 原始碼守門：接續是看 real_resume，不再跟背景綁在一起；正式呼叫端用 RemoteShow::real 並照這台設定
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let remote_fn = local.split("pub fn start_remote_window").nth(1).unwrap().split("pub fn start_pi_session").next().unwrap();
    let gate = remote_fn.find("if show.real_resume {").expect("接續看 real_resume");
    assert!(remote_fn[gate..].contains("super::codex_open::apply_codex_open_real("), "real_resume 為真時才碰真實的 Codex app-server");
    assert!(!remote_fn.contains("if !hidden") && !remote_fn.contains("if !show.in_term"), "接續不能看背景與否");
    let launcher = crate::settings::src_scan::module_source("bridge/launcher.rs");
    let start = launcher.split("impl LaunchEnv for SystemEnv").nth(1).unwrap().split("fn live_window").next().unwrap();
    assert!(start.contains("RemoteShow::real("), "正式遠端開用 RemoteShow::real（接續對話）");
    assert!(start.contains("remote_hidden(") && start.contains("term_server_active()"), "背景與否照這台設定與終端服務");
    assert!(!start.contains("test_hidden"), "正式路徑不能用測試用的顯示方式");
}

/// #906：喚醒、換模型重開、改名的退路、換班接手四條，都經 switch::real_launch 開窗（所以都套用上面的背景規則）
#[test]
fn 守門_重開的四條路都經_real_launch() {
    let ops = crate::settings::src_scan::module_source("bridge/partner_ops.rs");
    let switch = crate::settings::src_scan::module_source("launch/switch.rs");
    let body = |func: &str| -> String {
        let start = ops.find(&format!("    fn {func}(")).unwrap_or_else(|| panic!("找不到 {func}"));
        let rest = &ops[start..];
        let end = rest[5..].find("\n    fn ").map(|i| i + 5).unwrap_or(rest.len());
        rest[..end].to_string()
    };
    // 正式環境的 launch 就是 real_launch
    // 正式環境的 launch 在 partner_ops.rs 本檔（子模組裡的 compact.rs 有另一個 launch，不是它）
    let main_ops = include_str!("../../bridge/partner_ops.rs");
    let real_env = main_ops.split("    fn launch(&self, plan: &Plan) -> Result<(), String> {").nth(1).expect("正式環境的 launch").split("\n    }").next().unwrap();
    assert!(real_env.contains("switch::real_launch(plan)"), "正式環境的 launch 交給 real_launch");
    assert!(body("resume").contains("self.env.launch(&plan)"), "喚醒");
    assert!(body("model").contains("env.launch(plan)"), "換模型重開（遠端管理）");
    assert!(body("reopen").contains("self.env.launch(&plan)"), "改名的退路與換班接手共用的重開");
    assert!(body("rename").contains("self.reopen("), "改名的退路走 reopen");
    assert!(body("handover").contains("self.reopen("), "換班接手走 reopen");
    assert!(switch.contains("run_with(&RealOs, &dir, &req, &real_launch,"), "本機換模型重開也用 real_launch");
}

// ---- #868：設定頁的「夥伴共用同一個終端服務」開關

#[test]
fn 伺服器終端_設定頁與環境變數的判斷表() {
    // （環境變數, 使用者關掉了）→（要不要用, 被環境變數固定關）
    assert_eq!(term_server_wanted(None, false), (true, false), "預設開");
    // Linux：預設關；本人打開而且找得到 wezterm 才開；環境變數 0／1 優先
    assert_eq!(unix_switches(None, None, false, true), (false, false), "Linux 預設關");
    assert_eq!(unix_switches(None, None, true, false), (false, false), "打開了但沒裝 wezterm：不開");
    assert_eq!(unix_switches(None, None, true, true), (true, true));
    assert_eq!(unix_switches(Some("0"), None, true, true), (false, false));
    assert_eq!(unix_switches(None, Some("0"), true, true), (false, false), "關掉 mux 時 WezTerm 開窗也關：Linux 只支援 mux");
    assert_eq!(unix_switches(Some("1"), Some("1"), false, false), (true, true), "開發用：環境變數 1 照舊");
    assert_eq!(term_server_wanted(None, true), (false, false), "使用者在設定頁關掉");
    assert_eq!(term_server_wanted(Some("0"), false), (false, true), "環境變數 0 優先：設定頁打開也不會開，畫面顯示已固定");
    assert_eq!(term_server_wanted(Some("0"), true), (false, true), "兩者都關：仍是固定");
    // 其他值都算開（打錯字不會悄悄關掉，跟 switches_from 同一套）；設定頁關掉照樣生效
    for v in ["1", "", "off", "false", "00"] {
        assert_eq!(term_server_wanted(Some(v), false), (true, false), "{v:?} 不算關");
        assert_eq!(term_server_wanted(Some(v), true), (false, false), "{v:?}＋設定頁關掉");
    }
}

#[test]
fn 伺服器終端_設定頁只能再關不能強制開_wezterm_關著時一定關() {
    // 設定頁「開」不會把環境變數關著的 WezTerm 開窗打開：mux 只是 WezTerm 窗格的放法（switches_from 的規則不變）
    let (wez, mux) = switches_on(true, Some("0"), None);
    assert_eq!((wez, mux), (false, false));
    let (wanted, _) = term_server_wanted(None, false);
    assert!(!(mux && wanted), "WezTerm 關著：就算設定頁開著，這次也不用伺服器終端");
    // 非 Windows：照舊要明講 =1；設定頁關掉仍可再關
    let (wez, mux) = switches_on(false, Some("1"), Some("1"));
    assert_eq!((wez, mux), (true, true));
    assert!(!(mux && term_server_wanted(Some("1"), true).0));
}

/// 判斷表只證明純函式對；設定頁的開關要真的影響 live()：使用者設定與環境變數的結果要進 mux，這次啟動的結果要記下來給畫面用。
/// 拿掉其中一行，開關就悄悄失效（判斷表測試仍綠），所以直接守原始碼
#[test]
fn 守門_live_真的把設定頁的開關套進去_並記下這次啟動的結果() {
    let term = crate::settings::src_scan::module_source("launch/term.rs");
    let live = term.split("fn live_with(").nth(1).expect("有 live()").split("
}
").next().unwrap();
    assert!(live.contains("term_server_wanted(") && live.contains("read_settings(data_dir).term_server_off"), "要讀設定頁的值並和環境變數一起判斷");
    assert!(live.contains("let mux = mux && wanted;"), "設定頁關掉＝這次不用伺服器終端（要在 mux_after_job 之前，認領 mux 的列要看它）");
    let apply = live.find("let mux = mux && wanted;").unwrap();
    let after_job = live.find("mux_after_job(").expect("mux_after_job");
    assert!(apply < after_job, "設定要在 mux_after_job 之前套用");
    assert!(live.contains("set_term_server_state(mux, locked)"), "記下最後實際有沒有在用（含被工作群組旗標拿掉的情況），畫面據此提示重開");
    let state = live.find("set_term_server_state(mux, locked)").unwrap();
    let set_use = live.find("svc.set_use_mux(mux)").expect("set_use_mux");
    assert!(set_use < state, "要記最後一個 mux（set_use_mux 用的那個），不是中間值");
}

#[test]
fn 伺服器終端_這次啟動的結果記得住_給設定頁判斷改了還沒生效() {
    let keep = (term_server_active(), term_server_locked());
    set_term_server_state(true, false);
    assert_eq!((term_server_active(), term_server_locked()), (true, false));
    set_term_server_state(false, true);
    assert_eq!((term_server_active(), term_server_locked()), (false, true));
    set_term_server_state(keep.0, keep.1);
}
