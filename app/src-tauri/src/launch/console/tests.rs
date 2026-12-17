use std::path::Path;
use super::*;

/// #2464：名單的 hidden 優先讀 visible_for_resume（重啟收掉的舊畫面仍算開著）；沒有這欄才讀 visible
#[test]
fn _2464_名單的看畫面旗標_優先讀_visible_for_resume() {
    assert_eq!(view_flag(&json!({ "visible": false, "visible_for_resume": true })), Some(true));
    assert_eq!(view_flag(&json!({ "visible": true, "visible_for_resume": false })), Some(false));
    assert_eq!(view_flag(&json!({ "visible": true })), Some(true), "舊格式沒有這欄就看 visible");
    assert_eq!(view_flag(&json!({ "ok": false })), None);
}

/// 接線：mux_views 一定經 view_flag 取旗標（不能自己只讀 visible）
#[test]
fn _2464_守門_mux_views_經_view_flag_取旗標() {
    let src = include_str!("../console.rs").replace("\r\n", "\n");
    let body = src.split("fn mux_views() -> Vec<(String, bool)> {").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains("view_flag(&super::term::mux_console_query("), "mux_views 要經 view_flag：{body}");
    assert!(!body.contains("\"visible\""), "mux_views 不能自己只讀 visible");
}

/// #596：列名單每次都可能走到 via_attach，`console-attach` 紀錄同一次執行只記第一次，之後只有前後代號不同才再記，不灌滿 ui.log
#[cfg(windows)]
#[test]
fn console_attach_紀錄_只記第一次_之後只有前後代號不同才再記() {
    use std::sync::atomic::AtomicBool;
    let seen = AtomicBool::new(false);
    let same = (0isize, 0isize, 0isize);
    let first = win::attach_log_decide(&seen, 100, same, same).expect("第一次要記（實機驗證要看到走過）");
    assert!(first.contains("console-attach pid=100") && !first.contains("不相同"), "{first}");
    for pid in [101, 102, 103] {
        assert!(win::attach_log_decide(&seen, pid, same, same).is_none(), "之後前後相同就不再記，免得每次列名單都寫");
    }
    // 還原沒成功（前後不同）才再記，而且要講清楚
    let bad = win::attach_log_decide(&seen, 104, same, (168, 172, 200)).expect("前後不同要記");
    assert!(bad.contains("不相同：還原沒成功") && bad.contains("168"), "{bad}");
}

/// 真機手動驗收（#476）：走 ASN 開夥伴的同一條路（明確用 conhost.exe），在 Windows Terminal 開著別的視窗時，
/// 開出來的是一個程序一扇的原生主控台視窗，現有的切換找得到它、能隱藏、能叫回來。只結束自己開的那一個（記下的 PID）。
/// 執行：cargo test --lib -- --ignored 真機_原生主控台 --nocapture
#[cfg(windows)]
#[test]
#[ignore]
fn 真機_原生主控台開的夥伴_能隱藏能叫回來() {
    let dir = std::env::temp_dir();
    let pid = super::super::local::start_window("ASN-雯驗收", "ping.exe", &["-n".into(), "120".into(), "127.0.0.1".into()], &dir, false).expect("開得起來");
    println!("ASN_TEST_PID={pid}");
    std::thread::sleep(std::time::Duration::from_secs(2));
    let found = super::super::console_resolve::find_for(pid, &RealConsoleOs);
    let result = (|| -> Result<(), String> {
        let (owner, w) = found.clone()?;
        println!("視窗擁有者={owner} hwnd={} visible={}", w.hwnd, w.visible);
        win::set_visible(w.hwnd, false)?;
        std::thread::sleep(std::time::Duration::from_millis(500));
        if win::is_visible(w.hwnd) {
            return Err("隱藏後還看得到".into());
        }
        win::set_visible(w.hwnd, true)?;
        std::thread::sleep(std::time::Duration::from_millis(500));
        if !win::is_visible(w.hwnd) {
            return Err("叫回後還是看不到".into());
        }
        Ok(())
    })();
    use crate::nowin::NoWindow;
    let _ = std::process::Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).output();
    result.unwrap();
}

