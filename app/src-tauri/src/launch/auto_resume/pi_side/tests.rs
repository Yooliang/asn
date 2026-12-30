use super::super::super::profiles::{LaunchMode, Profile};
use super::super::super::switch::Proc;
use super::super::codex::without_login_first;
use super::super::tests::entry;
use super::*;
use serde_json::json;
use std::cell::RefCell;

const SID: &str = "01a19067-d6cf-72d2-8995-c9e714ffa73b";
const NOW: u64 = 1_800_000_000_000;

struct Quiet;

impl Os for Quiet {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<Proc> {
        Vec::new()
    }
    fn alive(&self, _pid: u32) -> bool {
        false
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}

struct Awake {
    pid: u32,
}

impl Os for Awake {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        Some("pi                    ".into())
    }
    fn processes(&self) -> Vec<Proc> {
        vec![Proc { pid: self.pid, ppid: 1, name: "node".into() }]
    }
    fn alive(&self, pid: u32) -> bool {
        pid == self.pid
    }
    fn started_ms(&self, _pid: u32) -> Option<u64> {
        Some(NOW - 1)
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}

struct Rig {
    dir: tempfile::TempDir,
    work: PathBuf,
    config: LaunchConfig,
    claude: Box<dyn Fn() -> Seen>,
}

fn rig() -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    let work = work.canonicalize().unwrap();
    let mut profiles = std::collections::HashMap::new();
    profiles.insert(PI.to_string(), Profile { label: PI.into(), command: PI.into(), args: vec![], engine: PI.into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    let config = LaunchConfig { profiles: profiles.into_iter().collect(), cwd_allow: vec![work.clone()], max_per_hour: 1 };
    Rig { dir, work, config, claude: Box::new(Vec::new) }
}

impl Rig {
    fn agent_dir(&self) -> PathBuf {
        self.dir.path().join("agent")
    }
    fn talked(&self, sid: &str) -> String {
        let d = self.agent_dir().join("sessions").join("--work--");
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join(format!("2026-12-27T01-00-00-000Z_{sid}.jsonl"));
        std::fs::write(&f, format!("{}\n", json!({ "type": "session", "id": sid, "cwd": self.work.to_string_lossy() }))).unwrap();
        f.to_string_lossy().into_owned()
    }
    fn pi<'a>(&'a self, open: &'a OpenFn<'a>, parked: &'a dyn Fn() -> bool) -> Pi<'a> {
        Pi { os: &Quiet, home: self.dir.path().to_path_buf(), agent_dir: self.agent_dir(), open, parked, claude: &self.claude }
    }
    fn launch(&self, e: &KnownEntry, open: &OpenFn<'_>, parked: &dyn Fn() -> bool) -> Result<Option<u32>, String> {
        self.pi(open, parked).launch(&self.config, e, NOW)
    }
}

fn pi_entry(shown: &str, sid: &str) -> KnownEntry {
    let mut e = entry(shown);
    e.engine = PI.into();
    e.facts.session = sid.into();
    e
}

fn sid_of(tail: &str) -> String {
    format!("{}{tail}", &SID[..SID.len() - tail.len()])
}

#[test]
fn _7863_接回用原本那段對話_原本的名字與資料夾_原本隱藏的照樣隱藏() {
    let r = rig();
    let sid = sid_of("a01");
    let file = r.talked(&sid);
    let got = RefCell::new(Vec::new());
    let mut e = pi_entry("接回甲", &sid);
    e.facts.hidden = true;
    let pid = r.launch(&e, &|_, name, cwd, session, hidden| {
        got.borrow_mut().push((name.to_string(), cwd.to_string(), session.to_string(), hidden));
        Ok(42)
    }, &|| false);
    assert_eq!(pid, Ok(Some(42)));
    assert_eq!(*got.borrow(), [("接回甲".to_string(), r.work.to_string_lossy().into_owned(), file, true)]);
    super::super::release_for(&e);
}

#[test]
fn _7863_別條路正在開同一位_不開第二個() {
    let r = rig();
    let sid = sid_of("a02");
    r.talked(&sid);
    let e = pi_entry("接回乙", &sid);
    assert!(opening::claim(&sid, Opener::of(e.id.as_ref())));
    let got = r.launch(&e, &|_, _, _, _, _| panic!("不能開"), &|| false);
    assert_eq!(got, Err(opening::BUSY.to_string()));
    super::super::release_for(&e);
}

#[test]
fn _7863_開失敗解除登記讓本人喚醒_逾時等背景接回的留著登記() {
    let r = rig();
    let sid = sid_of("a03");
    r.talked(&sid);
    let e = pi_entry("接回丙", &sid);
    assert_eq!(r.launch(&e, &|_, _, _, _, _| Err("開不起來".into()), &|| false), Err("開不起來".to_string()));
    assert!(opening::claim(&sid, Opener::of(e.id.as_ref())), "失敗要解除登記");
    super::super::release_for(&e);
    assert_eq!(r.launch(&e, &|_, _, _, _, _| Err("逾時".into()), &|| true), Ok(None), "窗格交給背景接回，不算失敗");
    assert!(!opening::claim(&sid, Opener::of(e.id.as_ref())), "還在開，登記要留著");
    super::super::release_for(&e);
}

#[test]
fn _7863_接不回的講得出原因_而且不開視窗() {
    let r = rig();
    let never = |_: &LaunchConfig, _: &str, _: &str, _: &str, _: bool| -> Result<u32, String> { panic!("不能開") };
    let no = || false;
    let sid = sid_of("a04");
    let e = pi_entry("接回丁", &sid);
    assert_eq!(r.launch(&e, &never, &no), Err(pi_session::no_agent_dir().into()));
    r.talked(&sid_of("a05"));
    assert_eq!(r.launch(&e, &never, &no), Err(pi_session::never_talked().into()));
    r.talked(&sid);
    let mut outside = rig();
    outside.config.cwd_allow.clear();
    outside.talked(&sid);
    assert!(outside.launch(&e, &never, &no).is_err(), "資料夾不在允許清單");
    let mut bare = rig();
    bare.config.profiles.clear();
    bare.talked(&sid);
    assert_eq!(bare.launch(&e, &never, &no), Err(i18n::text(LANG, "pi.resume_no_profile", &[])));
    std::fs::remove_dir_all(&r.work).unwrap();
    assert_eq!(r.launch(&e, &never, &no), Err(i18n::text(LANG, "pi.resume_no_folder", &[])));
}

#[test]
fn _7863_不用登入_claude_的排前面_其餘順序不動() {
    let mut codex = entry("戊");
    codex.engine = crate::bridge::engines::codex::ENGINE_ID.into();
    let list = without_login_first(vec![entry("甲"), pi_entry("乙", SID), entry("丙"), pi_entry("丁", SID), codex]);
    assert_eq!(list.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["乙", "丁", "戊", "甲", "丙"]);
}

#[test]
fn _7863_超過一次能接的位數時_排在後面的_pi_不擠掉前面的() {
    let mut list: Vec<KnownEntry> = (0..super::super::MAX_ENTRIES).map(|i| entry(&format!("甲{i}"))).collect();
    list.push(pi_entry("乙", SID));
    assert_eq!(without_login_first(list).last().unwrap().name, "乙");
}

#[test]
fn _7863_名字已經被別段對話用走_不開第二個同名的_也不留登記() {
    let never = |_: &LaunchConfig, _: &str, _: &str, _: &str, _: bool| -> Result<u32, String> { panic!("不能開") };
    let sid = sid_of("a06");
    let e = pi_entry("小皮", &sid);
    let mut by_claude = rig();
    by_claude.claude = Box::new(|| vec![("小皮".into(), Some("別段對話".into()))]);
    by_claude.talked(&sid);
    let by_pi = rig();
    by_pi.talked(&sid);
    let dir = crate::bridge::engines::pi::windows_dir(by_pi.dir.path());
    std::fs::create_dir_all(&dir).unwrap();
    let other = sid_of("a07");
    std::fs::write(dir.join(format!("{other}.json")), json!({ "v": 1, "engine": "pi", "ext": 5, "sessionId": other, "name": "小皮", "pid": 7, "cwd": "D:/g", "state": "idle", "at": NOW }).to_string()).unwrap();
    let busy = Awake { pid: 7 };
    let mut pi = by_pi.pi(&never, &|| false);
    pi.os = &busy;
    for got in [by_claude.launch(&e, &never, &|| false), pi.launch(&by_pi.config, &e, NOW)] {
        assert!(got.unwrap_err().contains("已經有另一個視窗叫「小皮」"));
    }
    assert!(opening::claim(&sid, Opener::of(e.id.as_ref())), "沒開就不能留登記");
    super::super::release_for(&e);
}

#[test]
fn _7863_linux_的_pi_會改掉自己的命令列_照開出來的程序看還在不在() {
    let r = rig();
    let sid = sid_of("a08");
    r.talked(&sid);
    let e = pi_entry("接回戊", &sid);
    let busy = Awake { pid: 7 };
    let none = |_: &LaunchConfig, _: &str, _: &str, _: &str, _: bool| -> Result<u32, String> { panic!("不會開") };
    let mut pi = r.pi(&none, &|| false);
    pi.os = &busy;
    assert_eq!((pi.starting(&e, Some(7)), pi.starting(&e, Some(8)), pi.starting(&e, None)), (true, false, false));
}
