use super::*;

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
    use super::super::caller::{find_caller, inspect};
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let pi_pid = 9500u32;
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (pi_pid, "bash.exe".to_string())), (pi_pid, (CLAUDE_PID, "node.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let mut env = f.env.clone();
    env.procs = Arc::new(move || Ok(table.clone()));
    env.started = Arc::new(move |p| (p == pi_pid).then_some(0));
    let sessions = f.home.join(".claude").join("sessions");
    std::fs::write(sessions.join(format!("{CLAUDE_PID}.json")), json!({"pid": CLAUDE_PID, "kind": "interactive", "entrypoint": "cli", "name": "上層Claude", "messagingSocketPath": "sock-1"}).to_string()).unwrap();
    env.socket = Some("sock-1".into());
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-alice", "pid": pi_pid, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    let err = find_caller(&env, "寄信").err().expect("登記過期要拒絕");
    assert_eq!((err.code, err.msg), (2, crate::i18n::text("zh-Hant", "cli.pi_window_stale", &[])));
    let ev = inspect(&env);
    assert!(ev.chain.iter().any(|c| c.pid == pi_pid && c.session.as_deref() == Some(crate::i18n::text("zh-Hant", "cli.pi_window_stale_chain", &[]).as_str())), "{:?}", ev.chain);
    assert!(ev.via_chain.is_none() && ev.via_env.is_none(), "--whoami 的兩行判定都不能是上層 Claude");
}

#[test]
fn _8735_pi_舊登記的_pid_被別的程序用走_照常認上層_claude_視窗() {
    use super::super::caller::find_caller;
    let f = fx("http://127.0.0.1:1", Some("上層Claude"));
    let d = f.rh().join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    for (sid, pid) in [("s1", BASH_PID), ("s2", CLAUDE_PID)] {
        std::fs::write(d.join(format!("{sid}.json")), json!({"v": 1, "engine": "pi", "sessionId": sid, "name": "pi-old", "pid": pid, "cwd": "", "state": "idle", "at": 1}).to_string()).unwrap();
    }
    let mut env = f.env.clone();
    env.started = Arc::new(|p| Some(if p == CLAUDE_PID { WIN_ST } else { 2_000_000 }));
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude");
    let now = crate::heartbeat::now_ms();
    std::fs::write(d.join("s1.json"), json!({"v": 1, "engine": "pi", "sessionId": "s1", "name": "pi-old", "pid": BASH_PID, "cwd": "", "state": "idle", "at": now - 120_000}).to_string()).unwrap();
    env.started = Arc::new(move |p| Some(if p == CLAUDE_PID { WIN_ST } else { now }));
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude", "五分鐘內的登記也一樣");
    std::fs::remove_file(d.join("s1.json")).unwrap();
    env.started = Arc::new(|_| None);
    assert_eq!(find_caller(&env, "寄信").unwrap().name, "上層Claude", "查不到建立時間就不擋");
}
