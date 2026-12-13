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
        let any_file = std::fs::read_dir(&self.w.projects).into_iter().flatten().flatten().any(|d| d.path().join(format!("{SID}.jsonl")).exists());
        if plan.args[0] == "--session-id" && any_file {
            return Err(format!("Error: Session ID {SID} is already in use."));
        }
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
fn _3870_對話檔存在但是空的_改名移開後走新開() {
    let w = world(true);
    let f = put_transcript(&w, "");
    let d = fake(&w);
    let st = run(vec![aborted(&w)], &d);
    assert_eq!(d.argv.borrow()[0][0], "--session-id");
    assert!(!f.exists(), "原檔名要空出來，Claude 才肯用這個編號新開");
    let kept: Vec<_> = std::fs::read_dir(f.parent().unwrap()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert!(kept[0].starts_with(&format!("{SID}.jsonl.empty-")), "{kept:?}");
    assert_eq!((st.resumed.len(), st.failed.len()), (1, 0), "{st:?}");
}

#[test]
fn _3870_改名移開的檔不會被當成對話() {
    let w = world(true);
    put_transcript(&w, "");
    super::super::resume::move_aside_empty_transcripts(&w.projects, SID, Some(&w.cwd.to_string_lossy())).unwrap();
    assert_eq!(crate::launch::resume::transcript_files(&w.projects, SID, Some(&w.cwd.to_string_lossy())).count(), 0);
    assert!(!crate::launch::resume::has_transcript(&w.projects, SID, Some(&w.cwd.to_string_lossy())));
}

#[test]
fn _3870_有內容的檔與別的編號的空檔都不動() {
    let w = world(true);
    let full = put_transcript(&w, TALKED);
    let other = full.with_file_name("eeeeeeee-3870-4870-8870-eeeeeeeeeeee.jsonl");
    std::fs::write(&other, "").unwrap();
    assert_eq!(super::super::resume::move_aside_empty_transcripts(&w.projects, SID, Some(&w.cwd.to_string_lossy())), Ok(0));
    assert!(full.exists() && other.exists());
    let d = fake(&w);
    run(vec![aborted(&w)], &d);
    assert_eq!(d.argv.borrow()[0][0], "--resume");
    assert!(full.exists() && other.exists());
}

#[cfg(unix)]
#[test]
fn _3870_移不開就記失敗_不丟例外_不開窗() {
    use std::os::unix::fs::PermissionsExt;
    let w = world(true);
    let f = put_transcript(&w, "");
    let dir = f.parent().unwrap().to_path_buf();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    let blocked = std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join("probe")).is_err();
    let d = fake(&w);
    let st = run(vec![aborted(&w)], &d);
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    if !blocked {
        return;
    }
    assert!(d.argv.borrow().is_empty());
    assert!(st.resumed.is_empty() && st.failed.len() == 1 && st.failed[0].reason.contains("移不開"), "{st:?}");
    assert!(f.exists());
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

#[test]
fn _3870_沒有紀錄新開與改名移開空檔_各寫一行記錄_只有編號() {
    let w = world(true);
    put_transcript(&w, "");
    let d = fake(&w);
    let (_, lines) = crate::elog::capture(|| run(vec![aborted(&w)], &d));
    let fresh: Vec<_> = lines.iter().filter(|l| l.contains("還沒有對話紀錄，用同一個編號新開")).collect();
    let aside: Vec<_> = lines.iter().filter(|l| l.contains("空的對話檔已改名移開")).collect();
    assert_eq!((fresh.len(), aside.len()), (1, 1), "{lines:?}");
    assert!(fresh[0].contains(SID) && aside[0].contains(SID), "{lines:?}");
    assert!(!lines.iter().any(|l| l.contains(&*w.cwd.to_string_lossy()) || l.contains("jsonl.empty-")), "不寫路徑：{lines:?}");
}
