use super::*;
use crate::bridge::engines::{EngineSet, EventTx, PidBook};
use crate::launch::term_port::{TermListed, TermPort, ViewMeta};
use crate::launch::typing::samples::{boxed, generating, idle};
use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::UnboundedReceiver;

#[derive(PartialEq, Eq, Hash)]
struct Seat(String);

fn seat(id: &str) -> Seat {
    Seat(id.into())
}

fn who(n: u8) -> PartnerId {
    format!("p_{n:020}").parse().unwrap()
}

pub(crate) fn run_step(engine: &TypedEngine) {
    engine.0.step();
}

#[derive(Default)]
pub(crate) struct Terminals {
    pids: Mutex<Vec<(String, u32)>>,
    rows: Mutex<Vec<(Seat, String, PartnerId)>>,
    screens: Mutex<HashMap<Seat, Vec<String>>>,
    sent: Mutex<Vec<(String, String)>>,
    crash_next_read: AtomicBool,
    hold_next_read: Mutex<Option<(Sender<()>, Receiver<()>)>>,
}

impl Terminals {
    pub(crate) fn open(&self, id: &str, shown: &str, partner: u8) {
        self.rows.lock().unwrap().push((seat(id), shown.into(), who(partner)));
        self.show(id, &[idle()]);
    }

    pub(crate) fn runs(&self, id: &str, pid: u32) {
        self.pids.lock().unwrap().push((id.into(), pid));
    }

    pub(crate) fn noted(&self, partner: &PartnerId) {
        for row in self.rows.lock().unwrap().iter_mut() {
            row.2 = partner.clone();
        }
    }

    pub(crate) fn end(&self, id: &str) {
        self.rows.lock().unwrap().retain(|(row, ..)| *row != seat(id));
    }

    pub(crate) fn show(&self, id: &str, screens: &[String]) {
        self.screens.lock().unwrap().insert(seat(id), screens.to_vec());
    }

    pub(crate) fn accepts(&self, id: &str, text: &str) {
        self.show(id, &[idle(), holding(text), idle()]);
    }

    pub(crate) fn sent(&self) -> Vec<(String, String)> {
        std::mem::take(&mut self.sent.lock().unwrap())
    }
}

impl TermPort for Terminals {
    fn term_id_of(&self, _title: &str) -> Result<String, String> {
        Err("用不到".into())
    }
    fn list(&self) -> Vec<TermListed> {
        Vec::new()
    }
    fn text(&self, id: &str) -> Result<String, String> {
        assert!(!self.crash_next_read.swap(false, Ordering::SeqCst), "讀畫面時當掉");
        let held = self.hold_next_read.lock().unwrap().take();
        if let Some((entered, release)) = held {
            entered.send(()).unwrap();
            release.recv_timeout(Duration::from_secs(10)).unwrap();
        }
        let mut screens = self.screens.lock().unwrap();
        let queue = screens.get_mut(&seat(id)).ok_or("讀不到畫面")?;
        Ok(if queue.len() > 1 { queue.remove(0) } else { queue[0].clone() })
    }
    fn meta(&self, _id: &str, _max_age: Duration) -> Result<ViewMeta, String> {
        Err("用不到".into())
    }
    fn send(&self, id: &str, data: &str, _paste: bool) -> Result<(), String> {
        self.sent.lock().unwrap().push((id.into(), data.into()));
        Ok(())
    }
    fn stop(&self, _id: &str) -> Result<(), String> {
        Ok(())
    }
}

impl AgentTerms for Terminals {
    fn agent_pids(&self, profile: &str) -> Vec<(String, u32)> {
        assert_eq!(profile, "agy");
        self.pids.lock().unwrap().clone()
    }
    fn agent_terms(&self, profile: &str) -> Vec<AgentTerm> {
        assert_eq!(profile, "agy");
        let rows = self.rows.lock().unwrap();
        rows.iter().map(|(id, shown, partner)| AgentTerm { id: id.0.clone(), name: shown.clone(), cwd: "D:/x".into(), partner_id: Some(partner.clone()), started_ms: Some(7) }).collect()
    }
}

