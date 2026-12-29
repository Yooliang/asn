use super::*;
use crate::cli::{cli_beside, command_path, is_subcommand};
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
fn 旁邊有_asn_cli_就用它_沒有時主程式用自己_無視窗版當作沒有() {
    let d = tempfile::tempdir().unwrap();
    let (asn, bridge) = (d.path().join("asn"), d.path().join("asn-bridge"));
    assert_eq!(cli_beside(&asn), Some(asn.clone()));
    assert_eq!(cli_beside(&bridge), None, "asn-bridge 不認得 forward-gate 這些子命令");
    let cli = d.path().join(if cfg!(windows) { "asn-cli.exe" } else { "asn-cli" });
    std::fs::write(&cli, "").unwrap();
    assert_eq!(cli_beside(&asn), Some(cli.clone()));
    assert_eq!(cli_beside(&bridge), Some(cli));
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
    let sessions = f.env.sessions_dir.first();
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
    std::fs::write(pd.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": 9500, "cwd": "", "state": "idle", "at": crate::heartbeat::now_ms()}).to_string()).unwrap();
    assert!(find_caller(&env, "寄信").is_err(), "跟活著的 pi 視窗同名");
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
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": pi_pid, "cwd": "", "state": "idle", "at": crate::heartbeat::now_ms()}).to_string()).unwrap();
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.pid), ("pi-alice", pi_pid));
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "別的pi", "pid": 7777, "cwd": "", "state": "idle", "at": crate::heartbeat::now_ms()}).to_string()).unwrap();
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
}

// ---- 名字根治 S5：橋寫的目錄快照檔 → 視窗裡的 asn-cli 認得「這是哪一位夥伴」（夥伴代號），不拿名字猜 ----

use crate::bridge::directory_snapshot::{self, Entry};
use crate::partner::id::PartnerId;

const NAME: &str = "my partner";
/// 第二個視窗（和第一個同名）
const OTHER_PID: u32 = 9200;
const OTHER_ST: u64 = WIN_ST + 7_000;

/// `c` 重複 20 次的夥伴代號（格式合規，內容好認）
fn id(c: char) -> PartnerId {
    format!("p_{}", c.to_string().repeat(20)).parse().unwrap()
}

