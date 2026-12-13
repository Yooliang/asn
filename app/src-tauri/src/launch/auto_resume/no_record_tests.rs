use super::tests::entry;
use super::*;
use crate::launch::config::LaunchConfig;
use crate::launch::profiles::{LaunchMode, Profile};
use std::cell::{Cell, RefCell};

const SID: &str = "cccccccc-3870-4870-8870-cccccccccccc";

struct World {
    _base: tempfile::TempDir,
    cwd: std::path::PathBuf,
    projects: std::path::PathBuf,
    config: LaunchConfig,
}

fn world(allowed: bool) -> World {
    let base = tempfile::tempdir().unwrap();
    let cwd = base.path().join("工作");
    std::fs::create_dir_all(&cwd).unwrap();
    let projects = base.path().join("projects");
    let mut profiles = std::collections::HashMap::new();
    profiles.insert("claude".to_string(), Profile { label: "Claude".into(), command: "claude".into(), args: vec![BYPASS_FLAG.into(), "-n".into(), "{name}".into(), "--remote-control".into(), "{name}".into()], engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    let cwd_allow = if allowed { vec![crate::launch::config::canonical_launch_cwd(&cwd.to_string_lossy()).unwrap()] } else { vec![] };
    World { cwd, projects, config: LaunchConfig { profiles, cwd_allow, max_per_hour: 6 }, _base: base }
}

fn put_transcript(w: &World, text: &str) -> std::path::PathBuf {
    let d = w.projects.join(crate::launch::resume::project_dir_name(&w.cwd.to_string_lossy()));
    std::fs::create_dir_all(&d).unwrap();
    let f = d.join(format!("{SID}.jsonl"));
    std::fs::write(&f, text).unwrap();
    f
}

const TALKED: &str = "{\"type\":\"user\",\"message\":\"hi\",\"cwd\":\"/x\"}\n{\"type\":\"custom-title\",\"customTitle\":\"小乙\",\"sessionId\":\"cccccccc-3870-4870-8870-cccccccccccc\"}\n";

fn aborted(w: &World) -> KnownEntry {
    let mut e = entry("小乙");
    e.facts.session = SID.into();
    e.facts.cwd = w.cwd.to_string_lossy().into_owned();
    e
}

struct Claude<'a> {
    w: &'a World,
    now: Cell<u64>,
    argv: RefCell<Vec<Vec<String>>>,
    live: bool,
}

impl Deps for Claude<'_> {
    fn now(&self) -> u64 {
        self.now.get()
    }
    fn sleep(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
    }
    fn free_bytes(&self) -> Option<u64> {
        Some(8 << 30)
    }
    fn login(&self) -> Login {
        Login::In
    }
    fn live(&self, _: &KnownEntry) -> bool {
        self.live
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        let plan = crate::launch::local::plan_resumed_window(&self.w.config, Some(&self.w.projects), &e.name, &e.facts.cwd, &e.facts.session, &e.facts.perm)?;
        self.argv.borrow_mut().push(plan.args.clone());
        let on_disk = std::fs::read_dir(&self.w.projects).into_iter().flatten().flatten().any(|d| d.path().join(format!("{SID}.jsonl")).metadata().is_ok_and(|m| m.len() > 0));
        if plan.args[0] == "--resume" && !on_disk {
            return Err(format!("No conversation found with session ID: {SID}（結束碼 1）"));
        }
        Ok(())
    }
    fn appeared(&self, _: &KnownEntry) -> bool {
        true
    }
    fn reveal(&self, _: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _: &Status) {}
}

fn fake(w: &World) -> Claude<'_> {
    Claude { w, now: Cell::new(1_000_000), argv: RefCell::new(vec![]), live: false }
}

#[test]
fn _3870_沒有對話紀錄_接回走新開_同一個編號同名同資料夾_算已接回() {
    let w = world(true);
    let d = fake(&w);
    let st = run(vec![aborted(&w)], &d);
    let argv = d.argv.borrow();
    assert_eq!(argv.len(), 1);
    assert_eq!(&argv[0][..2], [ "--session-id".to_string(), SID.to_string() ], "{:?}", argv[0]);
    assert!(!argv[0].iter().any(|a| a == "--resume"), "{:?}", argv[0]);
    assert!(argv[0].windows(2).any(|p| p[0] == "-n" && p[1] == "小乙") && argv[0].windows(2).any(|p| p[0] == "--remote-control" && p[1] == "小乙"), "同名：{:?}", argv[0]);
    assert_eq!((st.resumed.clone(), st.failed.len(), st.total), (vec!["小乙".to_string()], 0, 1), "{st:?}");
}

#[test]
fn _3870_有對話紀錄_照舊_resume() {
    let w = world(true);
    put_transcript(&w, TALKED);
    let d = fake(&w);
    let st = run(vec![aborted(&w)], &d);
    let argv = d.argv.borrow();
    assert_eq!(&argv[0][..2], ["--resume".to_string(), SID.to_string()], "{:?}", argv[0]);
    assert!(!argv[0].iter().any(|a| a == "--session-id"), "{:?}", argv[0]);
    assert_eq!((st.resumed.len(), st.failed.len()), (1, 0), "{st:?}");
}

#[test]
fn _3870_對話檔存在但是空的_當沒有_新開() {
    let w = world(true);
    put_transcript(&w, "");
    let d = fake(&w);
    let st = run(vec![aborted(&w)], &d);
    assert_eq!(d.argv.borrow()[0][0], "--session-id");
    assert_eq!((st.resumed.len(), st.failed.len()), (1, 0), "{st:?}");
}

#[test]
fn _3870_不在允許清單_沒有對話紀錄也不能靠新開繞過() {
    let w = world(false);
    let d = fake(&w);
    let st = run(vec![aborted(&w)], &d);
    assert!(d.argv.borrow().is_empty(), "不組任何開窗參數");
    assert!(st.resumed.is_empty() && st.failed.len() == 1 && st.failed[0].reason.contains("不在允許清單內"), "{st:?}");
}

#[test]
fn _3870_自己關的_開關關掉_同一段對話已有活視窗_行為不變() {
    let w = world(true);
    let e = aborted(&w);
    let none = std::collections::HashSet::new();
    assert!(pick(vec![e.clone()], Some(1), Some(100_000_000), false, false, &none).is_empty(), "開關關掉不接");
    assert!(pick(vec![e.clone()], Some(1), Some(100_000_000), true, true, &none).is_empty(), "自己結束 ASN 不接");
    assert_eq!(pick(vec![e.clone()], Some(1), Some(100_000_000), true, false, &none).len(), 1);
    let mut d = fake(&w);
    d.live = true;
    let st = run(vec![e], &d);
    assert!(d.argv.borrow().is_empty() && st.resumed.is_empty() && st.failed.is_empty() && st.skipped.len() == 1, "已有活視窗不開第二個：{st:?}");
}

pub(super) fn projects_with(cwd: &str, session: &str) -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join(crate::launch::resume::project_dir_name(cwd));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{session}.jsonl")), "{\"type\":\"user\"}\n").ok();
    d
}
