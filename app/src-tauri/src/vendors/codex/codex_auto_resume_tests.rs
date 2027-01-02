use crate::launch::codex_open::stop::Stopped;
use crate::launch::codex_open::succeed::{Asked, Seat};
use super::tests::entry;
use super::*;
use crate::launch::codex_open::desk::{Desk, Look, TEST_MANAGE};
use crate::launch::config::LaunchConfig;
use crate::launch::profiles::{LaunchMode, Profile};
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
use std::sync::Mutex;

fn codex(label: &str) -> KnownEntry {
    let mut e = entry(label);
    e.engine = "codex".into();
    e.facts.perm = vec![];
    e
}

struct On;
impl On {
    fn new(on: bool) -> On {
        TEST_MANAGE.set(Some(on));
        On
    }
}
impl Drop for On {
    fn drop(&mut self) {
        TEST_MANAGE.set(None);
    }
}

struct World {
    now: Cell<u64>,
    login: Login,
    opened: RefCell<Vec<String>>,
    opened_at: RefCell<Vec<u64>>,
}

impl Deps for World {
    fn now(&self) -> u64 { self.now.get() }
    fn sleep(&self, ms: u64) { self.now.set(self.now.get() + ms) }
    fn free_bytes(&self) -> Option<u64> { None }
    fn login(&self) -> Login { self.login }
    fn live(&self, _e: &KnownEntry) -> bool { false }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        self.opened.borrow_mut().push(e.name.clone());
        self.opened_at.borrow_mut().push(self.now.get());
        Ok(())
    }
    fn appeared(&self, _e: &KnownEntry) -> bool { true }
    fn reveal(&self, _e: &KnownEntry) -> bool { false }
    fn report(&self, _s: &Status) {}
}

fn world(login: Login) -> World {
    World { now: Cell::new(1_000_000), login, opened: RefCell::new(vec![]), opened_at: RefCell::new(vec![]) }
}

#[test]
fn _1917_重開機後_codex_也接回_開關沒開就照舊不接() {
    let none = HashSet::new();
    let names = |list: Vec<KnownEntry>| pick(list, Some(1), Some(100_000_000), true, false, &none).into_iter().map(|e| e.name).collect::<Vec<_>>();
    let mut own = codex("自己開的");
    own.facts.asn_opened = false;
    let all = vec![entry("甲"), codex("小寇"), own];
    {
        let _off = On::new(false);
        assert_eq!(names(all.clone()), ["甲"]);
    }
    let _on = On::new(true);
    assert_eq!(names(all), ["甲", "小寇"], "只接 ASN 開的");
    let w = world(Login::In);
    let st = run(vec![entry("甲"), codex("小寇")], &w);
    assert_eq!((st.resumed.as_slice(), st.failed.len()), (["小寇".to_string(), "甲".to_string()].as_slice(), 0));
}

#[test]
fn _1917_claude_沒登入時_codex_不用跟著等() {
    let _on = On::new(true);
    let w = world(Login::Out);
    let st = run(vec![entry("甲"), codex("小寇")], &w);
    assert_eq!(*w.opened.borrow(), ["小寇"]);
    assert_eq!(*w.opened_at.borrow(), [1_000_000], "一開始就開，不是等到 Claude 逾時");
    assert_eq!(st.failed.iter().map(|f| (f.name.as_str(), f.reason.as_str())).collect::<Vec<_>>(), [("甲", NO_LOGIN)]);
}

#[test]
fn _1917_終端服務中斷_codex_照存檔的對話接回_不再列成沒有對話() {
    let _on = On::new(true);
    let e = codex("小寇");
    let members = [Member { id: e.id.clone().unwrap(), label: "小寇".into() }];
    let got = crash_entries(&members, vec![e.clone()], &HashSet::new());
    assert_eq!((got.len(), got[0].engine.as_str(), got[0].facts.session.as_str()), (1, "codex", e.facts.session.as_str()));
}

struct Table {
    look: Option<Look>,
    taken: Option<&'static str>,
    fail: bool,
    opened: Mutex<Vec<(String, String, String)>>,
    held: AtomicBool,
    lets_go: Option<bool>,
    asked: AtomicU32,
}

