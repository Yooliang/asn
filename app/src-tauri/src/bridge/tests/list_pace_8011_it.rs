use super::*;
use crate::bridge::partner_ops::PartnerOps;
use crate::bridge::{LaunchEnv, Launcher};
use crate::launch::config::LaunchConfig;
use crate::poll_pace::{Health, Poll};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

const ROUND: Duration = Duration::from_millis(300);

struct NoLaunch;

impl LaunchEnv for NoLaunch {
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        Err("測試不開視窗".into())
    }
    fn start(&self, _c: &LaunchConfig, _p: &str, _t: &str, _cwd: &str, _pi: &[String], _m: Option<&str>) -> Result<u32, String> {
        Err("測試不開視窗".into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Asked {
    launches: usize,
    ops: usize,
    rooms: usize,
    mail: usize,
}

struct Desk {
    fr: FakeRelay,
    relay: Arc<Relay>,
    wake: Arc<Notify>,
    bell: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
    _dirs: [tempfile::TempDir; 2],
}

impl Drop for Desk {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Desk {
    fn open() -> Desk {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().op_pending = Some(0);
        let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        let mut c = cfg(work.path(), sessions.path());
        (c.poll_ms, c.roster_ms, c.tick_ms, c.watch_ms) = (ROUND.as_millis() as u64, 100_000, 100_000, 100_000);
        let mut core = Core::new(c, relay.clone(), Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), Arc::new(|p| p < 90_000), T0);
        let (l, _launched) = Launcher::new(relay.clone(), core.log.clone(), work.path().to_path_buf(), Arc::new(NoLaunch), Arc::new(|| Some(vec![])));
        core.set_launcher(l);
        let ops = PartnerOps::system(relay.clone(), core.log.clone(), work.path().to_path_buf(), work.path().join("handoff"), sessions.path().to_path_buf(), core.cfg.status_dir.clone(), &core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
        core.set_partner_ops(ops);
        let (wake, bell) = (Arc::new(Notify::new()), core.rooms_bell.clone());
        let rung = wake.clone();
        let task = tokio::spawn(async move {
            let (_ltx, lrx) = tokio::sync::mpsc::unbounded_channel();
            let (_etx, erx) = tokio::sync::mpsc::unbounded_channel();
            super::super::run_loop(core, lrx, None, erx, rung, Arc::default(), Arc::default(), Arc::default()).await
        });
        Desk { fr, relay, wake, bell, task, _dirs: [work, sessions] }
    }

    fn asked(&self) -> Asked {
        let mail = inbox_query_count(&self.fr);
        let s = self.fr.st.lock().unwrap();
        Asked { launches: s.launch_pending_calls, ops: s.op_pending.unwrap(), rooms: s.room_lists, mail }
    }

    async fn until(&self, what: impl Fn(Asked) -> bool) -> Asked {
        let t0 = Instant::now();
        while !what(self.asked()) {
            assert!(t0.elapsed() < Duration::from_secs(20), "等太久：{:?}", self.asked());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        self.asked()
    }

    async fn slowed() -> (Desk, Asked) {
        let desk = Desk::open();
        desk.until(|a| a.rooms >= 1).await;
        desk.bell.store(true, Ordering::Relaxed);
        desk.relay.link.polls.set(Health::Well, || true);
        let from = desk.asked();
        (desk, from)
    }
}

#[tokio::test]
async fn _8011_放慢後一小時_開新夥伴與夥伴管理各三十次_群組清單跟收信各六次() {
    let (base, hour) = (Duration::from_secs(120), Duration::from_secs(3600));
    let rounds = (Poll::Mail.every(base, true).as_secs() / base.as_secs()) as usize;
    let pulls = (hour.as_secs() / Poll::Mail.every(base, true).as_secs()) as usize;
    assert_eq!((rounds, pulls), (5, 6));
    let (desk, from) = Desk::slowed().await;
    for n in 0..pulls {
        let was = desk.asked();
        desk.until(|a| a.ops >= was.ops + rounds - 1).await;
        desk.wake.notify_one();
        desk.until(|a| a.rooms > from.rooms + n).await;
    }
    let now = desk.asked();
    let (launches, ops) = (now.launches - from.launches, now.ops - from.ops);
    assert!((30..=33).contains(&launches) && (30..=33).contains(&ops), "開新夥伴 {launches} 次、夥伴管理 {ops} 次");
    assert_eq!((now.rooms - from.rooms, now.mail - from.mail), (6, 6), "群組清單、收信");
}

#[tokio::test]
async fn _8011_沒放慢時四樣每一輪都一起查_跟原本一樣() {
    let desk = Desk::open();
    let from = desk.until(|a| a.rooms >= 1).await;
    let now = desk.until(|a| a.rooms >= from.rooms + 6).await;
    let rounds = now.rooms - from.rooms;
    for (name, n) in [("開新夥伴", now.launches - from.launches), ("夥伴管理", now.ops - from.ops), ("收信", now.mail - from.mail)] {
        assert!(n == rounds || n == rounds + 1, "{name} {n} 次，群組清單 {rounds} 次");
    }
}

#[tokio::test]
async fn _8011_回原節奏時四樣立刻各補一次() {
    let (desk, _) = Desk::slowed().await;
    let was = desk.until(|a| a.ops >= 3).await;
    desk.relay.link.polls.set(Health::Lost, || true);
    let now = desk.until(|a| a.rooms > was.rooms).await;
    assert!(now.launches > was.launches && now.ops > was.ops && now.mail > was.mail, "{was:?} → {now:?}");
}

#[tokio::test]
async fn _8011_群組清單沒讀成功_照原間隔再試到成功_不等十分鐘() {
    let (desk, _) = Desk::slowed().await;
    desk.fr.st.lock().unwrap().room_list_down = true;
    desk.wake.notify_one();
    let was = desk.asked();
    desk.until(|a| a.rooms >= was.rooms + 3).await;
    desk.fr.st.lock().unwrap().room_list_down = false;
    let was = desk.asked();
    desk.until(|a| a.rooms > was.rooms).await;
    let done = desk.asked();
    desk.until(|a| a.ops >= done.ops + 3).await;
    assert_eq!(desk.asked().rooms, done.rooms, "讀成功就回到十分鐘");
}

#[tokio::test]
async fn _8011_群組訊息先留著沒交出去_放慢時照原間隔再試() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let one = json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "群組內文", "mentions": [], "at": "t", "forMe": {"T-甲": true}});
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "T~T-甲", "read_seq": 1}], "messages": [one]})];
    let lists = |h: &H| h.fr.st.lock().unwrap().room_lists;
    h.core.roster_ok = false;
    h.core.pull("bell", T0 + 1).await;
    assert!(h.said().is_empty());
    h.core.roster_ok = true;
    h.core.rooms_bell.store(true, Ordering::Relaxed);
    h.core.pull_unpushed(T0 + 2).await;
    assert_eq!((lists(&h), h.said().len()), (2, 1), "留著的那則這一輪就交出去");
    h.core.pull_unpushed(T0 + 3).await;
    assert_eq!(lists(&h), 2, "都交出去了就不再每輪查");
}

