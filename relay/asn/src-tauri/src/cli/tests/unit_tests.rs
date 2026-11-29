//! 命令列外圍：子命令分派、指令路徑寫法
use super::*;
use crate::cli::{command_path, is_subcommand};
use std::path::Path;

#[test]
fn 子命令判斷_只有第一個參數是_send_recv_room_attach_才算命令列() {
    let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    for s in ["send", "recv", "room", "attach"] {
        assert!(is_subcommand(&v(&[s, "--x"])));
    }
    assert!(!is_subcommand(&v(&[])) && !is_subcommand(&v(&["--shot", "send"])) && !is_subcommand(&v(&["sendx"])));
}

#[test]
fn 沒有子命令或不認得_印總用法_結束碼_1() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, _, err) = go(&f.env, &[], "");
    assert_eq!(c, 1);
    assert!(err.contains("asn send") && err.contains("asn recv") && err.contains("asn room") && err.contains("asn attach"));
    let (c, _, err) = go(&f.env, &["zzz"], "");
    assert_eq!(c, 1);
    assert!(err.contains("不認得的子命令 zzz"));
    let (c, out, _) = go(&f.env, &["--help"], "");
    assert_eq!(c, 0);
    assert!(out.contains("asn send"));
    assert_eq!(b.count(), 0);
}

#[test]
fn 指令路徑_反斜線換斜線_有空白才加引號() {
    assert_eq!(command_path(Path::new(r"C:\Users\x\AppData\Local\ASN\asn-cli.exe")), "C:/Users/x/AppData/Local/ASN/asn-cli.exe");
    assert_eq!(command_path(Path::new(r"C:\Program Files\ASN\asn-cli.exe")), "\"C:/Program Files/ASN/asn-cli.exe\"");
    assert_eq!(command_path(Path::new(r"\\?\C:\a\b.exe")), "C:/a/b.exe");
    assert_eq!(command_path(Path::new("/usr/bin/asn-cli")), "/usr/bin/asn-cli");
}

#[test]
fn 指令前綴_測試用固定值_其餘用執行檔旁邊的_asn_cli() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    assert_eq!(f.env.prefix("attach").as_deref(), Some("/x/asn-cli attach"));
    let mut e = f.env.clone();
    e.cmd_prefix = None;
    let p = e.prefix("room").unwrap();
    assert!(p.ends_with(" room") && (p.contains("asn-cli") || p.contains("asn")), "{p}");
}

#[test]
fn 身分解析_主要位置缺金鑰與門鈴時回頭找後備位置_遷移搬到一半寄信不能失敗() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let primary = f.home.join("primary-with-node-only");
    std::fs::create_dir_all(&primary).unwrap();
    std::fs::write(primary.join("node"), "T").unwrap();
    // 後備位置（fx 的 .asn）有 T.key；再放一份假的 anon.key
    std::fs::write(f.home.join(".asn").join("anon.key"), "fake-anon").unwrap();
    let mut env = f.env.clone();
    env.relay_id = None;
    env.relay_key = None;
    env.relay_home = primary.clone();

    // 沒有後備：主要位置找不到金鑰 → 失敗
    env.relay_home_fallback = None;
    assert!(crate::cli::caller::identity(&env, true).is_err(), "沒有後備時應該失敗");

    // 有後備：節點代號用主要位置的、金鑰與門鈴回頭找後備
    env.relay_home_fallback = Some(f.home.join(".asn"));
    let id = crate::cli::caller::identity(&env, true).ok().expect("有後備時應該成功");
    assert_eq!((id.node.as_str(), id.key.as_str()), ("T", super::KEY));
    assert_eq!(id.anon.as_deref(), Some("fake-anon"));
    assert_eq!(id.work_dir, primary.join("machine-T"), "工作資料夾仍放主要位置");
}

