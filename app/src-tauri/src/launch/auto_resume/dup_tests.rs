use super::tests::{entry, twin};
use super::*;
use crate::bridge::known::{test_id, Known, WindowFacts, KNOWN_FILE};
use crate::launch::opening::{self, Opener, Opening};
use crate::launch::switch::{Os, Proc};
use serde_json::json;
use std::collections::HashSet;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

fn session_of(tag: &str) -> String {
    let h = tag.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    format!("{:08x}-3681-4a2b-8c3d-{:012x}", h >> 32, h & 0xffff_ffff_ffff)
}

fn partner(tag: &str) -> KnownEntry {
    let mut e = entry(tag);
    e.facts.session = session_of(tag);
    e
}

fn shared_label(tag: &str, label: &str) -> KnownEntry {
    let mut e = twin(tag, label);
    e.facts.session = session_of(tag);
    e
}

struct World {
    procs: Mutex<Vec<(u32, String)>>,
    sessions: Mutex<Vec<Value>>,
    opened: Mutex<Vec<String>>,
    next_pid: AtomicU32,
    clock: AtomicU64,
    writes_session: bool,
    hold_ms: u64,
    inflight: AtomicUsize,
    peak: AtomicUsize,
}

impl World {
    fn new(writes_session: bool, hold_ms: u64) -> World {
        World { procs: Mutex::new(vec![]), sessions: Mutex::new(vec![]), opened: Mutex::new(vec![]), next_pid: AtomicU32::new(5000), clock: AtomicU64::new(1_000_000), writes_session, hold_ms, inflight: AtomicUsize::new(0), peak: AtomicUsize::new(0) }
    }

    fn window(&self, pid: u32, title: &str, session: &str, alive: bool) {
        self.sessions.lock().unwrap().push(json!({ "pid": pid, "sessionId": session, "name": title, "kind": "interactive" }));
        if alive {
            self.procs.lock().unwrap().push((pid, format!("claude --resume {session} -n {title}")));
        }
    }

    fn starting_only(&self, pid: u32, session: &str) {
        self.procs.lock().unwrap().push((pid, format!("claude --resume {session}")));
    }

    fn opened(&self) -> Vec<String> {
        self.opened.lock().unwrap().clone()
    }

    fn live_windows(&self) -> Vec<(String, Option<String>)> {
        let table = self.processes();
        self.sessions
            .lock()
            .unwrap()
            .iter()
            .filter(|s| s["pid"].as_u64().is_some_and(|p| table.iter().any(|t| u64::from(t.pid) == p)))
            .map(|s| (s["name"].as_str().unwrap_or("").to_string(), s["sessionId"].as_str().map(str::to_string)))
            .collect()
    }
}

impl Os for World {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.procs.lock().unwrap().iter().find(|(p, _)| *p == pid).map(|(_, c)| c.clone())
    }
    fn processes(&self) -> Vec<Proc> {
        self.procs.lock().unwrap().iter().map(|(p, _)| Proc { pid: *p, ppid: 1, name: "claude".into() }).collect()
    }
    fn alive(&self, pid: u32) -> bool {
        self.procs.lock().unwrap().iter().any(|(p, _)| *p == pid)
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}

impl Deps for World {
    fn now(&self) -> u64 {
        self.clock.load(Ordering::SeqCst)
    }
    fn sleep(&self, ms: u64) {
        self.clock.fetch_add(ms, Ordering::SeqCst);
    }
    fn free_bytes(&self) -> Option<u64> {
        Some(8 * 1024 * 1024 * 1024)
    }
    fn login(&self) -> Login {
        Login::In
    }
    fn live(&self, e: &KnownEntry) -> bool {
        let sessions = self.sessions.lock().unwrap().clone();
        already_live(self, &sessions, &e.facts.session)
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        crate::launch::resume_name::ensure_name_free(&self.live_windows(), &e.name, &e.facts.session)?;
        if !opening::claim(&e.facts.session, Opener::of(e.id.as_ref())) {
            return Err(opening::BUSY.to_string());
        }
        let now = self.inflight.fetch_add(1, Ordering::SeqCst) + 1;
        self.peak.fetch_max(now, Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(self.hold_ms));
        let pid = self.next_pid.fetch_add(1, Ordering::SeqCst);
        if self.writes_session {
            self.window(pid, &e.name, &e.facts.session, true);
        } else {
            self.starting_only(pid, &e.facts.session);
        }
        self.opened.lock().unwrap().push(e.name.clone());
        self.inflight.fetch_sub(1, Ordering::SeqCst);
        Ok(())
    }
    fn appeared(&self, e: &KnownEntry) -> bool {
        let live: Vec<String> = self.live_windows().into_iter().filter_map(|(_, s)| s).collect();
        appeared_in(&live, &e.facts.session)
    }
    fn unclaim(&self, e: &KnownEntry) {
        release_for(e);
    }
    fn still_starting(&self, e: &KnownEntry) -> bool {
        crate::launch::live_process::os_resumes(self, &e.facts.session)
    }
    fn reveal(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _s: &Status) {}
}

