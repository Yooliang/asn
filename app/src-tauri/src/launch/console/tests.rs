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
fn 空名字_回說明_不當成找不到() {
    let q = query_console(&PartnerConsoleReq { engine: "claude".into(), ..Default::default() }).unwrap();
    assert!(!q.ok);
}

// ---- H4b：主控台請求的兩個名字、開新夥伴前的同名檢查（都走正式碼，不在測試裡自己組） ----

const H4B_RAW: &str = "my partner";

fn h4b_src() -> super::super::console_resolve::Sources {
    super::super::console_resolve::Sources { sessions: vec![json!({ "pid": 5000, "name": H4B_RAW, "kind": "interactive", "startedAt": 1 })], ..Default::default() }
}

fn h4b_req() -> PartnerConsoleReq {
    PartnerConsoleReq { engine: "claude".into(), name: "T-甲".into(), ..Default::default() }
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
    let with = |window: Result<u32, String>| PartnerConsoleReq { window: Some(window), ..h4b_req().with_session_name(H4B_RAW.into()) };
    assert_eq!(resolve_console_pid(&with(Ok(6000)), &src, &|_| true), Ok(6000));
    assert!(resolve_console_pid(&with(Ok(6000)), &src, &|_| false).is_err(), "程序已經不在");
    assert_eq!(resolve_console_pid(&with(Err("原因".into())), &src, &|_| true), Err("原因".to_string()));
    let scanned = PartnerConsoleReq { kind: Some("process".into()), ..with(Ok(6000)) };
    assert!(resolve_console_pid(&scanned, &src, &|_| true).is_err(), "掃描結果裡沒有這個程序");
    let q = query_console(&with(Err("原因".into()))).unwrap();
    assert_eq!((q.ok, q.can_toggle, q.reason.as_deref()), (true, Some(false), Some("原因")));
}

/// 找程序比 sessions 的現名：入口記下現名（session_name）就找得到，沒記（修正前）找不到
#[test]
fn h4b_主控台_找程序用入口換好的現名() {
    let src = h4b_src();
    assert_eq!(resolve_console_pid(&h4b_req().with_session_name(H4B_RAW.into()), &src, &|_| true), Ok(5000));
    assert!(resolve_console_pid(&h4b_req(), &src, &|_| true).is_err(), "沒有現名就拿 ASN 用的名字去比 sessions：找不到");
}

/// 共用終端窗格照程序認（#2479）：拿找到的那個程序去問窗格；找不到程序、或那個程序不在任何窗格裡都回沒有
#[test]
fn _2479_主控台_共用終端窗格照程序認() {
    let src = h4b_src();
    let req = h4b_req().with_session_name(H4B_RAW.into());
    let row_of = |p: u32| (p == 5000).then(|| "term-5000".to_string());
    assert_eq!(mux_target_in(&req, &src, &|_| true, &row_of), Some((5000, "term-5000".to_string())));
    assert_eq!(mux_target_in(&req, &src, &|_| true, &|_| None), None, "不在共用終端的夥伴窗格裡");
    assert_eq!(mux_target_in(&req, &src, &|_| false, &row_of), None, "程序已經不在");
}

/// 只在入口記現名：`mux_target`、`query_console` 兩處都要經 `resolve_console_pid`、不能各自組 Ask（拿掉任何一處會紅）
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
    assert!(!query.contains("Ask {") && !mux.contains("Ask {"), "不准各自組 Ask（找程序用現名只有 resolve_console_pid 一份）");
    assert!(body("fn mux_target_in(").contains("resolve_console_pid("), "mux_target_in 要經 resolve_console_pid");
    assert!(body("fn resolve_console_pid(").contains("req.session_name()"), "找程序用的名字是 session_name()");
}

/// 開新夥伴前的同名檢查：現名、ASN 用的名字任一個相同都算同名；開關關著（對照是空的）行為不變
#[test]
fn h4b_同名檢查_現名與_asn_名任一個相同都算() {
    let src = h4b_src();
    let mapped = |n: &str| if n == "T-甲" { H4B_RAW.to_string() } else { n.to_string() };
    let any = |name: &str, raw_of: &dyn Fn(&str) -> String| resolve_live_partner_any("claude", name, raw_of, &src, &|_| true, &|_| true);
    assert_eq!(any("T-甲", &mapped), Some(5000), "用 ASN 用的名字開新夥伴：要找到既有的視窗（修正前比不到、會開出第二個）");
    assert_eq!(any(H4B_RAW, &mapped), Some(5000), "用現名也找得到");
    assert_eq!(any("別人", &mapped), None);
    let identity = |n: &str| n.to_string();
    assert_eq!(any("T-甲", &identity), None, "開關關著對照表是空的：ASN 用的名字比不到，與以前相同");
    assert_eq!(any(H4B_RAW, &identity), Some(5000));
}

/// 切前景的請求：`name` 是 ASN 用的名字，找程序用現名
#[test]
fn h4b_切前景_請求帶現名() {
    let req = bring_req("claude", "T-甲", &|n| if n == "T-甲" { H4B_RAW.to_string() } else { n.to_string() });
    assert_eq!((req.name.as_str(), req.session_name(), req.visible), ("T-甲", H4B_RAW, Some(true)));
    let plain = bring_req("claude", H4B_RAW, &|n| n.to_string());
    assert_eq!((plain.name.as_str(), plain.session_name()), (H4B_RAW, H4B_RAW), "對照是空的：原樣");
}

/// 正式的 `live_partner_pid`、`bring_partner_to_front` 要經上面兩支（真的找 sessions 的部分碰系統，只能守接線）
#[test]
fn h4b_同名檢查與切前景_接上共用對照表() {
    let src = include_str!("../console.rs").replace("\r\n", "\n");
    let body = |sig: &str| -> String {
        let at = src.find(sig).unwrap_or_else(|| panic!("找不到 {sig}"));
        let end = src[at..].find("\n}\n").unwrap_or_else(|| panic!("{sig} 沒有結尾"));
        src[at..at + end].to_string()
    };
    let live = body("pub(crate) fn live_partner_pid(");
    assert!(live.contains("resolve_live_partner_any(") && live.contains("term::raw_name_of"), "live_partner_pid 要經 resolve_live_partner_any，換算接共用對照表");
    let front = body("pub(crate) fn bring_partner_to_front(");
    assert!(front.contains("bring_req(") && front.contains("term::raw_name_of"), "bring_partner_to_front 要經 bring_req，換算接共用對照表");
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