// session 檔留著，但那個 pid 已經是別的程式（不是 claude）：這份不算，往上找或拒絕；
// 手開、從舊對話接回的視窗（startedAt 比程序建立時間早很多）照常認得
#[test]
fn 呼叫者_session_檔的程序已經不是同一個_不算() {
    use super::super::caller::{find_caller, inspect};
    let f = fx("http://127.0.0.1:1", Some("舊視窗"));
    let sessions = f.env.sessions_dir.clone();
    let started_at: u64 = 1_700_000_000_000;
    std::fs::write(sessions.join(format!("{CLAUDE_PID}.json")), json!({"pid": CLAUDE_PID, "kind": "interactive", "name": "舊視窗", "startedAt": started_at}).to_string()).unwrap();
    let mut env = f.env.clone();
    // 同一個程序（建立時間在 session 開始之前）：照常認得
    env.started = Arc::new(move |p| (p == CLAUDE_PID).then_some(started_at - 5_000));
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "舊視窗");
    // 查不到建立時間：照舊認得
    env.started = Arc::new(|_| None);
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "舊視窗");
    // 從舊對話接回的手開視窗：程序建立時間比 startedAt 晚很多、但程序是 claude：認得（舊規則 60 秒就判成不是）
    env.started = Arc::new(move |p| (p == CLAUDE_PID).then_some(started_at + 3_600_000));
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "舊視窗", "是 claude 程序就算，不看 startedAt");
    // pid 被別的程式用走了（程序已不是 claude）：不算，找不到就拒絕
    env.is_claude = Arc::new(|p| p != CLAUDE_PID);
    let err = find_caller(&env, "寄信").unwrap_err();
    assert!(err.msg.contains("找不到呼叫者所屬的 Claude 視窗"), "{}", err.msg);
    let ev = inspect(&env);
    assert!(ev.chain.iter().any(|c| c.pid == CLAUDE_PID && c.session.as_deref().is_some_and(|s| s.contains("不算"))), "--whoami 看得出原因：{:?}", ev.chain);
    // 環境變數那條也一樣
    std::fs::write(sessions.join(format!("{CLAUDE_PID}.json")), json!({"pid": CLAUDE_PID, "kind": "interactive", "name": "舊視窗", "startedAt": started_at, "messagingSocketPath": "sock-1"}).to_string()).unwrap();
    env.procs = Arc::new(|| Ok(ProcTable::new()));
    env.socket = Some("sock-1".into());
    assert!(find_caller(&env, "寄信").is_err(), "pid 被用走時，環境變數也對不上");
    env.is_claude = Arc::new(|_| true);
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "舊視窗");
}