fn sess(pid: u64, name: &str, started: u64, kind: &str) -> Value {
    json!({ "pid": pid, "name": name, "sessionId": "s", "status": "idle", "startedAt": started, "kind": kind })
}

#[test]
fn 依名字挑活著的互動式工作階段_同名取最近啟動() {
    let all = vec![sess(10, "甲", 100, "interactive"), sess(11, "甲", 200, "interactive"), sess(12, "乙", 50, "interactive"), sess(13, "甲", 300, "background")];
    assert_eq!(pick_session_pid(&all, "甲", |_| true), Some(11));
    assert_eq!(pick_session_pid(&all, "甲", |p| p != 11), Some(10), "最近那筆程序已不在就退到次近的");
    assert_eq!(pick_session_pid(&all, "甲", |_| false), None);
    assert_eq!(pick_session_pid(&all, "丙", |_| true), None);
    assert_eq!(pick_session_pid(&all, "乙", |_| true), Some(12));
}

#[test]
fn 沒有kind欄位也算_pid缺欄位時用檔名() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("77.json"), r#"{"name":"丁","status":"idle"}"#).unwrap();
    std::fs::write(d.path().join("88.json"), "壞掉的 json").unwrap();
    std::fs::write(d.path().join("99.txt"), r#"{"pid":99,"name":"丁"}"#).unwrap();
    let s = read_sessions(d.path());
    assert_eq!(s.len(), 1);
    assert_eq!(pick_session_pid(&s, "丁", |_| true), Some(77));
}

#[test]
fn 沒有記錄資料夾_回空() {
    assert!(read_sessions(Path::new("Z:/不存在的資料夾/sessions")).is_empty());
}

#[test]
fn 找不到視窗的原因_Windows_Terminal_要講清楚() {
    let wt = no_window_reason(true);
    assert!(wt.contains("Windows Terminal") && wt.contains("分頁"));
    assert_ne!(wt, no_window_reason(false));
    assert!(!no_window_reason(false).contains("Windows Terminal"));
}

#[test]
fn _4084_服務裡的夥伴_查詢答案原樣帶到畫面_不能切並帶原因() {
    let why = super::super::term::VIEW_IN_APP;
    let q = mux_answer(&json!({ "ok": true, "can_toggle": false, "visible": false, "visible_for_resume": false, "reason": why }), Some(7));
    assert_eq!((q.ok, q.can_toggle, q.visible, q.reason.as_deref(), q.pid), (true, Some(false), Some(false), Some(why), Some(7)));
}

#[test]
fn _4084_同名服務夥伴已在跑_回覆放提示_不當成切到前景失敗() {
    let why = super::super::term::VIEW_IN_APP;
    let reply = crate::launch::local::existing_partner_reply(Some(7), || json!({ "ok": false, "reason": why })).unwrap();
    assert_eq!((reply.get("hint").and_then(Value::as_str), reply.get("reason")), (Some(why), None));
    let failed = crate::launch::local::existing_partner_reply(Some(7), || json!({ "ok": false, "reason": "找不到視窗" })).unwrap();
    assert_eq!((failed.get("hint"), failed.get("reason").and_then(Value::as_str)), (None, Some("找不到視窗")));
}

#[test]
fn 空名字_回說明_不當成找不到() {
    let q = query_console(&PartnerConsoleReq { engine: "claude".into(), ..Default::default() }).unwrap();
    assert!(!q.ok);
}

// ---- 主控台請求：找程序只經一個函式（都走正式碼，不在測試裡自己組） ----

const H4B_RAW: &str = "my partner";

fn h4b_src() -> super::super::console_resolve::Sources {
    super::super::console_resolve::Sources { sessions: vec![json!({ "pid": 5000, "name": H4B_RAW, "kind": "interactive", "startedAt": 1 })], ..Default::default() }
}

fn h4b_req() -> PartnerConsoleReq {
    PartnerConsoleReq { engine: "claude".into(), name: H4B_RAW.into(), ..Default::default() }
}

