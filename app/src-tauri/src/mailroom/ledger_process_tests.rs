use super::inbox_ledger::{is_msg, seq_of};
use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_files::{Access, Ledger};
use super::ledger_kit_tests::*;
use super::ledger_upkeep::*;
use super::nowin::NoWindow;
use serde_json::{json, Value};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const KILLED: i32 = 9;
static ARMED: AtomicBool = AtomicBool::new(false);

fn told() -> Vec<String> {
    std::env::args().skip_while(|a| a != "--nocapture").skip(1).collect()
}

pub(crate) fn child(home: &Path, role: &str, extra: &str) -> Child {
    Command::new(std::env::current_exe().unwrap())
        .no_window()
        .args(["--exact", "ledger_process_tests::被叫起來的那個程式", "--nocapture", role])
        .arg(home)
        .arg(extra)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn")
}

fn still_running() -> bool {
    static BORN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    if BORN.get_or_init(Instant::now).elapsed() > Duration::from_secs(60) {
        std::process::exit(1);
    }
    std::thread::yield_now();
    true
}

fn wait_file(path: &Path) {
    while still_running() && !path.exists() {}
}

pub(crate) fn numbers(path: &Path) -> Vec<i64> {
    std::fs::read_to_string(path).unwrap_or_default().lines().map(|l| l.parse().unwrap()).collect()
}

fn note(path: &Path, list: &[i64]) {
    for n in list {
        crate::inbox_mode::append_line_durable(path, &n.to_string()).unwrap();
    }
}

#[test]
fn 被叫起來的那個程式() {
    let told = told();
    let [role, home, extra] = told.as_slice() else { return };
    let home = std::path::PathBuf::from(home);
    let ledger = Ledger::at(&home);
    match role.as_str() {
        "claim" => claim_until_stopped(&home, &ledger, extra),
        "read" => read_until_stopped(&home, &ledger),
        "write" => write_in_turns(&home, &ledger, extra),
        "crash" => crash_at(&home, extra),
        other => panic!("unknown role {other}"),
    }
}

fn claim_until_stopped(home: &Path, ledger: &Ledger, me: &str) {
    wait_file(&home.join("go"));
    for turn in 0.. {
        still_running();
        let last = home.join("stop").exists();
        let by = format!("{me}-{turn}");
        let got = ok(ledger_claim(ledger, &book(), A, &by, T0));
        let list = seqs(&got["claimed"]);
        assert_eq!(got["again"].as_array().unwrap().len() + got["fresh"].as_array().unwrap().len(), list.len());
        note(&home.join(format!("claimed-{me}")), &list);
        if !list.is_empty() {
            ok(ledger_mark(ledger, &book(), A, &json!({"step": "done", "by": by, "seqs": list}), T0));
        } else if last {
            return;
        }
    }
}

fn read_until_stopped(home: &Path, ledger: &Ledger) {
    wait_file(&home.join("go"));
    let mut top = 0;
    while still_running() && !home.join("stop").exists() {
        let got = ok(ledger_read(ledger, &book(), A, &json!({"from": 1, "to": 9999})));
        let list = seqs(&got["messages"]);
        assert_eq!(list, (1..=list.len() as i64).collect::<Vec<_>>());
        assert_eq!(got["missing"], json!([]));
        assert!(list.len() >= top);
        top = list.len();
    }
}

fn write_in_turns(home: &Path, ledger: &Ledger, me: &str) {
    wait_file(&home.join("go"));
    let mut mine = Vec::new();
    while still_running() && mine.len() < 10 {
        let Ok(w) = ledger.writer() else { continue };
        let since = ok(ledger_sync(&w, &book(), &json!({}), T0))["written_seq"].as_i64().unwrap();
        ok(ledger_accept(&w, &book(), &batch(views(A, since + 1..=since + 1), since, since + 1)));
        mine.push(since + 1);
    }
    note(&home.join(format!("wrote-{me}")), &mine);
}

pub(crate) fn all_ok(children: Vec<Child>) {
    for mut c in children {
        assert!(c.wait().unwrap().success());
    }
}