/// 橋為 `pid` 這個視窗寫的快照內容（來源欄位都對得上）
fn entry(pid: u32, who: &PartnerId, window_started: u64) -> Entry {
    Entry { pid, partner_id: who.clone(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started, acp_sender: None }
}

/// 用橋真正的寫入口（`sync`）寫快照檔：資料夾裡剛好是這幾份
fn put_entries(f: &Fx, entries: &[Entry]) {
    directory_snapshot::sync(&f.work(), entries).unwrap();
}

/// 標準情境：視窗名 NAME、橋已經為它寫了代號 `a` 的快照檔、來源欄位全部對得上
fn ready() -> Fx {
    let f = fx("http://127.0.0.1:1", Some(NAME));
    put_entries(&f, &[entry(CLAUDE_PID, &id('a'), WIN_ST)]);
    f
}

/// 把 `alive` 換成「視窗照旗標、`dead` 裡的程序已死」
fn kill(f: &mut Fx, dead: &'static [u32]) {
    let flag = f.window_alive.clone();
    f.env.alive = Arc::new(move |p| if p == CLAUDE_PID { flag.load(Ordering::SeqCst) } else { p != 999_999 && !dead.contains(&p) });
}

/// 同名的第二個視窗（程序 OTHER_PID）：登記在 sessions 資料夾；回「從那個視窗裡執行 asn-cli」的環境
fn second_window(f: &Fx) -> Env {
    let s = json!({"pid": OTHER_PID, "kind": "interactive", "entrypoint": "cli", "name": NAME});
    std::fs::write(f.env.sessions_dir.first().join(format!("{OTHER_PID}.json")), s.to_string()).unwrap();
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (OTHER_PID, "bash.exe".to_string())), (OTHER_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    env.started = Arc::new(|p| match p {
        BRIDGE_PID => Some(BRIDGE_ST),
        OTHER_PID => Some(OTHER_ST),
        _ => None,
    });
    env
}

fn caller_of(env: &Env) -> super::super::caller::Caller {
    super::super::caller::find_caller(env, "寄信").unwrap()
}

#[test]
fn 呼叫者_快照檔對得上_有夥伴代號_名字仍是視窗名() {
    let f = ready();
    let c = caller_of(&f.env);
    assert_eq!((c.name.as_str(), c.partner_id.as_ref(), c.pid), (NAME, Some(&id('a')), CLAUDE_PID));
    // 信上的收件位址指的是自己：代號、視窗名（含全形空格寫法）都算；別的代號、別的名字不算
    assert!(c.is_me(&id('a').to_string()) && c.is_me(NAME) && c.is_me("my\u{3000}partner"));
    assert!(!c.is_me(&id('b').to_string()) && !c.is_me("T-乙"));
    // 環境變數備援那條也一樣
    let s = json!({"pid": CLAUDE_PID, "kind": "interactive", "entrypoint": "cli", "name": NAME, "messagingSocketPath": "sock-1"});
    std::fs::write(f.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json")), s.to_string()).unwrap();
    let mut env = f.env.clone();
    env.procs = Arc::new(|| Ok(ProcTable::new()));
    env.socket = Some("sock-1".into());
    assert_eq!(caller_of(&env).partner_id, Some(id('a')));
}

#[test]
fn 呼叫者_同名的兩個視窗各認各的代號() {
    let f = ready();
    let env2 = second_window(&f);
    put_entries(&f, &[entry(CLAUDE_PID, &id('a'), WIN_ST), entry(OTHER_PID, &id('b'), OTHER_ST)]);
    let (c1, c2) = (caller_of(&f.env), caller_of(&env2));
    assert_eq!((c1.name.as_str(), c2.name.as_str()), (NAME, NAME), "兩個視窗同名");
    assert_eq!((c1.partner_id.clone(), c2.partner_id.clone()), (Some(id('a')), Some(id('b'))), "代號各自是各自的");
    // 各自的代號只認自己：寄給對方的代號不算寄給自己
    assert!(c1.is_me(&id('a').to_string()) && !c1.is_me(&id('b').to_string()));
}

#[test]
fn 呼叫者_沒有快照檔_沒有代號_不拿名字猜() {
    let f = fx("http://127.0.0.1:1", Some(NAME));
    let c = caller_of(&f.env);
    assert_eq!((c.name.as_str(), c.partner_id.clone()), (NAME, None));
    assert!(c.is_me(NAME) && !c.is_me(&id('a').to_string()));
}

/// 快照檔「不能信」的各種情形：每一條都得是沒有代號、寄信照樣送出（寄件人是視窗名）
fn broken_cases() -> Vec<(&'static str, Box<dyn Fn(&mut Fx)>)> {
    let snap_path = |f: &Fx, pid: u32| f.work().join(directory_snapshot::DIR).join(format!("{pid}.json"));
    let good = |pid: u32| json!({"pid": pid, "partnerId": id('a').to_string(), "bridgePid": BRIDGE_PID, "bridgeStarted": BRIDGE_ST, "windowStarted": WIN_ST});
    vec![
        ("橋已不在", Box::new(|f| kill(f, &[BRIDGE_PID]))),
        ("橋的程序編號被別的程式用走（啟動時間不同）", Box::new(|f| f.env.started = Arc::new(|p| match p {
            BRIDGE_PID => Some(BRIDGE_ST + 5_000),
            CLAUDE_PID => Some(WIN_ST),
            _ => None,
        }))),
        ("橋的啟動時間查不到", Box::new(|f| f.env.started = Arc::new(|p| (p == CLAUDE_PID).then_some(WIN_ST)))),
        ("視窗程序編號被重用（啟動時間不同）", Box::new(|f| f.env.started = Arc::new(|p| match p {
            BRIDGE_PID => Some(BRIDGE_ST),
            CLAUDE_PID => Some(WIN_ST + 60_000),
            _ => None,
        }))),
        ("視窗的啟動時間查不到", Box::new(|f| f.env.started = Arc::new(|p| (p == BRIDGE_PID).then_some(BRIDGE_ST)))),
        ("平台查不到程序建立時間", Box::new(|f| f.env.started_confirm = false)),
        ("橋的程序不是 asn", Box::new(|f| f.env.is_asn = Arc::new(|_| Some(false)))),
        ("查不到橋是不是 asn", Box::new(|f| f.env.is_asn = Arc::new(|_| None))),
        ("橋的程序編號是 0", Box::new(|f| put_entries(f, &[Entry { bridge_pid: 0, ..entry(CLAUDE_PID, &id('a'), WIN_ST) }]))),
        ("橋的啟動時間是 0", Box::new(|f| put_entries(f, &[Entry { bridge_started: 0, ..entry(CLAUDE_PID, &id('a'), WIN_ST) }]))),
        ("視窗的啟動時間是 0", Box::new(|f| put_entries(f, &[entry(CLAUDE_PID, &id('a'), 0)]))),
        ("檔不在", Box::new(move |f| std::fs::remove_file(snap_path(f, CLAUDE_PID)).unwrap())),
        ("壞檔", Box::new(move |f| std::fs::write(snap_path(f, CLAUDE_PID), "不是 json").unwrap())),
        ("檔裡的程序編號不是這個視窗", Box::new(move |f| std::fs::write(snap_path(f, CLAUDE_PID), good(1).to_string()).unwrap())),
        ("檔裡寫的是視窗名不是代號", Box::new(move |f| {
            let mut v = good(CLAUDE_PID);
            v["partnerId"] = json!(NAME);
            std::fs::write(snap_path(f, CLAUDE_PID), v.to_string()).unwrap();
        })),
        ("沒有代號欄位", Box::new(move |f| {
            let mut v = good(CLAUDE_PID);
            v.as_object_mut().unwrap().remove("partnerId");
            std::fs::write(snap_path(f, CLAUDE_PID), v.to_string()).unwrap();
        })),
        ("超過大小上限", Box::new(move |f| {
            let mut v = good(CLAUDE_PID);
            v["pad"] = json!("x".repeat(70_000));
            std::fs::write(snap_path(f, CLAUDE_PID), v.to_string()).unwrap();
        })),
    ]
}

#[test]
fn 呼叫者_快照檔不能信_沒有代號_寄信照樣送出_寄件人是視窗名() {
    let b = backend(200);
    for (what, setup) in broken_cases() {
        let mut f = ready();
        f.env.relay_url = Some(b.url());
        setup(&mut f);
        let c = caller_of(&f.env);
        assert_eq!((c.name.as_str(), c.partner_id.clone()), (NAME, None), "{what}");
        let before = b.of("send").len();
        let (code, _, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "x", "--no-reply"], "");
        assert_eq!(code, 0, "{what}：{err}");
        let sent = b.of("send");
        assert_eq!(sent.len(), before + 1, "{what}：有送出");
        assert_eq!(sent[before].json()["from_agent"], NAME, "{what}：寄件人是視窗名");
    }
    // 對照組：沒壞的快照檔有代號（壞的那些不是因為夾具本來就認不出）
    assert_eq!(caller_of(&ready().env).partner_id, Some(id('a')));
}

#[test]
fn 快照檔的資料夾與_asn_cli_讀的資料夾是同一個() {
    use super::super::caller::identity;
    let f = fx("http://127.0.0.1:1", Some(NAME));
    let cli_dir = identity(&f.env, false).unwrap().work_dir;
    // 橋（lib.rs 啟動時算 work_dir 再交給 Config::from_env）與 asn-cli 都是 identity::work_dir(relay_home, node)
    let bridge_dir = crate::bridge::core::Config::from_env("T", crate::identity::work_dir(&f.env.relay_home, "T")).work_dir;
    assert_eq!(cli_dir, bridge_dir);
    // 橋寫（directory_snapshot::sync）的檔，asn-cli 那個資料夾讀得到
    put_entries(&f, &[entry(CLAUDE_PID, &id('a'), WIN_ST)]);
    assert_eq!(directory_snapshot::read(&cli_dir, CLAUDE_PID).map(|e| e.partner_id), Some(id('a')));
}

#[test]
fn 寄信_寄件人是視窗名_寄給自己的檢查代號與視窗名都擋() {
    use crate::bridge::core::sent_mark_name;
    let b = backend(200);
    let mut f = ready();
    f.env.relay_url = Some(b.url());
    let (c, out, err) = go(&f.env, &["send", "--to", "W/W-政策", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    // 後端目前還收名字：寄件人是視窗名（不是代號）
    assert!(out.contains(&format!("from=T/{NAME}")), "{out}");
    assert_eq!(b.of("send")[0].json()["from_agent"], NAME);
    assert_eq!(read_dir_names(&f.work().join("sent")), vec![sent_mark_name(NAME, "W", "W-政策")], "寄信記號仍用視窗名，橋才對得上");
    // 寄給自己：視窗名擋
    let (c, _, err) = go(&f.env, &["send", "--to", &format!("T/{NAME}"), "--body", "x", "--no-reply"], "");
    assert_eq!(c, 1, "{err}");
    assert!(err.contains("不能寄給自己"), "{err}");
    assert_eq!(b.of("send").len(), 1, "後面那封沒有寄出");
}

#[test]
fn 呼叫者_接進收發室的視窗與_pi_視窗_也問快照檔認代號() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let agy_pid = 9600u32;
    let agy_st: u64 = 1_762_400_000_200;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (agy_pid, "bash.exe".to_string())), (agy_pid, (CLAUDE_PID, "agy.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    env.started = Arc::new(move |p| match p {
        BRIDGE_PID => Some(BRIDGE_ST),
        _ if p == agy_pid => Some(agy_st),
        _ => None,
    });
    let dir = crate::self_windows::dir_in(&f.rh());
    crate::self_windows::write(&dir, &crate::self_windows::Entry { name: "agy-1".into(), engine: "gemini".into(), pid: agy_pid, started_ms: agy_st, at: agy_st }).unwrap();
    // 橋還沒寫它的快照檔：視窗名照常認得，沒有代號
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.partner_id.clone()), ("agy-1", None));
    // 有快照檔（程序與啟動時間都對得上）：有代號
    put_entries(&f, &[entry(agy_pid, &id('c'), agy_st)]);
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.partner_id.clone()), ("agy-1", Some(id('c'))));
    // pi 視窗同理
    crate::self_windows::remove(&dir, agy_pid, agy_st);
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": agy_pid, "cwd": "", "state": "idle", "at": crate::heartbeat::now_ms()}).to_string()).unwrap();
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.partner_id.clone()), ("pi-alice", Some(id('c'))));
}

