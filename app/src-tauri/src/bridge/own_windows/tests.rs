use super::*;
use crate::bridge::engines::pi;
use crate::bridge::procscan::{self, ProcInfo};
use crate::bridge::roster;
use crate::launch::console;
use serde_json::json;

const NOW: u64 = 1_800_000_000_000;

struct Someone;

impl Someone {
    fn owns(pids: &'static [u32]) -> Someone {
        set_for_test(Some(Box::new(move |pid, talk| !pids.contains(&pid) && talk != Some("sid-甲"))));
        Someone
    }
}

impl Drop for Someone {
    fn drop(&mut self) {
        set_for_test(None);
    }
}

fn claude_dir() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    for (pid, name) in [(11, "甲一"), (12, "乙一")] {
        let row = json!({ "pid": pid, "sessionId": format!("sid-{pid}"), "name": name, "status": "idle", "cwd": "/x", "kind": "interactive", "entrypoint": "cli", "startedAt": 1000 });
        std::fs::write(d.path().join(format!("{pid}.json")), row.to_string()).unwrap();
    }
    d
}

fn names(list: Vec<Window>) -> Vec<String> {
    list.into_iter().map(|w| w.name).collect()
}

#[test]
fn _9043_沒裝判斷時全部照列() {
    let d = claude_dir();
    assert!(is_own(11, None));
    assert_eq!(roster::read_sessions_with(d.path(), |_, _| true, 0, "").unwrap().len(), 2);
}

#[test]
fn _9043_讀_claude_視窗的兩個入口都拿掉別人的_看全部的那兩個照給() {
    let d = claude_dir();
    let _someone = Someone::owns(&[11]);
    assert_eq!(names(roster::read_sessions(d.path(), |_| true, 0, "").unwrap()), ["乙一"]);
    assert_eq!(names(roster::read_local_with(d.path(), d.path(), |_, _| true, 0, "", NOW).unwrap()), ["乙一"], "名單和工作管理員");
    assert_eq!(roster::read_every_session_with(d.path(), |_, _| true, 0, "").unwrap().len(), 2);
    let pids = |list: Vec<Value>| list.iter().map(|s| s["pid"].as_u64().unwrap()).collect::<Vec<_>>();
    assert_eq!(pids(console::read_sessions(d.path())), [12]);
    assert_eq!(pids(console::read_every_session(d.path())).len(), 2);
}

#[test]
fn _9043_pi_視窗也拿掉別人的_改名編號照全部算() {
    let home = tempfile::tempdir().unwrap();
    let dir = pi::windows_dir(home.path());
    std::fs::create_dir_all(&dir).unwrap();
    for (pid, sid) in [(21, "11111111-1111-4111-8111-111111111111"), (22, "22222222-2222-4222-8222-222222222222")] {
        let row = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": "小派", "pid": pid, "cwd": "/x", "state": "idle", "at": NOW });
        std::fs::write(dir.join(format!("{sid}.json")), row.to_string()).unwrap();
    }
    let _someone = Someone::owns(&[21]);
    assert_eq!(names(pi::read_windows(&dir, NOW, |_| true)), ["小派-22"]);
    assert_eq!(pi::read_every_window(&dir, NOW, |_| true).len(), 2);
}

#[test]
fn _9043_偵測到未接管那一列不出現別人的程序() {
    let table: Vec<ProcInfo> = [31, 32].map(|pid| ProcInfo { pid, ppid: 1, exe: "claude.exe".into(), cmdline: vec!["claude.exe".into()], start_secs: Some(1), light: true }).to_vec();
    assert_eq!(procscan::scan(&table, 999).len(), 2);
    let _someone = Someone::owns(&[31]);
    assert_eq!(procscan::scan(&table, 999).iter().map(|p| p.pid).collect::<Vec<_>>(), [32]);
}

#[test]
fn _9043_沒有程序編號的引擎視窗照對話認() {
    let window = |sid: &str| Window { session_id: Some(sid.into()), ..Window::claude("小柯", None, "", 0, 1, None) };
    let mut list = vec![window("sid-甲"), window("sid-乙")];
    let _someone = Someone::owns(&[]);
    keep_windows(&mut list);
    assert_eq!(list.iter().filter_map(|w| w.session_id.clone()).collect::<Vec<_>>(), ["sid-乙"]);
}

#[test]
fn _9043_別人接進收發室的視窗不列_名字照算有人用() {
    let d = tempfile::tempdir().unwrap();
    let entry = crate::self_windows::Entry { name: "agy-1".into(), engine: "gemini".into(), pid: 41, started_ms: 5, at: 5 };
    crate::self_windows::write(d.path(), &entry).unwrap();
    let _someone = Someone::owns(&[41]);
    let started = |_: u32| Some(5);
    assert!(crate::self_windows::live(d.path(), &started).is_empty());
    assert!(crate::self_windows::name_problem(d.path(), "agy-1", 42, &[], &started).is_some());
}

#[test]
fn _9043_開關預設關_打開要剛好寫_1() {
    let on = |value: &'static str| crate::flags::on_exact_1_from(&move |_| Some(value.to_string()), "ASN_OWN_WINDOWS");
    assert!(!crate::flags::on_exact_1_from(&|_| None, "ASN_OWN_WINDOWS") && !on("0") && !on("true"));
    assert!(on("1"));
}