#[test]
fn 多個程式同時領_每一則只有一個領到() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 90);
    let names = ["a", "b", "c", "d", "e"];
    std::fs::write(d.home.path().join("stop"), "").unwrap();
    let children = names.iter().map(|n| child(d.home.path(), "claim", n)).collect();
    std::fs::write(d.home.path().join("go"), "").unwrap();
    all_ok(children);
    let mut all: Vec<i64> = names.iter().flat_map(|n| numbers(&d.home.path().join(format!("claimed-{n}")))).collect();
    all.sort_unstable();
    assert_eq!(all, (1..=90).collect::<Vec<_>>());
    assert_eq!(d.cursor(A)["acked_seq"], 90);
}

#[test]
fn 多個程式搶著當寫者_編號連續_一則都不重() {
    let d = desk();
    d.seated(&d.writer(), &[(A, 0)]);
    let names = ["a", "b", "c", "d"];
    let children = names.iter().map(|n| child(d.home.path(), "write", n)).collect();
    std::fs::write(d.home.path().join("go"), "").unwrap();
    all_ok(children);
    let mut all: Vec<i64> = names.iter().flat_map(|n| numbers(&d.home.path().join(format!("wrote-{n}")))).collect();
    all.sort_unstable();
    assert_eq!(all, (1..=40).collect::<Vec<_>>());
    assert_eq!(d.text("jsonl").lines().count(), 40);
}

#[test]
fn 一邊收_同時讀與領都不漏不重() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let children = vec![child(d.home.path(), "read", ""), child(d.home.path(), "claim", "a"), child(d.home.path(), "claim", "b")];
    std::fs::write(d.home.path().join("go"), "").unwrap();
    for i in 0..30 {
        let since = i * 5;
        ok(ledger_accept(&w, &book(), &batch(views(A, since + 1..=since + 5), since, since + 5)));
    }
    std::fs::write(d.home.path().join("stop"), "").unwrap();
    all_ok(children);
    let mut all: Vec<i64> = ["a", "b"].iter().flat_map(|n| numbers(&d.home.path().join(format!("claimed-{n}")))).collect();
    all.sort_unstable();
    assert_eq!(all, (1..=150).collect::<Vec<_>>());
}

fn kill_when_reached(step: &str) {
    if ARMED.load(Ordering::SeqCst) && told().last().is_some_and(|at| at.ends_with(&format!(":{step}"))) {
        std::process::exit(KILLED);
    }
}

fn theirs() -> Value {
    json!((1..=6).map(|s| view_at(s, s % 2 == 0, if s <= 3 { T0 - 9 * DAY } else { T0 })).collect::<Vec<_>>())
}

fn crash_at(home: &Path, extra: &str) {
    let mut ledger = Ledger::at(home);
    ledger.step = kill_when_reached;
    let w = ledger.writer().expect("writer");
    let b = book();
    let action = extra.split(':').next().unwrap();
    match action {
        "fill" => {
            ok(ledger_trim(&w, &b, T0));
            ok(ledger_sync(&w, &b, &members(&[(A, 0), (B, 0)]), T0));
        }
        "purge" => drop(ok(ledger_trim(&w, &b, T0))),
        _ => {}
    }
    ARMED.store(true, Ordering::SeqCst);
    let got = match action {
        "accept" => ledger_accept(&w, &b, &batch(views(A, 7..=8), 6, 8)),
        "claim" => ledger_claim(&ledger, &b, A, "w2", T0 + 11 * MINUTE),
        "mark" => ledger_mark(&ledger, &b, A, &json!({"step": "done", "by": "w1", "seqs": [5, 6], "reply_seq": 7}), T0),
        "trim" => ledger_trim(&w, &b, T0),
        "purge" => ledger_purge(&w, T0 + 100 * DAY),
        "sync" => ledger_sync(&w, &b, &json!({"cursors": {A: {"read_seq": 6, "delivered_seq": 6, "acked_seq": 5, "acked_ahead": []}}}), T0),
        "fill" => {
            let mut fill = batch(json!({B: theirs()}), 0, 6);
            fill["fill"] = json!(B);
            ledger_accept(&w, &b, &fill)
        }
        other => panic!("unknown action {other}"),
    };
    panic!("{extra} 沒有被殺：{got}");
}