fn finish(entries: &[KnownEntry]) {
    for e in entries {
        release_for(e);
    }
}

fn reasons(st: &Status) -> Vec<&str> {
    st.skipped.iter().map(|s| s.reason.as_str()).collect()
}

#[test]
fn _3681_視窗還活著_接回不開第二個_只有命令列看得到的剛開視窗也擋() {
    let (a, b) = (partner("防重甲"), partner("防重乙"));
    let w = World::new(true, 0);
    w.window(4101, &a.name, &a.facts.session, true);
    w.starting_only(4102, &b.facts.session);
    let st = run(vec![a.clone(), b.clone()], &w);
    assert!(w.opened().is_empty(), "兩位都已經開著，一個都不能再開：{:?}", w.opened());
    assert_eq!((st.total, st.failed.len(), st.resumed.len()), (0, 0, 0), "{st:?}");
    assert_eq!(reasons(&st), [SKIP_OPEN, SKIP_OPEN]);
    finish(&[a, b]);
}

#[test]
fn _3681_視窗死了_只開一個_再接回一次不再開() {
    let a = partner("死窗甲");
    let w = World::new(true, 0);
    w.window(4201, &a.name, &a.facts.session, false);
    let st = run(vec![a.clone()], &w);
    assert_eq!(w.opened(), [a.name.clone()], "舊視窗已經死了：只開一個");
    assert_eq!(st.resumed, [a.name.clone()]);
    let again = run(vec![a.clone()], &w);
    assert_eq!(w.opened().len(), 1, "第二次接回看到新視窗活著，不開第三個");
    assert_eq!(reasons(&again), [SKIP_OPEN]);
    finish(&[a]);
}

#[test]
fn _3681_名冊有代號沒有對話編號_不開窗_白話列進沒接回() {
    let a = partner("無編號甲");
    let mut blank = a.clone();
    blank.facts.session = String::new();
    let w = World::new(true, 0);
    let st = run(vec![blank.clone()], &w);
    assert!(w.opened().is_empty());
    assert_eq!(st.failed, [Failed { name: blank.name.clone(), reason: NO_SESSION.to_string() }]);
    let from_crash = crash_entries(&[Member { id: test_id("無編號乙"), label: "無編號乙".into() }], vec![], &HashSet::new());
    let st = run(from_crash, &w);
    assert!(w.opened().is_empty(), "監看名單有、存檔沒記到的夥伴也不開");
    assert_eq!(st.failed[0].reason, NO_SESSION);
    assert!(opening::claim("", &test_id("無編號甲")), "沒開窗就不能留下登記");
    opening::release("", &test_id("無編號甲"));
}

