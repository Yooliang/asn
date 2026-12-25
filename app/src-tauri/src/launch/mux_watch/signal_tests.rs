use super::*;
use crate::launch::mux_round::{run_round, Round, Sink};
use std::cell::RefCell;

struct Out {
    records: RefCell<Vec<String>>,
    resumes: RefCell<Vec<(Vec<Member>, bool)>>,
}

impl Out {
    fn new() -> Out {
        Out { records: RefCell::new(vec![]), resumes: RefCell::new(vec![]) }
    }
}

impl Sink for Out {
    fn open(&self, _pid: u32) -> Option<Box<dyn ProcHandle>> {
        None
    }
    fn event_text(&self, _pid: Option<u32>) -> Option<String> {
        None
    }
    fn record(&self, line: &str) {
        self.records.borrow_mut().push(line.to_string());
    }
    fn resume(&self, partners: Vec<Member>, resume: bool) {
        self.resumes.borrow_mut().push((partners, resume));
    }
}

struct Rig {
    dir: tempfile::TempDir,
    w: Watch,
    tr: Tracker,
    out: Out,
}

fn who() -> Member {
    Member::from("小乙")
}

fn alive() -> Observed {
    Observed { live: Some((100, 20_000_000)), partners: vec![who()], ..Default::default() }
}

impl Rig {
    fn new() -> Rig {
        let mut r = Rig { dir: tempfile::tempdir().unwrap(), w: Watch::default(), tr: Tracker::new(false), out: Out::new() };
        r.round(&alive(), &[], 1_000);
        r
    }

    fn round(&mut self, o: &Observed, crashed: &[(Member, i32)], now: u64) -> Option<Incident> {
        let file = self.dir.path().join(STATE_FILE);
        let ctx = Round { state_file: &file, work_dir: self.dir.path(), uptime_secs: 60 };
        run_round(&mut self.w, &mut self.tr, o, &[], crashed, now, &ctx, &self.out)
    }
}

#[test]
fn _3681_服務連續兩輪看不到_接回恰好一次() {
    let mut r = Rig::new();
    let gone = Observed::default();
    assert!(r.round(&gone, &[], 31_000).is_none(), "只看不到一輪不算");
    assert!(r.out.resumes.borrow().is_empty());
    assert!(r.round(&gone, &[], 61_000).is_some(), "連續兩輪才算");
    assert!(r.round(&gone, &[], 91_000).is_none());
    assert!(r.round(&gone, &[], 121_000).is_none());
    assert_eq!(*r.out.resumes.borrow(), vec![(vec![who()], true)], "接回恰好一次");
    assert_eq!(read_notice(r.dir.path()).map(|n| (n.0, n.1)), Some((1, true)));
}

#[cfg(not(windows))]
#[test]
fn _3681_結束碼_137_139_134_都算崩潰_會接回並通知() {
    for code in [137, 139, 134] {
        let mut r = Rig::new();
        let inc = r.round(&alive(), &[(who(), code)], 31_000).expect("當掉要有事故");
        assert!(inc.resume);
        assert_eq!(*r.out.resumes.borrow(), vec![(vec![who()], true)], "結束碼 {code}");
        assert_eq!(read_notice(r.dir.path()).map(|n| (n.0, n.1)), Some((1, true)), "結束碼 {code}");
        assert!(r.out.records.borrow().join("\n").contains(&format!("結束碼 {code}")), "結束碼 {code}");
    }
}

#[cfg(not(windows))]
#[test]
fn _3681_結束碼判斷表_信號中止的當崩潰_使用者關閉與一般錯誤不算() {
    for code in [132, 134, 135, 136, 137, 139] {
        assert!(crash_exit_code(code), "{code} 是當掉");
    }
    for code in [0, 1, 2, 126, 127, 129, 130, 131, 133, 138, 140, 141, 143, 255, -1] {
        assert!(!crash_exit_code(code), "{code} 不是當掉");
    }
}

#[test]
fn _3681_視窗版的結束碼判斷不變_十進位小數字不因信號表變成當掉() {
    use crate::launch::exit_class::{nt_crash, signal_crash};
    for code in [0xC000_0005u32 as i32, 0x4001_0004] {
        assert!(nt_crash(code) && !signal_crash(code));
    }
    for code in [137, 139, 143, 1] {
        assert!(!nt_crash(code), "{code} 在 Windows 判斷下不是當掉");
    }
    assert_eq!(crate::launch::exit_class::is_crash(0xC000_0409u32 as i32), true);
}

#[cfg(not(windows))]
#[test]
fn _3681_一直被中止_十分鐘內第二次只通知_之後才再接回一次() {
    let mut r = Rig::new();
    let mut flags = Vec::new();
    for k in 0..40u64 {
        let inc = r.round(&alive(), &[(who(), 137)], 1_000 + k * TICK_MS).expect("每輪都有事故");
        flags.push(inc.resume);
    }
    let resumed: Vec<usize> = flags.iter().enumerate().filter(|(_, f)| **f).map(|(i, _)| i).collect();
    assert_eq!(resumed, vec![0, 20], "20 分鐘裡只接回兩次，十分鐘內第二次只通知");
    let calls = r.out.resumes.borrow();
    assert_eq!(calls.len(), 40, "每次都交給接回，由它決定要不要開");
    assert_eq!(calls.iter().filter(|(_, go)| *go).count(), 2);
}

#[test]
fn _3681_無頭機啟動流程要起終端服務監看_電腦版照舊() {
    let headless = crate::settings::src_scan::prod_source(include_str!("../term/headless.rs")).replace("\r\n", "\n");
    let f = headless.split("pub(crate) fn start_headless(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(f.contains("crate::launch::mux_watch::start(terms, work_dir, work_dir, std::sync::Arc::new(file_log))"), "{f}");
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    assert!(lib.contains("launch::mux_watch::start(terms.clone(), &work_dir, &term_data_dir, launch::mux_watch::ui_log_fn(&work_dir))"));
}

#[test]
fn _3681_監看的事故行都交給注入的記錄函式_電腦版與無頭機同一條() {
    let src = crate::settings::src_scan::prod_source(include_str!("../mux_watch.rs")).replace("\r\n", "\n");
    let rec = src.split("    fn record(&self, line: &str) {").nth(1).unwrap().split("\n    }\n").next().unwrap().to_string();
    assert!(rec.contains("(self.log)(line);"), "{rec}");
    let both = src.split("fn note_both(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(both.contains("log(line);"), "{both}");
}

#[test]
fn _7855_終端服務還沒回來_對照表留著舊列_寄來的信繼續留著_真的回來才放掉() {
    let (old, new) = ((100, 20_000_000), (200, 30_000_000));
    let seen = |live| Observed { live, partners: vec!["甲".into()], ..Default::default() };
    let mut w = Watch::default();
    w.tick(&seen(Some(old)), 0);
    w.tick(&seen(None), TICK_MS);
    assert!(w.tick(&seen(None), 2 * TICK_MS).is_some());
    w.tick(&seen(None), 3 * TICK_MS);
    assert_eq!(w.lost, [Member::from("甲")]);
    w.tick(&seen(Some(new)), 4 * TICK_MS);
    assert!(w.lost.is_empty());
}