// 本人接進收發室的 agy 視窗：父行程鏈上的 pid 和建立時間都對上登記，才用登記的名字（優先於更上層的 Claude 視窗）
#[test]
fn 呼叫者_接進收發室的視窗_pid_和建立時間都對上才算() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let agy_pid = 9600u32;
    let started_at: u64 = 1_762_400_000_000;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (agy_pid, "bash.exe".to_string())), (agy_pid, (CLAUDE_PID, "agy.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    env.started = Arc::new(move |p| (p == agy_pid).then_some(started_at + 200));
    // 還沒接進來：往上找到 Claude 視窗
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    let dir = crate::self_windows::dir_in(&f.rh());
    let e = crate::self_windows::Entry { name: "agy-1".into(), engine: "gemini".into(), pid: agy_pid, started_ms: started_at, at: started_at };
    crate::self_windows::write(&dir, &e).unwrap();
    let c = find_caller(&env, "收信").unwrap();
    assert_eq!((c.name.as_str(), c.pid), ("agy-1", agy_pid));
    // 同一個 pid 但建立時間對不上（被別的程序用走）：不算
    env.started = Arc::new(move |p| (p == agy_pid).then_some(started_at + 3_600_000));
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    // 查不到建立時間：不算
    env.started = Arc::new(|_| None);
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    // 登記的 pid 不在父行程鏈上：不算
    env.started = Arc::new(move |p| (p == agy_pid || p == 7777).then_some(started_at + 200));
    crate::self_windows::remove(&dir, agy_pid, started_at);
    crate::self_windows::write(&dir, &crate::self_windows::Entry { pid: 7777, ..e }).unwrap();
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
}

// 登記的名字跟活著的 Claude 視窗或 pi 視窗同名：這筆登記不算（和名單那邊一致）
#[test]
fn 呼叫者_接進收發室的名字跟活著的視窗同名_不算() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let agy_pid = 9600u32;
    let started_at: u64 = 1_762_400_000_000;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (agy_pid, "bash.exe".to_string())), (agy_pid, (1, "agy.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    env.started = Arc::new(move |p| (p == agy_pid).then_some(started_at + 200));
    let dir = crate::self_windows::dir_in(&f.rh());
    // 跟活著的 Claude 視窗同名：不算，鏈上又沒有別的視窗，就拒絕
    crate::self_windows::write(&dir, &crate::self_windows::Entry { name: "上層Claude".into(), engine: "gemini".into(), pid: agy_pid, started_ms: started_at, at: started_at }).unwrap();
    assert!(find_caller(&env, "寄信").is_err(), "跟活著的 Claude 視窗同名");
    // 那個 Claude 視窗結束了：同名不再撞，登記算數
    f.window_alive.store(false, Ordering::SeqCst);
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    f.window_alive.store(true, Ordering::SeqCst);
    // 跟活著的 pi 視窗同名：不算
    crate::self_windows::write(&dir, &crate::self_windows::Entry { name: "pi-alice".into(), engine: "gemini".into(), pid: agy_pid, started_ms: started_at, at: started_at }).unwrap();
    let pd = f.rh().join("pi-windows");
    std::fs::create_dir_all(&pd).unwrap();
    std::fs::write(pd.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": 9500, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    assert!(find_caller(&env, "寄信").is_err(), "跟活著的 pi 視窗同名");
    // 不同名：照常
    crate::self_windows::write(&dir, &crate::self_windows::Entry { name: "agy-1".into(), engine: "gemini".into(), pid: agy_pid, started_ms: started_at, at: started_at }).unwrap();
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "agy-1");
}

// pi 從別的 Claude 視窗底下開出來時，寄件人要是 pi 自己的視窗，不能算成上面那個 Claude 視窗
#[test]
fn 呼叫者_pi_視窗登記的_pid_在父行程鏈上_優先於更上層的_claude_視窗() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let pi_pid = 9500u32;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (pi_pid, "bash.exe".to_string())), (pi_pid, (CLAUDE_PID, "node.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    // 沒有 pi 登記：往上找到 Claude 視窗
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    // 有登記：pi 自己
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": pi_pid, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.pid), ("pi-alice", pi_pid));
    // 別人的 pid 登記不算（pid 不在鏈上）
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "別的pi", "pid": 7777, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
}

// ---- #2498 3b-2：橋寫的名字對照檔 → 視窗裡的 asn-cli 用 ASN 用的名字當寄件人 ----

const RAW: &str = "my partner";
const SID: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

fn put_named_session(f: &Fx, name: &str, sid: &str, socket: Option<&str>) {
    let mut s = json!({"pid": CLAUDE_PID, "kind": "interactive", "entrypoint": "cli", "name": name, "sessionId": sid});
    if let Some(k) = socket {
        s["messagingSocketPath"] = json!(k);
    }
    std::fs::write(f.env.sessions_dir.join(format!("{CLAUDE_PID}.json")), s.to_string()).unwrap();
}

fn put_names_file(f: &Fx, raw: &str, effective: &str, sid: &str) {
    put_names_file_with(f, CLAUDE_PID, raw, effective, sid, |e| e);
}

/// 用橋真正的寫入口（`sync`）寫一份「來源都對得上」的對照檔；`tweak` 可以改欄位（模擬舊格式、橋已換人等）
fn put_names_file_with(f: &Fx, pid: u32, raw: &str, effective: &str, sid: &str, tweak: impl FnOnce(crate::bridge::name_files::Entry) -> crate::bridge::name_files::Entry) {
    let e = crate::bridge::name_files::Entry { pid, session_id: sid.into(), raw: raw.into(), effective: effective.into(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST };
    let mut all = crate::bridge::name_files::all(&f.work()).unwrap().into_iter().filter(|o| o.pid != pid).collect::<Vec<_>>();
    all.push(tweak(e));
    crate::bridge::name_files::sync(&f.work(), &all).unwrap();
}

/// 呼叫者判斷的結果（不經 log）
fn decision(f: &Fx) -> super::super::caller::Mapped {
    let s = super::super::caller::read_session(&f.env.sessions_dir, CLAUDE_PID).unwrap();
    super::super::caller::decide_name(&f.env, CLAUDE_PID, &s, RAW)
}

/// 另一個活著的 Claude 視窗（程序編號 pid，現名 name）
fn put_other_window(f: &Fx, pid: u32, name: &str) {
    let s = json!({"pid": pid, "kind": "interactive", "entrypoint": "cli", "name": name, "sessionId": format!("cccccccc-cccc-4ccc-8ccc-{pid:012}")});
    std::fs::write(f.env.sessions_dir.join(format!("{pid}.json")), s.to_string()).unwrap();
}

fn mapped_ok(f: &Fx) -> bool {
    use super::super::caller::find_caller;
    find_caller(&f.env, "寄信").unwrap().name == "T-甲"
}

#[test]
fn 呼叫者_有對照檔且對得上_用_asn_用的名字_保留視窗現名() {
    use super::super::caller::find_caller;
    let mut f = fx("http://127.0.0.1:1", Some(RAW));
    f.env.show_effective = true;
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    let c = find_caller(&f.env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.raw.as_deref(), c.pid), ("T-甲", Some(RAW), CLAUDE_PID));
    assert!(c.is_me("T-甲") && c.is_me(RAW) && c.is_me("my\u{3000}partner") && !c.is_me("T-乙"));
    // 環境變數備援那條也一樣
    put_named_session(&f, RAW, SID, Some("sock-1"));
    let mut env = f.env.clone();
    env.procs = Arc::new(|| Ok(ProcTable::new()));
    env.socket = Some("sock-1".into());
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "T-甲");
}