#[test]
fn 每一個中斷點殺掉程式_重開不重不漏() {
    let points = [
        ("accept", vec!["hot", "state"]),
        ("claim", vec!["ledger", "state"]),
        ("mark", vec!["ledger", "state"]),
        ("trim", vec!["archive", "state", "hot", "ledger"]),
        ("sync", vec!["ledger", "state"]),
        ("fill", vec!["archive", "hot", "state"]),
        ("purge", vec!["state", "deleted"]),
    ];
    for (action, step) in points.iter().flat_map(|(a, steps)| steps.iter().map(move |s| (*a, *s))) {
        let at = format!("{action}:{step}");
        let d = desk();
        {
            let w = d.writer();
            d.seated(&w, &[(A, 0)]);
            let list: Vec<Value> = (1..=6).map(|s| view_at(s, true, if s <= 3 { T0 - 9 * DAY } else { T0 })).collect();
            ok(ledger_accept(&w, &book(), &batch(json!({ A: list }), 0, 6)));
            ok(d.claim(A, "w1", T0));
            d.done(A, "w1", &[1, 2, 3, 4], T0);
        }
        assert_eq!(child(d.home.path(), "crash", &at).wait().unwrap().code(), Some(KILLED), "{at}");
        std::fs::write(d.file("jsonl.1.tmp"), "寫到一半").unwrap();
        recover(&d, &at);
    }
}

fn recover(d: &Desk, at: &str) {
    let w = d.writer();
    let boot = ok(ledger_boot(&w));
    assert_eq!(boot["broken"], json!({}), "{at}");
    assert!(!d.file("jsonl.1.tmp").exists(), "{at}：寫到一半的暫存檔要清掉");
    let second = d.state()["seats"].get(B).is_some();
    let mut since = ok(ledger_sync(&w, &book(), &json!({}), T0))["written_seq"].as_i64().unwrap();
    if since < 8 {
        since = ok(ledger_accept(&w, &book(), &batch(views(A, since + 1..=8), since, 8)))["written_seq"].as_i64().unwrap();
    }
    assert_eq!(since, 8, "{at}");
    let late = T0 + 60 * MINUTE;
    let got = ok(d.claim(A, "w9", late));
    let left = match at {
        "mark:ledger" | "mark:state" => vec![7, 8],
        "sync:ledger" | "sync:state" => vec![6, 7, 8],
        _ => vec![5, 6, 7, 8],
    };
    assert_eq!(seqs(&got["claimed"]), left, "{at}：做過的不重做，沒做完的都領得到");
    d.done(A, "w9", &left, late);
    assert_eq!(d.cursor(A), json!({"delivered_seq": 8, "acked_seq": 8, "acked_ahead": []}), "{at}");
    if second {
        let mut list = theirs();
        list.as_array_mut().unwrap().extend([view(7, false), view(8, false)]);
        let mut fill = batch(json!({ B: list }), 0, 8);
        fill["fill"] = json!(B);
        assert_eq!(ok(ledger_accept(&w, &book(), &fill))["missing"], json!({}), "{at}");
        assert_eq!(seqs(&ok(d.claim(B, "w8", late))["claimed"]), vec![2, 4, 6], "{at}");
    }
    ok(ledger_trim(&w, &book(), T0));
    let room = d.ledger.room(&book(), Access::Look).ok().unwrap();
    let rows = room.rows_after(0).unwrap();
    let first = if at.starts_with("purge") { 4 } else { 1 };
    assert_eq!(rows.iter().filter(|r| is_msg(r)).map(seq_of).collect::<Vec<_>>(), (first..=8).collect::<Vec<_>>(), "{at}");
    assert!(rows.iter().all(|r| r["unseen"] != true), "{at}");
    let count = |text: String| text.lines().count();
    let archived: usize = room.archives.iter().map(|a| count(std::fs::read_to_string(d.ledger.archive_file("r1", &a.day)).unwrap())).sum();
    assert_eq!(count(d.text("jsonl")) + archived, 9 - first as usize, "{at}：熱檔與歸檔合起來每一則只有一行");
}