/// #2479：畫面來的請求沒帶代號時不照名字找；只有剛開的（`launching`）與帶程序編號的往下找；內建通道照舊回沒有視窗
#[test]
fn _2479_主控台_入口沒帶代號_只有剛開的與帶程序編號的往下找() {
    use super::super::console_resolve::{NOT_FOUND, WORKER_REASON};
    let at = |r: PartnerConsoleReq| r.addressed(None, &|_| None).window;
    assert_eq!(at(h4b_req()), Some(Err(NOT_FOUND.to_string())));
    assert_eq!(at(PartnerConsoleReq { launching: true, ..h4b_req() }), None);
    assert_eq!(at(PartnerConsoleReq { pid: Some(5000), ..h4b_req() }), None);
    assert_eq!(at(PartnerConsoleReq { engine: "acp".into(), launching: true, ..h4b_req() }), Some(Err(WORKER_REASON.to_string())));
}

/// #2479：入口認出程序之後只認它，同名的工作階段不影響；程序掃描列出的條目仍要在掃描結果裡
#[test]
fn _2479_主控台_入口認出程序後只認它() {
    let src = h4b_src();
    let with = |window: Result<u32, String>| PartnerConsoleReq { window: Some(window), ..h4b_req() };
    assert_eq!(resolve_console_pid(&with(Ok(6000)), &src, &|_| true), Ok(6000));
    assert!(resolve_console_pid(&with(Ok(6000)), &src, &|_| false).is_err(), "程序已經不在");
    assert_eq!(resolve_console_pid(&with(Err("原因".into())), &src, &|_| true), Err("原因".to_string()));
    let scanned = PartnerConsoleReq { kind: Some("process".into()), ..with(Ok(6000)) };
    assert!(resolve_console_pid(&scanned, &src, &|_| true).is_err(), "掃描結果裡沒有這個程序");
    let q = query_console(&with(Err("原因".into()))).unwrap();
    assert_eq!((q.ok, q.can_toggle, q.reason.as_deref()), (true, Some(false), Some("原因")));
}

/// 共用終端窗格照程序認（#2479）：拿找到的那個程序去問窗格；找不到程序、或那個程序不在任何窗格裡都回沒有
#[test]
fn _2479_主控台_共用終端窗格照程序認() {
    let src = h4b_src();
    let req = h4b_req();
    let row_of = |p: u32| (p == 5000).then(|| "term-5000".to_string());
    assert_eq!(mux_target_in(&req, &src, &|_| true, &row_of), Some((5000, "term-5000".to_string())));
    assert_eq!(mux_target_in(&req, &src, &|_| true, &|_| None), None, "不在共用終端的夥伴窗格裡");
    assert_eq!(mux_target_in(&req, &src, &|_| false, &row_of), None, "程序已經不在");
}

/// `mux_target`、`query_console` 兩處都要經 `resolve_console_pid`、不能各自組 Ask（拿掉任何一處會紅）
#[test]
fn h4b_主控台_兩個入口都經同一個找程序函式() {
    let src = include_str!("../console.rs").replace("\r\n", "\n");
    let body = |sig: &str| -> String {
        let at = src.find(sig).unwrap_or_else(|| panic!("找不到 {sig}"));
        let end = src[at..].find("\n}\n").unwrap_or_else(|| panic!("{sig} 沒有結尾"));
        src[at..at + end].to_string()
    };
    let mux = body("fn mux_target(");
    assert!(mux.contains("mux_target_in("), "mux_target 要經 mux_target_in");
    let query = body("fn query_console(");
    assert!(query.contains("resolve_console_pid("), "query_console 要經 resolve_console_pid");
    assert!(!query.contains("Ask {") && !mux.contains("Ask {"), "不准各自組 Ask（找程序只有 resolve_console_pid 一份）");
    assert!(body("fn mux_target_in(").contains("resolve_console_pid("), "mux_target_in 要經 resolve_console_pid");
}