struct Rig {
    dir: tempfile::TempDir,
    terms: Arc<Terminals>,
    now: Arc<AtomicU64>,
    engine: TypedEngine,
    events: UnboundedReceiver<EngineEvent>,
}

pub(crate) fn engine_in(dir: &std::path::Path,terms: &Arc<Terminals>, now: &Arc<AtomicU64>, events: EventTx) -> TypedEngine {
    let at = dir.to_path_buf();
    let ctx = EngineCtx { log: Arc::new(|_| {}), work_dir: at.clone(), home: at.clone(), agents_file: at.join("a.json"), env: Arc::new(vec![]), events, notify: Arc::new(|_| {}), pids: PidBook::new(&at), data_dir: None, handoff_dir: None };
    let clock = now.clone();
    TypedEngine::new(ctx, AGY, terms.clone(), Arc::new(move || clock.load(Ordering::SeqCst)), Arc::new(|| {}))
}

impl Rig {
    fn new() -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let terms = Arc::new(Terminals::default());
        terms.open("t1", "小明", 1);
        let now = Arc::new(AtomicU64::new(1_000));
        let (tx, events) = tokio::sync::mpsc::unbounded_channel();
        let engine = engine_in(dir.path(), &terms, &now, tx);
        Rig { dir, terms, now, engine, events }
    }

    fn mail(&self, id: &str, partner: u8, text: &str) -> Result<(), String> {
        self.engine.deliver_at(&who(partner), id, "小明", text)
    }

    fn step(&mut self) -> Vec<EngineEvent> {
        self.engine.0.step();
        std::iter::from_fn(|| self.events.try_recv().ok()).collect()
    }

    fn wait(&self, ms: u64) {
        self.now.fetch_add(ms, Ordering::SeqCst);
    }

    fn poll_until_event(&mut self) -> EngineEvent {
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            self.engine.poll();
            match self.events.try_recv() {
                Ok(event) => return event,
                Err(e) => assert!(Instant::now() < until, "{e}"),
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

fn holding(text: &str) -> String {
    boxed("", &format!("> {text}"), "")
}

fn typed(term: &str, text: &str) -> Vec<(String, String)> {
    vec![(term.into(), text.into()), (term.into(), "\r".into())]
}

fn sent(id: &str) -> EngineEvent {
    EngineEvent::Sent(id.into())
}

#[test]
fn _8955_忙碌時排著不打_閒了才打_確認送出才回報() {
    let mut rig = Rig::new();
    rig.terms.show("t1", &[generating()]);
    rig.mail("m1", 1, "嗨").unwrap();
    assert_eq!(rig.step(), []);
    assert_eq!(rig.terms.sent(), []);
    rig.terms.accepts("t1", "嗨");
    assert_eq!(rig.step(), [sent("m1")]);
    assert_eq!(rig.terms.sent(), typed("t1", "嗨"));
    assert_eq!(rig.step(), []);
    assert_eq!(rig.terms.sent(), []);
}

#[test]
fn _8955_一個視窗一次一封_照順序_別的視窗不受影響_同一封不排兩次() {
    let mut rig = Rig::new();
    rig.terms.open("t2", "小華", 2);
    rig.terms.accepts("t1", "一");
    rig.terms.accepts("t2", "甲");
    for (id, partner, text) in [("m1", 1, "一"), ("m2", 1, "二"), ("m1", 1, "一"), ("m3", 2, "甲")] {
        rig.mail(id, partner, text).unwrap();
    }
    assert_eq!(rig.step(), [sent("m1"), sent("m3")]);
    assert_eq!(rig.terms.sent(), [typed("t1", "一"), typed("t2", "甲")].concat());
    rig.terms.accepts("t1", "二");
    assert_eq!(rig.step(), [sent("m2")]);
    assert_eq!(rig.step(), []);
}

#[test]
fn _8955_兩個終端同名_照夥伴代號打進對的那一個() {
    let mut rig = Rig::new();
    rig.terms.open("t2", "小明", 2);
    rig.terms.accepts("t2", "嗨");
    rig.mail("m1", 2, "嗨").unwrap();
    assert_eq!(rig.step(), [sent("m1")]);
    assert_eq!(rig.terms.sent(), typed("t2", "嗨"));
}

#[test]
fn _8955_沒有這位或這位有兩個終端_當場回錯_只給名字也不猜() {
    let rig = Rig::new();
    assert!(rig.mail("m1", 9, "嗨").unwrap_err().contains(GONE_WINDOW));
    assert!(rig.engine.deliver("m1", "小明", "嗨").unwrap_err().contains("夥伴代號"));
    rig.terms.open("t2", "別的名字", 1);
    assert!(rig.mail("m1", 1, "嗨").unwrap_err().contains(TWO_WINDOWS));
}

#[tokio::test]
async fn _8955_引擎集合交信時把夥伴代號交給引擎() {
    let rig = Rig::new();
    let (tx, mut events) = tokio::sync::mpsc::unbounded_channel();
    let engine = Arc::new(engine_in(rig.dir.path(), &rig.terms, &rig.now, tx.clone()));
    rig.terms.accepts("t1", "嗨");
    EngineSet::new(vec![engine.clone()], tx).deliver("agy-term", &who(1), "m1", "小明", "嗨").unwrap();
    engine.0.step();
    assert_eq!(events.try_recv().unwrap(), sent("m1"));
}

#[test]
fn _8955_一直打不進去_超過三十分鐘回報原因_不再打() {
    let mut rig = Rig::new();
    rig.terms.show("t1", &[generating()]);
    rig.mail("m1", 1, "嗨").unwrap();
    rig.wait(PATIENCE_MS - 1);
    assert_eq!(rig.step(), []);
    rig.wait(1);
    assert_eq!(rig.step(), [EngineEvent::Fail("m1".into(), "等了 30 分鐘還是打不進它的終端：它正在忙".into())]);
    rig.terms.accepts("t1", "嗨");
    assert_eq!(rig.step(), []);
    assert_eq!(rig.terms.sent(), []);
}

#[test]
fn _8955_視窗結束了_畫面看似閒著也不打() {
    let mut rig = Rig::new();
    rig.mail("m1", 1, "嗨").unwrap();
    rig.terms.end("t1");
    assert_eq!(rig.step(), []);
    assert_eq!(rig.terms.sent(), []);
    rig.wait(PATIENCE_MS);
    assert!(matches!(&rig.step()[..], [EngineEvent::Fail(_, why)] if why.contains(GONE_WINDOW)));
}

#[test]
fn _8955_視窗關掉又重開_排著的信打進同一位的新視窗() {
    let mut rig = Rig::new();
    rig.mail("m1", 1, "嗨").unwrap();
    rig.terms.end("t1");
    assert_eq!(rig.step(), []);
    rig.terms.open("t7", "小明", 1);
    rig.terms.accepts("t7", "嗨");
    assert_eq!(rig.step(), [sent("m1")]);
    assert_eq!(rig.terms.sent(), typed("t7", "嗨"));
}

#[test]
fn _8955_按了enter才跳框_回報不確定一次_不重打() {
    let mut rig = Rig::new();
    rig.terms.show("t1", &[idle(), holding("嗨"), "  ↑/↓ Navigate\n".into()]);
    rig.mail("m1", 1, "嗨").unwrap();
    assert_eq!(rig.step(), [EngineEvent::Fail("m1".into(), unsure("畫面上有選單"))]);
    assert_eq!(rig.terms.sent(), typed("t1", "嗨"));
    assert_eq!(rig.step(), []);
}

#[test]
fn _8955_字還留在框裡就超時_說不確定而不是沒打進去() {
    let mut rig = Rig::new();
    rig.terms.show("t1", &[idle(), holding("嗨 加了字")]);
    rig.mail("m1", 1, "嗨").unwrap();
    assert_eq!(rig.step(), []);
    rig.wait(PATIENCE_MS);
    assert_eq!(rig.step(), [EngineEvent::Fail("m1".into(), unsure("輸入框裡已經有字"))]);
}

#[test]
fn _8955_重啟後打到一半的那封_不重打() {
    let rig = Rig::new();
    std::fs::write(rig.dir.path().join("typed-screen-mails.json"), r#"{"m1":{"state":"typing","at":1000}}"#).unwrap();
    let (tx, mut events) = tokio::sync::mpsc::unbounded_channel();
    let restarted = engine_in(rig.dir.path(), &rig.terms, &rig.now, tx);
    restarted.deliver_at(&who(1), "m1", "小明", "嗨").unwrap();
    restarted.0.step();
    assert!(matches!(events.try_recv(), Ok(EngineEvent::Fail(id, why)) if id == "m1" && why.contains("不重打")));
    assert_eq!(rig.terms.sent(), []);
}

#[test]
fn _8955_定時檢查自己會把排著的信打出去() {
    let mut rig = Rig::new();
    rig.terms.accepts("t1", "嗨");
    rig.mail("m1", 1, "嗨").unwrap();
    assert_eq!(rig.poll_until_event(), sent("m1"));
}

#[test]
fn _8955_打字中途當掉_下一次定時檢查照樣打出去() {
    let mut rig = Rig::new();
    rig.terms.accepts("t1", "嗨");
    rig.mail("m1", 1, "嗨").unwrap();
    rig.terms.crash_next_read.store(true, Ordering::SeqCst);
    assert_eq!(rig.poll_until_event(), sent("m1"));
    assert!(!rig.terms.crash_next_read.load(Ordering::SeqCst));
    assert_eq!(rig.terms.sent(), typed("t1", "嗨"));
}

#[test]
fn _8955_還在打的時候再定時檢查_不會打兩遍() {
    let mut rig = Rig::new();
    rig.terms.accepts("t1", "嗨");
    rig.mail("m1", 1, "嗨").unwrap();
    let ((entered, first_read), (release, held)) = (channel(), channel());
    *rig.terms.hold_next_read.lock().unwrap() = Some((entered, held));
    rig.engine.poll();
    first_read.recv_timeout(Duration::from_secs(10)).unwrap();
    rig.engine.poll();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(rig.terms.sent(), []);
    release.send(()).unwrap();
    assert_eq!(rig.poll_until_event(), sent("m1"));
    assert_eq!(rig.terms.sent(), typed("t1", "嗨"));
}

#[tokio::test]
async fn _8955_名單列出活著的終端_認得出忙閒() {
    let rig = Rig::new();
    let seen = |ws: Vec<Window>| ws.iter().map(|w| (w.name.clone(), w.partner_id.clone(), w.engine.clone(), w.status.clone())).collect::<Vec<_>>();
    let row = |status: Option<&str>| vec![("小明".to_string(), Some(who(1)), "agy-term".to_string(), status.map(str::to_string))];
    for (screen, status) in [(idle(), Some("idle")), (generating(), Some("busy")), ("看不懂".to_string(), None)] {
        rig.terms.show("t1", &[screen]);
        assert_eq!(seen(rig.engine.list().await.unwrap()), row(status));
    }
    rig.terms.end("t1");
    assert_eq!(seen(rig.engine.list().await.unwrap()), []);
}

#[tokio::test]
async fn _8955_名單帶著找到的_agy_程序編號_快照寫得出終端寄件人() {
    use crate::bridge::directory_snapshot::{entries_for, read, sync, Bridge};
    let rig = Rig::new();
    let pids = |ws: &[Window]| ws.iter().map(|w| w.pid).collect::<Vec<_>>();
    assert_eq!(pids(&rig.engine.list().await.unwrap()), [0]);
    rig.terms.runs("t1", 4321);
    let windows = rig.engine.list().await.unwrap();
    assert_eq!(pids(&windows), [4321]);
    sync(rig.dir.path(), &entries_for(&windows, Bridge { pid: 1, started: 2 }, &|_| Some(3))).unwrap();
    let written = read(rig.dir.path(), 4321).unwrap();
    assert_eq!((written.term_sender.as_deref(), written.acp_sender, written.partner_id), (Some("小明"), None, who(1)));
}