#[tokio::test]
async fn _8011_連線好但門鈴斷了_群組清單照原間隔查_收信照慢_門鈴接回來再放慢() {
    let (desk, _) = Desk::slowed().await;
    desk.bell.store(false, Ordering::Relaxed);
    let was = desk.asked();
    let now = desk.until(|a| a.rooms >= was.rooms + 3).await;
    assert_eq!(now.mail, was.mail, "群組發言不走連線，門鈴斷了只能靠輪詢；信走連線，照慢");
    desk.bell.store(true, Ordering::Relaxed);
    let back = desk.until(|a| a.ops > now.ops).await;
    let then = desk.until(|a| a.ops >= back.ops + 3).await;
    assert_eq!(then.rooms, back.rooms);
}

#[tokio::test]
async fn _7857_迴圈已經停下等待時才放慢_開新夥伴與夥伴管理不用等別的事叫醒就接著查() {
    let desk = Desk::open();
    let before = desk.until(|a| a.rooms >= 1).await;
    tokio::time::sleep(ROUND / 3).await;
    desk.bell.store(true, Ordering::Relaxed);
    desk.relay.link.polls.set(Health::Well, || true);
    let from = desk.asked();
    assert_eq!(from.ops, before.ops, "放慢得太晚，迴圈已經跑了第二輪，沒驗到等待中切放慢");
    let now = desk.until(|a| a.ops >= from.ops + 2).await;
    assert!(now.launches >= from.launches + 2, "開新夥伴沒有接著查：{now:?}");
}