#[test]
fn whoami_顯示夥伴代號_判定行的格式不變() {
    let b = backend(200);
    let mut f = ready();
    f.env.relay_url = Some(b.url());
    let (_, out, _) = go(&f.env, &["send", "--whoami"], "");
    assert!(out.contains(&format!("（夥伴代號：{}）", id('a'))), "{out}");
    assert!(!out.contains("視窗現名"), "{out}");
    // 判定行的格式是代貼端解析的契約（release/post_pending_rules.mjs 的 `name=(.+)$`）：行尾就是名字，不能接別的字
    let judged = out.lines().find(|l| l.starts_with("判定（行程鏈）：")).expect("有判定行");
    assert!(judged.ends_with(&format!(" name={NAME}")), "{judged}");
    // 沒有快照檔：沒有代號那一行
    let f2 = fx(&b.url(), Some(NAME));
    let (_, out, _) = go(&f2.env, &["send", "--whoami"], "");
    assert!(!out.contains("夥伴代號"), "{out}");
}

#[test]
fn 呼叫者_主機資料夾換了位置_還是認得家目錄底下登記的_pi_視窗() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", None);
    let pi_pid = 9500u32;
    let table: ProcTable = [(SELF_PID, (pi_pid, "asn-cli".to_string())), (pi_pid, (1, "pi".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    std::fs::create_dir_all(&env.pi_windows).unwrap();
    std::fs::write(env.pi_windows.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": pi_pid, "cwd": "", "state": "idle", "at": crate::heartbeat::now_ms()}).to_string()).unwrap();
    env.relay_home = f.rh().join("別的位置");
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.pid), ("pi-alice", pi_pid));
}

#[test]
fn _8735_同一資料夾兩個_pi_同名_第二個認成名單上的名字() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let pi_pid = 9500u32;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (pi_pid, "bash.exe".to_string())), (pi_pid, (CLAUDE_PID, "node.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    let now = crate::heartbeat::now_ms();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": 4242, "cwd": "", "state": "idle", "at": now}).to_string()).unwrap();
    std::fs::write(d.join("s2.json"), json!({"v": 1, "engine": "pi", "sessionId": "s2", "name": "pi-alice", "pid": pi_pid, "cwd": "", "state": "idle", "at": now}).to_string()).unwrap();
    let c = find_caller(&env, "寄信").unwrap();
    assert_eq!((c.name.as_str(), c.pid), (format!("pi-alice-{pi_pid}").as_str(), pi_pid));
}

#[test]
fn _8735_pi_登記過期_不往上認成_claude_視窗() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let pi_pid = 9500u32;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (pi_pid, "bash.exe".to_string())), (pi_pid, (CLAUDE_PID, "node.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": pi_pid, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    let err = find_caller(&env, "寄信").err().expect("登記過期要拒絕");
    assert_eq!(err.code, 2);
    assert!(!err.msg.contains("上層Claude"), "{}", err.msg);
    assert_eq!(err.msg, crate::i18n::text("zh-Hant", "cli.pi_window_stale", &[]));
}