#[test]
fn 呼叫者_對照檔不在或對不上_照現況用視窗現名_不猜() {
    use super::super::caller::find_caller;
    let mut f = fx("http://127.0.0.1:1", Some(RAW));
    f.env.show_effective = true;
    put_named_session(&f, RAW, SID, None);
    // 檔不在
    let c = find_caller(&f.env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.raw), (RAW, None));
    // 現名對不上（視窗在橋寫檔之後又改了名）
    put_names_file(&f, RAW, "T-甲", SID);
    put_named_session(&f, "other name", SID, None);
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, "other name");
    // 對話編號對不上
    put_named_session(&f, RAW, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", None);
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, RAW);
    // ASN 用的名字不合規
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "bad name!", SID);
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, RAW);
    // 壞檔
    std::fs::write(f.work().join("names").join(format!("{CLAUDE_PID}.json")), "不是 json").unwrap();
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, RAW);
    // 檔裡的程序編號不是這個視窗
    std::fs::write(f.work().join("names").join(format!("{CLAUDE_PID}.json")), json!({"pid": 1, "sessionId": SID, "raw": RAW, "effective": "T-甲"}).to_string()).unwrap();
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, RAW);
}

#[test]
fn 呼叫者_全形空格與半形空格的現名視為同一個_對照檔仍有效() {
    use super::super::caller::find_caller;
    let mut f = fx("http://127.0.0.1:1", Some(RAW));
    f.env.show_effective = true;
    put_named_session(&f, "my\u{3000}partner", SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, "T-甲");
}

#[test]
fn 橋寫對照檔的資料夾與_asn_cli_讀的資料夾是同一個() {
    use super::super::caller::identity;
    let f = fx("http://127.0.0.1:1", Some(RAW));
    let cli_dir = identity(&f.env, false).unwrap().work_dir;
    // 橋（lib.rs 啟動時算 work_dir 再交給 Config::from_env）與 asn-cli 都是 identity::work_dir(relay_home, node)
    let bridge_dir = crate::bridge::core::Config::from_env("T", crate::identity::work_dir(&f.env.relay_home, "T")).work_dir;
    assert_eq!(cli_dir, bridge_dir);
    // 橋寫（name_files::sync）的檔，asn-cli 那個資料夾讀得到
    put_names_file(&f, RAW, "T-甲", SID);
    assert!(crate::bridge::name_files::read(&cli_dir, CLAUDE_PID).is_some());
}

#[test]
fn 呼叫者_開關關著時不讀對照檔_放了完全對得上的檔也用現名() {
    use super::super::caller::find_caller;
    let mut f = fx("http://127.0.0.1:1", Some(RAW));
    // #2498 H4：正式值已打開，關回去的對照要明講關著（拿掉 show_effective 的判斷這支會紅）
    f.env.show_effective = false;
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    let c = find_caller(&f.env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.raw), (RAW, None));
    // 同一份對照檔、開關開著就會換名（確認上面是開關擋的，不是檔不對）
    f.env.show_effective = true;
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, "T-甲");
}

#[test]
fn 正式值是開著的_命令列環境預設讀對照檔() {
    assert!(fx("http://127.0.0.1:1", Some(RAW)).env.show_effective, "#2498 H4：asn-cli 的開關正式值來自 name_gate::display_effective()，已打開");
}

#[test]
fn 呼叫者_任一邊的對話編號是空的_用現名_不算對上() {
    use super::super::caller::find_caller;
    let mut f = fx("http://127.0.0.1:1", Some(RAW));
    f.env.show_effective = true;
    // 兩邊都沒有對話編號
    put_named_session(&f, RAW, "", None);
    put_names_file(&f, RAW, "T-甲", "");
    let c = find_caller(&f.env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.raw), (RAW, None), "兩邊都空");
    // 只有 sessions 檔空
    put_names_file(&f, RAW, "T-甲", SID);
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, RAW, "sessions 檔空");
    // 只有對照檔空
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", "");
    assert_eq!(find_caller(&f.env, "寄信").unwrap().name, RAW, "對照檔空");
}

#[test]
fn 寄信_寄件人額度桶與寄信記號都用換過的名字_寄給自己的檢查兩個名字都擋() {
    use crate::bridge::core::sent_mark_name;
    let b = backend(200);
    let mut f = fx(&b.url(), Some(RAW));
    f.env.show_effective = true;
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    let (c, out, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("from=T/T-甲"), "{out}");
    assert_eq!(b.of("send")[0].json()["from_agent"], "T-甲");
    assert_eq!(read_dir_names(&f.work().join("sent")), vec![sent_mark_name("T-甲", "W", "W-政策")], "記號用換過的名字，橋才對得上");
    // 額度桶：換過的名字有一筆，現名沒有
    let rate = crate::cli::send_rate::take(&f.rh(), "T-甲", 30, crate::heartbeat::now_ms());
    assert_eq!(rate, Ok(28), "已經扣過一次（用 T-甲 的桶）");
    // 寄給自己：ASN 用的名字、現名都擋
    for me in ["T-甲", RAW] {
        let (c, _, err) = go(&f.env, &["send", "--to", &format!("T/{me}"), "--body", "x", "--no-reply"], "");
        assert_eq!(c, 1, "{me}：{err}");
        assert!(err.contains("不能寄給自己"), "{err}");
    }
    assert_eq!(b.of("send").len(), 1, "後兩封沒有寄出");
}