impl Desk for Table {
    fn recorded(&self, _id: &str) -> bool { true }
    fn opened_ms(&self, _id: &str) -> Option<u64> { self.held.load(SeqCst).then_some(1) }
    fn open_labels(&self, _except: &str) -> Vec<String> { self.taken.iter().map(|t| t.to_string()).collect() }
    fn look(&self, _id: &str) -> Result<Option<Look>, String> { Ok(self.look.clone()) }
    fn rename(&self, _id: &str, _label: &str) -> Result<(), String> { panic!("接回不改名") }
    fn resume(&self, _c: &LaunchConfig, label: &str, cwd: &str, id: &str) -> Result<u32, String> {
        self.opened.lock().unwrap().push((label.into(), cwd.into(), id.into()));
        if self.fail { Err("終端開不起來".into()) } else { Ok(77) }
    }
    fn say(&self, _id: &str, _text: &str) -> Result<(), String> { panic!("接回不送話") }
    fn ask(&self, _id: &str, _who: &str, _text: &str) -> Result<Box<dyn Asked>, String> { panic!("接回不問話") }
    fn start_new(&self, _c: &LaunchConfig, _seat: &Seat, _words: &str, _made: &mut dyn FnMut(&str)) -> Result<(u32, String), String> { panic!("接回不開新對話") }
    fn stop_turn(&self, _os: &dyn crate::launch::switch::Os, _pid: Option<u32>, _id: &str) -> Result<Stopped, String> { panic!("接回不叫停") }
    fn run_slash(&self, _os: &dyn crate::launch::switch::Os, _pid: Option<u32>, _id: &str, _order: &crate::launch::codex_open::slash::Order, _idle_ms: u64, _sent: &mut dyn FnMut()) -> Result<String, String> { panic!("接回不送指令") }
    fn hold_mail(&self, _id: &str, _hold: bool) { panic!("接回不扣信") }
    fn open_talks(&self) -> Vec<crate::bridge::engines::codex_ops::OpenTalk> { panic!("接回不用認視窗") }
    fn release(&self, _id: &str) {
        self.asked.fetch_add(1, SeqCst);
        self.held.store(!self.lets_go.expect("接回不關視窗"), SeqCst);
    }
}

fn table(cwd: &Path) -> Table {
    Table { look: Some(Look { cwd: cwd.to_string_lossy().into(), model: None, effort: None, started_ms: None, status: "idle", rollout: None }), taken: None, fail: false, opened: Mutex::new(vec![]), held: AtomicBool::new(false), lets_go: None, asked: AtomicU32::new(0) }
}

fn config(allow: &Path) -> LaunchConfig {
    let p = Profile { label: String::new(), command: "codex".into(), args: vec![], engine: "codex".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() };
    LaunchConfig { profiles: [("codex".to_string(), p)].into_iter().collect(), cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&allow.to_string_lossy()).unwrap()], max_per_hour: 6 }
}

#[test]
fn _1917_接回_codex_用原本的名字_資料夾和同一段對話() {
    let d = tempfile::tempdir().unwrap();
    let (e, t) = (codex("接回用的小寇"), table(d.path()));
    assert_eq!(super::codex::open(&config(d.path()), &e, &t), Ok(77));
    let got = t.opened.lock().unwrap().clone();
    assert_eq!((got.len(), got[0].0.as_str(), got[0].2.as_str()), (1, "接回用的小寇", e.facts.session.as_str()));
    assert_eq!(super::codex::open(&config(d.path()), &e, &t), Err(crate::launch::opening::BUSY.to_string()), "剛開過、還沒上線：不開第二個");
    release_for(&e);
}

#[test]
fn _1917_接回_codex_接不了的各講原因_而且不佔著登記() {
    let (d, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let e = codex("接不回的小寇");
    let why = |c: &LaunchConfig, t: Table| {
        let r = super::codex::open(c, &e, &t).unwrap_err();
        assert!(crate::launch::opening::claim(&e.facts.session, crate::launch::opening::Opener::of(e.id.as_ref())), "{r}");
        release_for(&e);
        r
    };
    let ok = config(d.path());
    assert!(why(&ok, Table { look: None, ..table(d.path()) }).contains("對話紀錄"));
    assert!(why(&ok, table(&d.path().join("不見了"))).contains("已經不存在"));
    assert!(why(&config(other.path()), table(d.path())).contains("清單"));
    assert!(why(&ok, Table { taken: Some("接不回的小寇"), ..table(d.path()) }).contains("同名"));
    assert!(why(&ok, Table { fail: true, ..table(d.path()) }).contains("終端開不起來"));
    let mut none = config(d.path());
    none.profiles.clear();
    assert!(why(&none, table(d.path())).contains("沒有可用的 Codex"));
}

#[test]
fn _9173_視窗關了_背景服務還佔著對話_先請它放開再接回() {
    let ask = |open: bool, lets_go, window: bool| {
        let d = Table { held: open.into(), lets_go: Some(lets_go), ..table(Path::new("/w")) };
        (super::codex::in_a_window(&d, "s", &|| window, &|_| {}), d.asked.load(SeqCst))
    };
    assert_eq!(ask(true, true, false), (false, 1), "放開了就照常接回");
    assert_eq!(ask(true, false, false), (true, 1), "放不開就不另開一個");
    assert_eq!(ask(true, true, true), (true, 0), "視窗還開著：不動它");
    assert_eq!(ask(false, true, false), (false, 0));
}

#[test]
fn _9173_重開機後的接回_也先請背景服務放開() {
    let me = crate::settings::src_scan::prod_source(include_str!("../../launch/auto_resume.rs"));
    let live = me.split("impl Deps for RealDeps").nth(1).unwrap().split("fn live(").nth(1).unwrap().split("fn ").next().unwrap();
    assert!(live.contains("codex::live(e)"), "{live}");
}