#[test]
fn _3681_兩條接回同時進來_同一把鎖_一次只跑一條_只開一個() {
    let a = partner("同時甲");
    let w = World::new(true, 80);
    let sts: Vec<Status> = std::thread::scope(|s| {
        let hs: Vec<_> = (0..2)
            .map(|_| {
                s.spawn(|| {
                    let _one = resume_lock();
                    run(vec![a.clone()], &w)
                })
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    assert_eq!(w.opened(), [a.name.clone()], "同一位只開一個");
    assert_eq!(w.peak.load(Ordering::SeqCst), 1, "同一時間只有一條接回在開窗");
    assert_eq!(sts.iter().map(|s| s.resumed.len()).sum::<usize>(), 1);
    let skipped: Vec<&str> = sts.iter().flat_map(|s| reasons(s)).collect();
    assert_eq!(skipped, [SKIP_OPEN], "後到的等前一條做完，看到已經開著才跳過；沒等鎖就會是「正在由別的地方開」");
    finish(&[a]);
}

#[test]
fn _3681_沒有鎖也不會開出兩個_第二條被正在開的登記擋下() {
    let a = partner("無鎖甲");
    let w = World::new(true, 80);
    let sts: Vec<Status> = std::thread::scope(|s| {
        let hs: Vec<_> = (0..2).map(|_| s.spawn(|| run(vec![a.clone()], &w))).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    assert_eq!(w.opened(), [a.name.clone()], "鎖是第一道、登記是第二道，各自都要擋得住");
    assert!(sts.iter().all(|s| s.failed.is_empty()), "後到的不算失敗：{sts:?}");
    assert_eq!(sts.iter().map(|s| s.skipped.len()).sum::<usize>(), 1);
    finish(&[a]);
}

#[test]
fn _3681_接回進行中本人又按喚醒_登記期內不重複() {
    let a = partner("喚醒甲");
    let id = a.id.clone().unwrap();
    let w = World::new(false, 0);
    let st = run(vec![a.clone()], &w);
    assert_eq!(w.opened(), [a.name.clone()]);
    assert_eq!(st.resumed.len(), 0, "視窗還沒寫出 session 檔：還沒算上線");
    assert!(!opening::claim(&a.facts.session, &id), "喚醒用代號登記：同一位被擋");
    assert!(!opening::claim("另一段對話", &id), "同一位換了對話編號也被擋");
    assert!(!opening::claim(&a.facts.session, Opener::SessionOnly), "舊列只靠對話編號也被擋");
    finish(&[a]);
}

#[test]
fn _3681_本人先按喚醒_接回遇到登記_不重開也不算失敗() {
    let a = partner("先喚醒甲");
    let id = a.id.clone().unwrap();
    let w = World::new(true, 0);
    assert!(opening::claim(&a.facts.session, &id), "喚醒先登記");
    let st = run(vec![a.clone()], &w);
    assert!(w.opened().is_empty());
    assert_eq!((st.failed.len(), st.total), (0, 0), "{st:?}");
    assert_eq!(reasons(&st), [SKIP_OPENING]);
    opening::release(&a.facts.session, &id);
    let st = run(vec![a.clone()], &w);
    assert_eq!(w.opened(), [a.name.clone()], "喚醒收尾解除登記後，接回照常能開");
    assert_eq!(st.resumed.len(), 1);
    finish(&[a]);
}

#[test]
fn _3681_兩條路登記用同一組鍵_代號對代號_舊列對代號都互擋() {
    let a = partner("鍵甲");
    let id = a.id.clone().unwrap();
    assert_eq!(Opener::of(a.id.as_ref()), Opener::from(&id));
    let mut o = Opening::default();
    assert!(o.claim(&a.facts.session, Opener::of(a.id.as_ref()), 1));
    assert!(!o.claim(&a.facts.session, &id, 2), "接回登記過，喚醒被擋");
    assert!(!o.claim("別段", &id, 2), "同一位換對話編號也被擋");
    o.release(&a.facts.session, Opener::of(a.id.as_ref()));
    assert!(o.claim(&a.facts.session, &id, 3), "喚醒登記過");
    assert!(!o.claim(&a.facts.session, Opener::SessionOnly, 4), "沒有代號的舊列照對話編號被擋");
}

#[test]
fn _3681_同名不同編號_現有的夥伴不被換掉_也不留登記() {
    let (mine, other) = (shared_label("同名一", "共用名字"), shared_label("同名二", "共用名字"));
    let w = World::new(true, 0);
    w.window(4301, &mine.name, &mine.facts.session, true);
    let st = run(vec![other.clone()], &w);
    assert!(w.opened().is_empty(), "名字被另一段對話的活視窗占著：不開");
    assert_eq!(st.failed.len(), 1);
    assert!(st.failed[0].reason.starts_with("開不起來：已經有另一個視窗叫「共用名字」"), "{}", st.failed[0].reason);
    assert_eq!(w.live_windows(), [("共用名字".to_string(), Some(mine.facts.session.clone()))], "原本那一位完全沒動");
    assert!(opening::claim(&other.facts.session, Opener::of(other.id.as_ref())), "擋在登記之前：不留半套登記");
    finish(&[mine, other]);
}

fn saved_known(rows: &[(&str, &str, u64)], archived: &[&str]) -> (tempfile::TempDir, Known) {
    let dir = tempfile::tempdir().unwrap();
    let mut k = Known::default();
    for (name, sid, at) in rows {
        k.touch(&test_id(name), name, "claude", *at);
        k.set_facts(&test_id(name), WindowFacts { session: sid.to_string(), cwd: "/tmp/w".into(), asn_opened: true, perm: vec![], hidden: false });
    }
    k.set_archived(archived.iter().map(|n| test_id(n)).collect());
    let file = dir.path().join(KNOWN_FILE);
    k.save_if_dirty(&file, 9_000).unwrap();
    (dir, Known::load(&file, 9_000))
}

const OLD_BOOT: Option<u64> = Some(1);
const NEW_BOOT: Option<u64> = Some(100_000_000);

#[test]
fn _3681_封存的夥伴_開機接回與服務中斷接回都不開_存檔還留著那一列也一樣() {
    let rows = [("封存一", session_of("封存一"), 100), ("封存二", session_of("封存二"), 100), ("封存三", session_of("封存三"), 100)];
    let rows: Vec<(&str, &str, u64)> = rows.iter().map(|(n, s, t)| (*n, s.as_str(), *t)).collect();
    let (_d, known) = saved_known(&rows, &[]);
    let archived: HashSet<PartnerId> = [test_id("封存二")].into_iter().collect();
    let boot = pick(known.entries(), OLD_BOOT, NEW_BOOT, true, false, &archived);
    let mut names: Vec<&str> = boot.iter().map(|e| e.name.as_str()).collect();
    names.sort();
    assert_eq!(names, ["封存一", "封存三"]);
    let members: Vec<Member> = ["封存一", "封存二", "封存三"].iter().map(|n| Member { id: test_id(n), label: n.to_string() }).collect();
    let crash = crash_entries(&members, known.entries(), &archived);
    assert_eq!(crash.len(), 2);
    assert!(crash.iter().all(|e| e.id != Some(test_id("封存二"))));
    assert_eq!(archived_skips(&members, &archived).iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["封存二"]);
    let w = World::new(true, 0);
    let st = run(crash.clone(), &w);
    assert_eq!(st.resumed.len(), 2);
    assert!(!w.opened().contains(&"封存二".to_string()));
    finish(&crash);
}

#[test]
fn _3681_存檔記了封存_讀回來就不在接回名單裡() {
    let (_d, known) = saved_known(&[("封存四", &session_of("封存四"), 100), ("在線五", &session_of("在線五"), 100)], &["封存四"]);
    let names: Vec<String> = pick(known.entries(), OLD_BOOT, NEW_BOOT, true, false, &known.archived_ids()).into_iter().map(|e| e.name).collect();
    assert_eq!(names, ["在線五"]);
}

#[test]
fn _3681_存檔同一段對話兩列_只接最新一列_兩條路各開一次() {
    let shared = session_of("共對話");
    let (_d, known) = saved_known(&[("舊名字", &shared, 100), ("新名字", &shared, 200)], &[]);
    let boot = pick(known.entries(), OLD_BOOT, NEW_BOOT, true, false, &known.archived_ids());
    assert_eq!(boot.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新名字"]);
    let members: Vec<Member> = ["舊名字", "新名字"].iter().map(|n| Member { id: test_id(n), label: n.to_string() }).collect();
    let crash = crash_entries(&members, known.entries(), &known.archived_ids());
    assert_eq!(crash.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["新名字"]);
    let w = World::new(true, 0);
    run(crash.clone(), &w);
    assert_eq!(w.opened(), ["新名字"]);
    finish(&crash);
}

#[test]
fn _3681_舊列沒有代號_同一段對話兩列_開一次() {
    let (mut a, mut b) = (partner("舊列一"), partner("舊列二"));
    let shared = session_of("舊列共用");
    for (e, at) in [(&mut a, 100), (&mut b, 200)] {
        e.id = None;
        e.facts.session = shared.clone();
        e.seen = at;
    }
    let w = World::new(true, 0);
    let st = run(vec![a.clone(), b.clone()], &w);
    assert_eq!(w.opened().len(), 1, "兩列指同一段對話：只開一個，另一列看到已經開著或正在開");
    assert_eq!(st.failed.len(), 0, "{st:?}");
    assert_eq!(st.resumed.len() + st.skipped.len(), 2);
    release_for(&a);
}