#[test]
fn _4085_服務裡的夥伴_查詢與切換都先走服務_認不到才找主控台視窗() {
    let src = include_str!("../console.rs").replace("\r\n", "\n");
    let body = |sig: &str| src.split_once(sig).and_then(|(_, rest)| rest.split_once("\n}\n")).unwrap_or_else(|| panic!("找不到 {sig}")).0.to_string();
    let query = body("fn query_console(");
    let (before_window, _) = query.split_once("find_for(pid, &RealConsoleOs)").expect("查詢：認不到服務才找主控台視窗");
    assert!(before_window.contains("if let Some((pid, id)) = mux_target(req)") && before_window.contains("return Ok(mux_answer(&super::term::mux_console_query(&id), Some(pid)));"), "查詢：服務裡的夥伴直接回服務的答案");
    let set = body("fn set_console_visible(");
    let (_, after_target) = set.split_once("let target = mux_target(req);").expect("切換：先問服務那條路");
    let (service, _) = after_target.split_once("query_console(req)?").expect("切換：認不到服務才走主控台視窗");
    assert!(service.contains("super::term::mux_console_set(&id, visible)") && service.contains("return Ok(r);"), "切換：服務裡的夥伴在服務那邊切完就回");
}

#[cfg(windows)]
#[test]
fn 自己的程序算活著_不存在的pid不算() {
    assert!(win::pid_alive(std::process::id()));
    assert!(!win::pid_alive(0x7fff_fff0));
}


/// 真的開一個隱藏的主控台子程序（跟 App 開夥伴同一招：powershell Start-Process -WindowStyle Hidden），
/// 查詢、顯示一下、再隱藏、結束。只結束自己啟動並記下 PID 的那一個。
/// 手動跑：cargo test --manifest-path src-tauri/Cargo.toml console_real -- --ignored --nocapture
#[cfg(windows)]
#[test]
#[ignore]
fn console_real_假主控台子程序查詢與切換() {
    // 會在桌面上冒出主控台視窗（預設終端機是 Windows Terminal 時藏不住），只准人手動跑
    if std::env::var("ASN_MANUAL_TEST").as_deref() != Ok("1") { eprintln!("略過：要手動跑請設 ASN_MANUAL_TEST=1"); return; }
    use crate::nowin::NoWindow;
    let script = "$p = Start-Process -FilePath ping.exe -ArgumentList '-n','60','127.0.0.1' -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)";
    let out = std::process::Command::new("powershell").no_window().args(["-NoProfile", "-NonInteractive", "-Command", script]).output().unwrap();
    let pid: u32 = String::from_utf8_lossy(&out.stdout).trim().parse().expect("拿到 PID");
    struct Reap(u32);
    impl Drop for Reap {
        fn drop(&mut self) {
            let _ = std::process::Command::new("taskkill").no_window().args(["/PID", &self.0.to_string(), "/F"]).output();
        }
    }
    let reap = Reap(pid);
    std::thread::sleep(std::time::Duration::from_millis(800));
    assert!(win::pid_alive(pid));
    let w = win::find_console(pid).expect("應該找得到主控台視窗");
    eprintln!("pid={pid} hwnd={} 一開始可見={}", w.hwnd, w.visible);
    assert!(!w.visible, "Hidden 啟動的");
    win::set_visible(w.hwnd, true).unwrap();
    assert!(win::find_console(pid).unwrap().visible);
    win::set_visible(w.hwnd, false).unwrap();
    assert!(!win::find_console(pid).unwrap().visible);
    drop(reap);
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(!win::pid_alive(pid));
}

#[test]
fn _4973_藏著的夥伴視窗只叫出一次_終端服務裡與看得見的不動() {
    use crate::bridge::roster::{apply_hidden, Window};
    let snap = WindowSnapshot { console: vec![(10, false), (11, true), (12, false)], mux_views: vec![("服務裡".into(), false)], ..Default::default() };
    let mut windows = [("藏著", 10), ("看得見", 11), ("服務裡", 12), ("沒視窗", 0)].map(|(n, p)| Window::claude(n, None, "", p, 0, None));
    apply_hidden(&mut windows, &snap);
    let shown = std::cell::RefCell::new(Vec::new());
    let show = |pid| {
        shown.borrow_mut().push(pid);
        true
    };
    let mut tried = Default::default();
    reveal_stranded(&windows, &[], &snap, &mut tried, &show);
    reveal_stranded(&windows, &[], &snap, &mut tried, &show);
    assert_eq!(*shown.borrow(), vec![10]);
}

