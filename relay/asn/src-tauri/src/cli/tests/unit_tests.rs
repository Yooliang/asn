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
    let e = crate::bridge::name_files::Entry { pid: CLAUDE_PID, session_id: sid.into(), raw: raw.into(), effective: effective.into() };
    crate::bridge::name_files::sync(&f.work(), &[e]).unwrap();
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
    let f = fx("http://127.0.0.1:1", Some(RAW));
    put_named_session(&f, RAW, SID, None);
    put_names_file(&f, RAW, "T-甲", SID);
    let c = find_caller(&f.env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.raw), (RAW, None));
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