#[test]
fn 寄信_沒有對照檔_照現況用現名() {
    let b = backend(200);
    let f = fx(&b.url(), Some(RAW));
    let (c, _, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    assert_eq!(b.of("send")[0].json()["from_agent"], RAW);
}

#[test]
fn whoami_同時顯示換過的名字與視窗現名() {
    let b = backend(200);
    let mut f = fx(&b.url(), Some(RAW));
    f.env.show_effective = true;
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    let (_, out, _) = go(&f.env, &["send", "--whoami"], "");
    assert!(out.contains("（視窗現名：my partner）"), "{out}");
    // 判定行的格式是代貼端解析的契約（tools/release/post_pending_rules.mjs 的 `name=(.+)$`）：行尾就是名字，不能接別的字
    let judged = out.lines().find(|l| l.starts_with("判定（行程鏈）：")).expect("有判定行");
    assert!(judged.ends_with(" name=T-甲"), "{judged}");
}

// ---- #2498 前置條件第 8 項：對照檔的來源與新鮮度確認、換名前確認名字沒被別的視窗佔用 ----

use super::super::caller::Mapped;

/// 開關打開、sessions 與對照檔都放好、來源欄位全部對得上的標準情境
fn ready() -> Fx {
    let mut f = fx("http://127.0.0.1:1", Some(RAW));
    f.env.show_effective = true;
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    f
}

/// 把 `alive` 換成「視窗照旗標、橋與 `dead` 裡的程序已死」
fn kill(f: &mut Fx, dead: &'static [u32]) {
    let flag = f.window_alive.clone();
    f.env.alive = Arc::new(move |p| if p == CLAUDE_PID { flag.load(Ordering::SeqCst) } else { p != 999_999 && !dead.contains(&p) });
}

#[test]
fn 對照檔_全都對得上_仍然換名() {
    let f = ready();
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
    assert!(mapped_ok(&f));
}

#[test]
fn 對照檔_橋已經不在_用現名() {
    // 橋的程序已經結束（殘留的檔）
    let mut f = ready();
    kill(&mut f, &[BRIDGE_PID]);
    assert_eq!(decision(&f), Mapped::Current);
    assert!(!mapped_ok(&f));
    // 橋的程序編號被別的程式用走（啟動時間不同）
    let mut f = ready();
    f.env.started = Arc::new(|p| match p {
        BRIDGE_PID => Some(BRIDGE_ST + 5_000),
        CLAUDE_PID => Some(WIN_ST),
        _ => None,
    });
    assert_eq!(decision(&f), Mapped::Current);
    // 橋的啟動時間查不到
    let mut f = ready();
    f.env.started = Arc::new(|p| (p == CLAUDE_PID).then_some(WIN_ST));
    assert_eq!(decision(&f), Mapped::Current);
}

#[test]
fn 對照檔_視窗程序啟動時間對不上_用現名() {
    // 視窗編號被別的程式重用：sessions 檔與對話編號都沒變，只有程序啟動時間不同
    let mut f = ready();
    f.env.started = Arc::new(|p| match p {
        BRIDGE_PID => Some(BRIDGE_ST),
        CLAUDE_PID => Some(WIN_ST + 60_000),
        _ => None,
    });
    assert_eq!(decision(&f), Mapped::Current);
    assert!(!mapped_ok(&f));
    // 視窗的啟動時間查不到
    f.env.started = Arc::new(|p| (p == BRIDGE_PID).then_some(BRIDGE_ST));
    assert_eq!(decision(&f), Mapped::Current);
}

#[test]
fn 對照檔_缺來源欄位_用現名() {
    type E = crate::bridge::name_files::Entry;
    let cases: [(&str, fn(E) -> E); 3] = [
        ("橋的程序編號是 0", |e| E { bridge_pid: 0, ..e }),
        ("橋的啟動時間是 0", |e| E { bridge_started: 0, ..e }),
        ("視窗的啟動時間是 0", |e| E { window_started: 0, ..e }),
    ];
    for (what, tweak) in cases {
        let f = ready();
        put_names_file_with(&f, CLAUDE_PID, RAW, "T-甲", SID, tweak);
        assert_eq!(decision(&f), Mapped::Current, "{what}");
    }
    // 舊格式的檔（只有 pid／sessionId／raw／effective）
    let f = ready();
    std::fs::write(f.work().join("names").join(format!("{CLAUDE_PID}.json")), json!({"pid": CLAUDE_PID, "sessionId": SID, "raw": RAW, "effective": "T-甲"}).to_string()).unwrap();
    assert_eq!(decision(&f), Mapped::Current);
    assert!(!mapped_ok(&f));
}

#[test]
fn 對照檔_平台的程序建立時間不能用_一律用現名() {
    // Linux 的啟動時間只到秒、其他平台查不到：正式環境對這些平台關掉確認
    let mut f = ready();
    f.env.started_confirm = false;
    assert_eq!(decision(&f), Mapped::Current, "即使每一項都對得上，不支援的平台也用現名");
    assert!(!mapped_ok(&f));
    // 正式值：只有 Windows 打開
    assert_eq!(crate::cli::env::started_confirm_supported(), cfg!(windows));
}

#[test]
fn 撞名_別的活視窗現名等於_asn_用的名字_用現名() {
    let f = ready();
    put_other_window(&f, 9200, "T-甲");
    assert_eq!(decision(&f), Mapped::Taken);
    assert!(!mapped_ok(&f), "寄件人退回現名");
    // 那個視窗已結束：不算
    let mut f = ready();
    put_other_window(&f, 9200, "T-甲");
    kill(&mut f, &[9200]);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
    // 那個編號已經不是 claude：不算
    let mut f = ready();
    put_other_window(&f, 9200, "T-甲");
    f.env.is_claude = Arc::new(|p| p != 9200);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
    // 名字不同：不算
    let f = ready();
    put_other_window(&f, 9200, "T-乙");
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
}

#[test]
fn 撞名_別的視窗的對照檔裡_asn_用的名字相同且還活著_用現名() {
    // 兩輪之間才改名的視窗：sessions 檔現名還沒變成 T-甲，但橋寫的對照檔已經把它對成 T-甲
    let f = ready();
    put_names_file_with(&f, 9200, "other partner", "T-甲", "cccccccc-cccc-4ccc-8ccc-000000009200", |e| e);
    assert_eq!(decision(&f), Mapped::Taken);
    assert!(!mapped_ok(&f));
    // 舊格式的檔（沒有來源欄位）也算：保守，寧可用現名
    std::fs::write(f.work().join("names").join("9200.json"), json!({"pid": 9200, "sessionId": "x", "raw": "other partner", "effective": "T-甲"}).to_string()).unwrap();
    assert_eq!(decision(&f), Mapped::Taken);
}

#[test]
fn 撞名_別的視窗已死或已不是_claude_不算_仍換名() {
    let mut f = ready();
    put_names_file_with(&f, 9200, "other partner", "T-甲", "x", |e| e);
    kill(&mut f, &[9200]);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()), "程序已結束");
    let mut f = ready();
    put_names_file_with(&f, 9200, "other partner", "T-甲", "x", |e| e);
    f.env.is_claude = Arc::new(|p| p != 9200);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()), "編號已被別的程式用走");
    // 別的視窗的對照檔是別的名字：不算
    let f = ready();
    put_names_file_with(&f, 9200, "other partner", "T-乙", "x", |e| e);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
}

