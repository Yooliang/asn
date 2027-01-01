use super::*;
use crate::bridge::engines::term_typed::tests::{engine_in, run_step, Terminals};
use crate::bridge::engines::term_typed::TypedEngine;
use crate::bridge::engines::{EngineEvent, EngineSet};
use crate::launch::typing::samples::generating;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::mpsc::UnboundedReceiver;

const WAITED: u64 = 30 * 60_000;

struct Busy {
    terms: Arc<Terminals>,
    clock: Arc<AtomicU64>,
    engine: Arc<TypedEngine>,
    set: Arc<EngineSet>,
    events: UnboundedReceiver<EngineEvent>,
}

async fn attach(core: &mut Core, work: &std::path::Path, terms: Arc<Terminals>, now: u64) -> Busy {
    let clock = Arc::new(AtomicU64::new(1_000));
    let (tx, events) = tokio::sync::mpsc::unbounded_channel();
    let engine = Arc::new(engine_in(work, &terms, &clock, tx.clone()));
    let set = EngineSet::new(vec![engine.clone()], tx);
    core.set_engines(set.clone());
    set.refresh_all().await;
    core.refresh_roster(now).await;
    let assigned = core.roster.iter().find_map(|w| w.partner_id.clone()).expect("名單認得這位");
    terms.noted(&assigned);
    set.refresh_all().await;
    core.refresh_roster(now).await;
    Busy { terms, clock, engine, set, events }
}

async fn busy_agy() -> (H, Busy) {
    let mut h = harness(&[]).await;
    let terms = Arc::new(Terminals::default());
    terms.open("t1", "小明", 1);
    terms.runs("t1", 4321);
    terms.show("t1", &[generating()]);
    let busy = attach(&mut h.core, h.work.path(), terms, T0).await;
    h.fr.put(mail(1, json!({"to_agent": "小明"})));
    h.core.pull("test", T0).await;
    (h, busy)
}

impl Busy {
    async fn step(&mut self, core: &mut Core, now: u64) {
        run_step(&self.engine);
        while let Ok(event) = self.events.try_recv() {
            core.on_engine_event(event, now).await;
        }
    }
}

fn notices(h: &H) -> Vec<String> {
    h.fr.sent().iter().map(|s| s["body"].as_str().unwrap_or("").to_string()).collect()
}

fn waited_out(said: &[String]) -> bool {
    said.len() == 1 && said[0].contains("等了 30 分鐘還是打不進它的終端")
}

#[tokio::test]
async fn _8955_排在忙碌的_agy_超過轉交逾時不通知_滿三十分鐘才回報一次() {
    let (mut h, mut busy) = busy_agy().await;
    h.core.tick(T0 + 121_000).await;
    busy.step(&mut h.core, T0 + 121_000).await;
    assert_eq!(notices(&h), Vec::<String>::new());
    busy.clock.fetch_add(WAITED, Ordering::SeqCst);
    busy.step(&mut h.core, T0 + WAITED).await;
    h.core.tick(T0 + WAITED + 121_000).await;
    assert!(waited_out(&notices(&h)), "{:?}", notices(&h));
}

#[tokio::test]
async fn _8955_排著的時候終端從名單上消失_照樣不吃轉交逾時() {
    let (mut h, busy) = busy_agy().await;
    busy.terms.end("t1");
    busy.set.refresh_all().await;
    h.core.refresh_roster(T0 + 1_000).await;
    h.core.tick(T0 + 121_000).await;
    assert_eq!(notices(&h), Vec::<String>::new());
}

#[tokio::test]
async fn _8955_重啟後排著的信重新交給引擎_等待時間重新起算_不吃轉交逾時() {
    let (mut h, busy) = busy_agy().await;
    h.core.flush();
    let terms = busy.terms.clone();
    drop(busy);
    let later = T0 + 600_000;
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), later);
    let mut again = attach(&mut h.core, h.work.path(), terms, later).await;
    h.core.pull("test", later).await;
    h.core.tick(later + 121_000).await;
    again.clock.fetch_add(WAITED - 1, Ordering::SeqCst);
    again.step(&mut h.core, later + WAITED - 1).await;
    assert_eq!(notices(&h), Vec::<String>::new());
    again.clock.fetch_add(1, Ordering::SeqCst);
    again.step(&mut h.core, later + WAITED).await;
    assert!(waited_out(&notices(&h)), "{:?}", notices(&h));
    assert_eq!(again.terms.sent(), []);
}

#[tokio::test]
async fn _8955_重啟前打到一半的信_重啟後回報不確定一次_不重打() {
    let mut h = harness(&[]).await;
    std::fs::write(h.work.path().join("typed-screen-mails.json"), format!(r#"{{"{}":{{"state":"typing","at":{T0}}}}}"#, uid(1))).unwrap();
    let terms = Arc::new(Terminals::default());
    terms.open("t1", "小明", 1);
    terms.runs("t1", 4321);
    let mut busy = attach(&mut h.core, h.work.path(), terms, T0).await;
    h.fr.put(mail(1, json!({"to_agent": "小明"})));
    h.core.pull("test", T0).await;
    busy.step(&mut h.core, T0 + 1).await;
    let said = notices(&h);
    assert!(said.len() == 1 && said[0].contains("不重打"), "{said:?}");
    assert_eq!(busy.terms.sent(), []);
}

#[tokio::test]
async fn _8955_不是打字引擎收下的信_照舊吃轉交逾時() {
    let (mut h, _busy) = busy_agy().await;
    h.core.set_engines(EngineSet::new(vec![], tokio::sync::mpsc::unbounded_channel().0));
    h.core.tick(T0 + 121_000).await;
    assert!(notices(&h).iter().any(|s| s.contains(crate::err_code::TIMED_OUT)), "{:?}", notices(&h));
}