#[test]
fn _4973_收發室每輪名單都會叫出藏著的視窗() {
    let src = include_str!("../../bridge/core/roster_upload.rs").replace("\r\n", "\n");
    let after = src.split("roster::apply_hidden(&mut self.roster, &snap);").nth(1).expect("名單先標 hidden");
    assert!(after.contains("console::reveal_stranded_windows(&self.roster, &stranded, &snap);"), "標完 hidden 之後要叫出藏著的視窗");
    assert!(src.contains("let stranded = crate::launch::console::stranded_partners(&table, &snap);"), "還沒上名單的也要從程序表認出來");
}

#[test]
fn _5041_升級前就藏著_還沒上名單的原生主控台夥伴也會叫出一次() {
    use crate::bridge::procscan::ProcInfo;
    use crate::bridge::roster::Window;
    use crate::launch::switch::Proc;
    let cli = "C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";
    let node = |pid: u32, ppid: u32, rest: &[&str]| ProcInfo {
        pid,
        ppid,
        exe: "node.exe".into(),
        cmdline: ["C:\\Program Files\\nodejs\\node.exe", cli].iter().chain(rest).map(|s| s.to_string()).collect(),
        start_secs: None,
        light: false,
    };
    let table = vec![
        node(41, 40, &["-n", "卡在信任提示"]),
        node(51, 50, &["-p", "-n", "背景跑的"]),
        node(61, 60, &[]),
        node(71, 70, &["--name=服務裡"]),
        node(81, 80, &["-n", "看得見"]),
        node(91, 90, &["-n", "已上名單"]),
        ProcInfo { pid: 101, ppid: 100, exe: "codex.exe".into(), cmdline: vec!["codex.exe".into()], start_secs: None, light: false },
        node(111, 110, &["mcp", "serve", "-n", "子指令"]),
        node(122, 121, &["-n", "走 claude.cmd"]),
        ProcInfo { pid: 131, ppid: 130, exe: "claude.exe".into(), cmdline: ["C:\\Users\\a\\.local\\bin\\claude.exe", "-n", "原生安裝"].map(String::from).to_vec(), start_secs: None, light: false },
    ];
    let mut procs: Vec<Proc> = table.iter().flat_map(|p| [Proc { pid: p.ppid, ppid: 1, name: "powershell.exe".into() }, Proc { pid: p.pid, ppid: p.ppid, name: p.exe.to_lowercase() }]).collect();
    procs.retain(|p| p.pid != 121);
    procs.extend([Proc { pid: 120, ppid: 1, name: "powershell.exe".into() }, Proc { pid: 121, ppid: 120, name: "cmd.exe".into() }]);
    let snap = WindowSnapshot {
        console: [40, 50, 60, 70, 90, 100, 110, 120, 130].map(|p| (p, false)).into_iter().chain([(80, true)]).collect(),
        mux_views: vec![("服務裡".into(), false)],
        procs,
        own: 9999,
        ..Default::default()
    };
    let stranded = stranded_partners(&table, &snap);
    let names = ["卡在信任提示", "已上名單", "走 claude.cmd", "原生安裝"];
    assert_eq!(stranded, names.iter().zip([41, 91, 122, 131]).map(|(n, p)| (n.to_string(), p)).collect::<Vec<_>>());
    let mut windows = [Window::claude("已上名單", None, "", 91, 0, None)];
    crate::bridge::roster::apply_hidden(&mut windows, &snap);
    let shown = std::cell::RefCell::new(Vec::new());
    let show = |pid| {
        shown.borrow_mut().push(pid);
        true
    };
    let mut tried = Default::default();
    reveal_stranded(&windows, &stranded, &snap, &mut tried, &show);
    reveal_stranded(&windows, &stranded, &snap, &mut tried, &show);
    assert_eq!(*shown.borrow(), vec![91, 41, 122, 131]);
}