#[test]
fn 撞名_只有自己的對照檔_不算被佔用() {
    // 以程序編號排除自己：自己的檔裡就是 T-甲
    let f = ready();
    assert_eq!(crate::bridge::name_files::all(&f.work()).unwrap().len(), 1);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
}

#[test]
fn 撞名_pi_視窗登記同名_用現名() {
    let f = ready();
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": " T-甲 ", "pid": 9500, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    assert_eq!(decision(&f), Mapped::Taken);
    assert!(!mapped_ok(&f));
    // 那個 pi 已經結束：不算
    let mut f2 = ready();
    let d2 = f2.rh().join("pi-windows");
    std::fs::create_dir_all(&d2).unwrap();
    std::fs::write(d2.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "T-甲", "pid": 9500, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    kill(&mut f2, &[9500]);
    assert_eq!(decision(&f2), Mapped::Use("T-甲".into()));
}

#[test]
fn 撞名_判斷不了_用現名() {
    let f = ready();
    let s = super::super::caller::read_session(&f.env.sessions_dir, CLAUDE_PID).unwrap();
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()), "原本判得出來");
    // 讀不了 sessions 資料夾（指到一個不存在的位置）：不能當成「沒有別人在用」
    let mut env = f.env.clone();
    env.sessions_dir = f.home.join("不存在的資料夾");
    assert_eq!(super::super::caller::decide_name(&env, CLAUDE_PID, &s, RAW), Mapped::Taken);
}

