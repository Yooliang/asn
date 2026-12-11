use super::*;
use crate::launch::proc_tree::GRACE;

const SPAWN_TWO: &str = "sleep 300 &\necho $!\nsleep 300 &\necho $!\nwait\n";

fn script(dir: &Path, body: &str) -> PathBuf {
    let p = dir.join("fake-login.sh");
    std::fs::write(&p, format!("#!/bin/sh\n{body}")).unwrap();
    p
}

fn state_of(pid: u32) -> Option<char> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    stat.rsplit_once(')')?.1.split_whitespace().next()?.chars().next()
}

fn pgid_of(pid: u32) -> Option<u32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    stat.rsplit_once(')')?.1.split_whitespace().nth(2)?.parse().ok()
}

fn running(pid: u32) -> bool {
    !matches!(state_of(pid), None | Some('Z') | Some('X'))
}

fn wait_until(what: &str, mut ok: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(15);
    while !ok() {
        assert!(Instant::now() < end, "等太久：{what}");
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn pids_from_lines(p: &mut Box<dyn LoginProc>, n: usize) -> Vec<u32> {
    let mut out = vec![];
    let end = Instant::now() + Duration::from_secs(15);
    while out.len() < n {
        assert!(Instant::now() < end, "讀不到孫程序編號：{out:?}");
        if let ReadLine::Line(l) = p.read_line(Duration::from_millis(250)) {
            out.push(l.trim().parse().unwrap());
        }
    }
    out
}

fn spawn_fake(d: &Path, body: &str) -> (Box<dyn LoginProc>, PathBuf, PathBuf) {
    let sh = script(d, body);
    let pidf = d.join("login.pid");
    let sp = RealSpawner { pid_file: Some(pidf.clone()), env: vec![] };
    (sp.spawn(Path::new("/bin/sh"), &[sh.to_str().unwrap()]).unwrap(), pidf, sh)
}

fn recorded_pid(pidf: &Path) -> u32 {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(pidf).unwrap()).unwrap();
    v["pid"].as_u64().unwrap() as u32
}

#[test]
fn _2863_登入子程序自己一個群組_群組編號就是記下的編號_孫程序在同一組() {
    let d = tempfile::tempdir().unwrap();
    let (mut p, pidf, _) = spawn_fake(d.path(), SPAWN_TWO);
    let kids = pids_from_lines(&mut p, 2);
    let leader = recorded_pid(&pidf);
    assert_eq!(pgid_of(leader), Some(leader), "組長是自己");
    for k in &kids {
        assert_eq!(pgid_of(*k), Some(leader), "孫程序 {k} 在同一組");
    }
    p.kill_tree();
}

#[test]
fn _2863_kill_tree_整組收掉_孫程序不留() {
    let d = tempfile::tempdir().unwrap();
    let (mut p, pidf, _) = spawn_fake(d.path(), SPAWN_TWO);
    let kids = pids_from_lines(&mut p, 2);
    let leader = recorded_pid(&pidf);
    assert!(kids.iter().all(|k| running(*k)), "收之前都活著");
    p.kill_tree();
    wait_until("孫程序都結束", || kids.iter().all(|k| !running(*k)));
    assert!(!running(leader), "組長也收掉了");
    assert!(!pidf.exists(), "記錄檔刪掉");
}

const IGNORE_TERM: &str = "sh -c 'trap \"\" TERM; echo $$; exec sleep 300' &\nwait\n";

#[test]
fn _2863_孫程序不理_SIGTERM_寬限過後補_SIGKILL_收掉() {
    let d = tempfile::tempdir().unwrap();
    let (mut p, _, _) = spawn_fake(d.path(), IGNORE_TERM);
    let kid = pids_from_lines(&mut p, 1)[0];
    assert!(running(kid), "收之前活著");
    let t = Instant::now();
    p.kill_tree();
    assert!(t.elapsed() >= GRACE - Duration::from_millis(200), "不理 SIGTERM 的程序要等滿寬限才會被補 SIGKILL");
    wait_until("不理 SIGTERM 的孫程序結束", || !running(kid));
}

#[test]
fn _2863_肯聽_SIGTERM_的孫程序_寬限內就收乾淨_不靠_SIGKILL() {
    let d = tempfile::tempdir().unwrap();
    let (mut p, _, _) = spawn_fake(d.path(), SPAWN_TWO);
    let kids = pids_from_lines(&mut p, 2);
    assert!(kids.iter().all(|k| running(*k)), "收之前都活著");
    let t = Instant::now();
    p.kill_tree();
    let took = t.elapsed();
    assert!(took < GRACE / 2, "整組應在寬限的一半內收完，實際 {took:?}；拖到寬限才收表示 SIGTERM 沒送到整組");
    wait_until("孫程序都結束", || kids.iter().all(|k| !running(*k)));
}

#[test]
fn _2863_沒走完就丟掉也不留孤兒() {
    let d = tempfile::tempdir().unwrap();
    let (mut p, _, _) = spawn_fake(d.path(), SPAWN_TWO);
    let kids = pids_from_lines(&mut p, 2);
    drop(p);
    wait_until("孫程序都結束", || kids.iter().all(|k| !running(*k)));
}

#[test]
fn _2863_逾時整組收掉_孫程序不留() {
    let d = tempfile::tempdir().unwrap();
    let kid = d.path().join("kid.pid");
    let sh = script(d.path(), &format!("sleep 300 &\necho $! > '{}'\nwait\n", kid.display()));
    let r = run_capture(Path::new("/bin/sh"), &[sh.to_str().unwrap()], Duration::from_secs(2));
    assert_eq!(r.err().as_deref(), Some("指令跑太久，已結束它"));
    let kid: u32 = std::fs::read_to_string(&kid).unwrap().trim().parse().unwrap();
    wait_until("孫程序結束", || !running(kid));
}

fn leftover_group(d: &Path) -> (std::process::Child, Vec<u32>, PathBuf) {
    use std::io::{BufRead, BufReader};
    let sh = script(d, SPAWN_TWO);
    let mut cmd = Command::new("/bin/sh");
    cmd.no_window().arg(&sh).stdout(Stdio::piped());
    group::lead_own_group(&mut cmd);
    let mut child = cmd.spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let kids: Vec<u32> = (0..2).map(|_| lines.next().unwrap().unwrap().trim().parse().unwrap()).collect();
    let pidf = d.join("stale.pid");
    write_pid_file(&pidf, child.id(), crate::heartbeat::process_started_ms(child.id()));
    (child, kids, pidf)
}

#[test]
fn _2863_上次留下的登入群組_啟動時整組收掉() {
    let d = tempfile::tempdir().unwrap();
    let (mut child, kids, pidf) = leftover_group(d.path());
    assert!(reap_stale(&pidf), "有收到東西");
    wait_until("孫程序都結束", || kids.iter().all(|k| !running(*k)));
    child.wait().unwrap();
    assert!(!pidf.exists(), "記錄檔刪掉");
}

#[test]
fn _2863_編號被不相干的程序用掉_建立時間對不上就不動() {
    let d = tempfile::tempdir().unwrap();
    let mut other = Command::new("sleep").no_window().arg("300").spawn().unwrap();
    let pidf = d.path().join("stale.pid");
    let real = crate::heartbeat::process_started_ms(other.id()).unwrap();
    write_pid_file(&pidf, other.id(), Some(real - 3_600_000));
    assert!(!reap_stale(&pidf));
    std::thread::sleep(Duration::from_millis(300));
    assert!(running(other.id()), "不相干的程序還活著");
    assert!(!pidf.exists(), "記錄檔照樣刪掉");
    other.kill().unwrap();
    other.wait().unwrap();
}

#[test]
fn _2863_舊版留下的記錄_程序不是組長_只收那一個不動別組() {
    let d = tempfile::tempdir().unwrap();
    let mut mine = Command::new("sleep").no_window().arg("300").spawn().unwrap();
    let mut bystander = Command::new("sleep").no_window().arg("300").spawn().unwrap();
    let pidf = d.path().join("stale.pid");
    write_pid_file(&pidf, mine.id(), crate::heartbeat::process_started_ms(mine.id()));
    assert!(reap_stale(&pidf));
    wait_until("記錄裡的程序結束", || !running(mine.id()));
    mine.wait().unwrap();
    assert!(running(bystander.id()), "同一個測試程序群組裡的其他程序不能被波及");
    bystander.kill().unwrap();
    bystander.wait().unwrap();
}

#[test]
fn _2863_自己的群組與編號_0_1_都不當成能送信號的群組() {
    let me = std::process::id();
    assert!(group::leads_own_group(me).is_none());
    assert!(group::leads_own_group(0).is_none() && group::leads_own_group(1).is_none());
}