#[test]
fn 對照檔_橋的程序不是_asn_或查不到_用現名() {
    // 橋的編號被別的程式用走（啟動時間偏偏一樣也不行）：不是 asn 的執行檔
    let mut f = ready();
    f.env.is_asn = Arc::new(|_| Some(false));
    assert_eq!(decision(&f), Mapped::Current);
    assert!(!mapped_ok(&f));
    // 查不到
    let mut f = ready();
    f.env.is_asn = Arc::new(|_| None);
    assert_eq!(decision(&f), Mapped::Current);
    assert!(!mapped_ok(&f));
    // 是 asn：照常換名
    let mut f = ready();
    f.env.is_asn = Arc::new(|p| Some(p == BRIDGE_PID));
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
}

/// 別的視窗位置上放一份讀不懂的對照檔（內容 `text`）
fn put_raw_names_file(f: &Fx, pid: u32, text: &str) {
    std::fs::write(f.work().join("names").join(format!("{pid}.json")), text).unwrap();
}

#[test]
fn 撞名_對照檔資料夾裡有讀不懂的檔_判斷不了_用現名() {
    let f = ready();
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()), "原本判得出來");
    // 壞檔
    put_raw_names_file(&f, 9200, "不是 json");
    assert_eq!(decision(&f), Mapped::Taken);
    assert!(!mapped_ok(&f));
    // 欄位型別錯
    put_raw_names_file(&f, 9200, &json!({"pid": 9200, "sessionId": "x", "raw": 5, "effective": ["T-乙"]}).to_string());
    assert_eq!(decision(&f), Mapped::Taken);
    // 超過大小上限
    let big = json!({"pid": 9200, "sessionId": "x", "raw": "other partner", "effective": "T-乙", "pad": "x".repeat(70_000)}).to_string();
    put_raw_names_file(&f, 9200, &big);
    assert_eq!(decision(&f), Mapped::Taken);
    // 換成讀得懂、名字不同的檔：恢復
    put_names_file_with(&f, 9200, "other partner", "T-乙", "x", |e| e);
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
}

#[test]
fn 撞名_對照檔資料夾還沒建_不算佔用() {
    // 沒有別人的檔（只有自己的）時照舊換名；資料夾不存在時 asn-cli 本來就讀不到自己的檔，這裡確認不算讀不懂
    let f = ready();
    let s = crate::bridge::name_files::scan(&f.work()).unwrap();
    assert_eq!((s.entries.len(), s.unreadable), (1, 0));
    let other = tempfile::tempdir().unwrap();
    assert_eq!(crate::bridge::name_files::scan(other.path()).unwrap(), Default::default());
}

#[test]
fn 撞名_pi_登記資料夾存在卻讀不懂_判斷不了_用現名() {
    // 空資料夾：沒有 pi 視窗，照舊換名
    let f = ready();
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
    // 其中一份讀不懂
    std::fs::write(d.join("s1.json"), "不是 json").unwrap();
    assert_eq!(decision(&f), Mapped::Taken);
    assert!(!mapped_ok(&f));
    // 讀得懂、名字不同：恢復
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-別人", "pid": 9500, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
    // 不是 .json 的檔不管
    std::fs::write(d.join("note.txt"), "隨便").unwrap();
    assert_eq!(decision(&f), Mapped::Use("T-甲".into()));
    // pi-windows 存在卻不是資料夾（讀不了）
    let f2 = ready();
    std::fs::write(f2.rh().join("pi-windows"), "x").unwrap();
    assert_eq!(decision(&f2), Mapped::Taken);
}

#[test]
fn 對照檔_自己的檔超過大小上限_用現名() {
    let f = ready();
    let big = json!({"pid": CLAUDE_PID, "sessionId": SID, "raw": RAW, "effective": "T-甲", "bridgePid": BRIDGE_PID, "bridgeStarted": BRIDGE_ST, "windowStarted": WIN_ST, "pad": "x".repeat(70_000)}).to_string();
    put_raw_names_file(&f, CLAUDE_PID, &big);
    assert_eq!(decision(&f), Mapped::Current);
    assert!(!mapped_ok(&f));
}

#[test]
fn 退回現名的各條路徑_寄信照樣送出() {
    let b = backend(200);
    let scenarios: Vec<(&str, Box<dyn Fn(&mut Fx)>)> = vec![
        ("橋已不在", Box::new(|f| kill(f, &[BRIDGE_PID]))),
        ("視窗啟動時間對不上", Box::new(|f| f.env.started = Arc::new(|_| Some(1)))),
        ("舊格式", Box::new(|f| put_names_file_with(f, CLAUDE_PID, RAW, "T-甲", SID, |e| crate::bridge::name_files::Entry { bridge_pid: 0, ..e }))),
        ("平台不支援", Box::new(|f| f.env.started_confirm = false)),
        ("橋不是 asn 的程序", Box::new(|f| f.env.is_asn = Arc::new(|_| Some(false)))),
        ("對照檔資料夾有讀不懂的檔", Box::new(|f| put_raw_names_file(f, 9200, "不是 json"))),
        ("名字被佔用", Box::new(|f| put_other_window(f, 9200, "T-甲"))),
    ];
    for (what, setup) in scenarios {
        let mut f = ready();
        // 假後端的網址換成這一輪的
        f.env.relay_url = Some(b.url());
        setup(&mut f);
        let before = b.of("send").len();
        let (c, _, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "x", "--no-reply"], "");
        assert_eq!(c, 0, "{what}：{err}");
        let sent = b.of("send");
        assert_eq!(sent.len(), before + 1, "{what}：有送出");
        assert_eq!(sent[before].json()["from_agent"], RAW, "{what}：寄件人是現名");
    }
}

// ---- #2498 H4：「判斷不了、先用現名」的原因行同一個原因一小時內只印一次 ----

#[test]
fn h4_原因行_同一個原因時間窗內只印一次_換原因與過了時間窗才再印() {
    use super::super::caller::note_due;
    let d = tempfile::tempdir().unwrap();
    let gap = 3_600_000u64;
    let t0 = 1_700_000_000_000u64;
    assert!(note_due(d.path(), "a", t0), "第一次要印");
    assert!(!note_due(d.path(), "a", t0 + 1), "同一個原因馬上又來：不印（每寄一封信都是新程序，所以要記在檔裡）");
    assert!(!note_due(d.path(), "a", t0 + gap - 1), "時間窗內都不印");
    assert!(note_due(d.path(), "b", t0 + 2), "換一個原因：要印");
    assert!(!note_due(d.path(), "a", t0 + 3), "換原因不會讓 a 再印一次");
    assert!(note_due(d.path(), "a", t0 + gap), "過了時間窗：再印一次，問題還在就看得到");
    // 檔壞了：當作該印，並自己修好
    std::fs::write(d.path().join("cli-name-notes.json"), "不是 json").unwrap();
    assert!(note_due(d.path(), "a", t0 + gap + 1), "讀不懂：寧可多印");
    assert!(!note_due(d.path(), "a", t0 + gap + 2), "上一步已重寫：不再印");
    // 時鐘被調回去：記著的時間比現在還晚，不算數（不會永遠不印）
    assert!(note_due(d.path(), "a", t0), "記的時間在未來：視為沒記過");
}

#[test]
fn h4_原因行_判斷不了時的各條路徑_都經同一個節流出口() {
    use super::super::caller::decide_name;
    // 接線：pi 登記資料夾讀不懂 → 決定用現名，並在機器資料夾留下原因記錄（拿掉 note_reason 的呼叫這支會紅）
    let f = ready();
    std::fs::write(f.rh().join("pi-windows"), "x").unwrap();
    let s = super::super::caller::read_session(&f.env.sessions_dir, CLAUDE_PID).unwrap();
    assert_eq!(decide_name(&f.env, CLAUDE_PID, &s, RAW), Mapped::Taken);
    let text = std::fs::read_to_string(f.work().join("cli-name-notes.json")).unwrap();
    let v: Value = serde_json::from_str(&text).unwrap();
    assert!(v.get("pi-windows-unreadable").and_then(Value::as_u64).is_some(), "{text}");
    assert!(!text.contains(RAW) && !text.contains("T-甲"), "記錄裡不放名字：{text}");
    // 第二次同一個原因：記錄裡的時間不被改寫（沒有再印一次）
    let before = v["pi-windows-unreadable"].as_u64().unwrap();
    assert_eq!(decide_name(&f.env, CLAUDE_PID, &s, RAW), Mapped::Taken);
    let v2: Value = serde_json::from_str(&std::fs::read_to_string(f.work().join("cli-name-notes.json")).unwrap()).unwrap();
    assert_eq!(v2["pi-windows-unreadable"].as_u64(), Some(before));
    // 四條原因都走節流出口：正式碼裡 name_taken_elsewhere 不再直接 elog
    let src = crate::settings::src_scan::prod_source(include_str!("../caller.rs")).replace("\r\n", "\n");
    let at = src.find("fn name_taken_elsewhere(").unwrap();
    let body = &src[at..at + src[at..].find("\n}\n").unwrap()];
    assert!(!body.contains("elog!("), "name_taken_elsewhere 不准直接印原因行，請走 note_reason：{body}");
    assert_eq!(body.matches("note_reason(").count(), 4, "四條原因");
}
