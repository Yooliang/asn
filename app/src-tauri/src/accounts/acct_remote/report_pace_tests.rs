use super::*;
use crate::poll_pace::{Health, PollPace, MAIL_SLOW};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

const EVERY: Duration = Duration::from_millis(100);
const LONG: Duration = Duration::from_millis(650);
const SOON: Duration = Duration::from_millis(60);
const BASE: Duration = Duration::from_secs(300);

struct Rig {
    pace: PollPace,
    wake: Arc<tokio::sync::Notify>,
    sent: Arc<AtomicUsize>,
    looked: Arc<AtomicUsize>,
    turned: Arc<AtomicBool>,
    broken: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

impl Rig {
    fn start(slow: bool, every: Duration) -> Rig {
        let pace = PollPace::default();
        if slow {
            pace.set(Health::Well, || true);
        }
        let (wake, sent, looked): (Arc<tokio::sync::Notify>, Arc<AtomicUsize>, Arc<AtomicUsize>) = Default::default();
        let (turned, broken): (Arc<AtomicBool>, Arc<AtomicBool>) = Default::default();
        let (w, s, l, t, b, polls) = (wake.clone(), sent.clone(), looked.clone(), turned.clone(), broken.clone(), pace.watch());
        let task = tokio::spawn(async move {
            let look = move || {
                l.fetch_add(1, Ordering::SeqCst);
                let v = t.swap(false, Ordering::SeqCst);
                async move { v }
            };
            let tick = move || {
                s.fetch_add(1, Ordering::SeqCst);
                let bad = b.load(Ordering::SeqCst);
                async move { if bad { Err("連不上".to_string()) } else { Ok(()) } }
            };
            report_loop_on(&w, polls, Duration::from_millis(1), every, look, tick).await
        });
        Rig { pace, wake, sent, looked, turned, broken, task }
    }

    fn sent(&self) -> usize {
        self.sent.load(Ordering::SeqCst)
    }

    async fn reaches(&self, want: usize, why: &str) {
        let t0 = Instant::now();
        while self.sent() < want {
            assert!(t0.elapsed() < Duration::from_secs(5), "{why}：只送了 {} 次", self.sent());
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[test]
fn _6956_放慢後滿十分鐘才到期_沒放慢照五分鐘_上一次沒送成就照五分鐘重試() {
    let pace = PollPace::default();
    let secs = Duration::from_secs;
    let polls = pace.watch();
    assert!(!report_due(&polls, BASE, true, secs(299)) && report_due(&polls, BASE, true, BASE));
    pace.set(Health::Well, || true);
    assert!(!report_due(&polls, BASE, true, BASE) && !report_due(&polls, BASE, true, secs(599)));
    assert!(report_due(&polls, BASE, true, secs(600)));
    assert_eq!(MAIL_SLOW, secs(600), "跟收信的保底同一個數");
    assert!(report_due(&polls, BASE, false, BASE), "沒送成不等十分鐘");
    pace.set(Health::Well, || false);
    assert!(report_due(&polls, BASE, true, BASE), "旗標關掉就回五分鐘");
}

#[tokio::test]
async fn _6956_沒放慢時每一輪都送_也不多看一次登入() {
    let rig = Rig::start(false, EVERY);
    rig.reaches(4, "照原節奏").await;
    assert_eq!(rig.looked.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn _6956_放慢時原節奏那一輪只看登入有沒有變_沒變不送_變了當下送() {
    let rig = Rig::start(true, EVERY);
    tokio::time::sleep(LONG).await;
    assert_eq!(rig.sent(), 1, "只有開機那一次");
    assert!(rig.looked.load(Ordering::SeqCst) >= 3, "照原節奏看登入有沒有失效");
    rig.turned.store(true, Ordering::SeqCst);
    rig.reaches(2, "登入失效或恢復").await;
    tokio::time::sleep(LONG).await;
    assert_eq!(rig.sent(), 2, "送過就不再重複送");
}

#[tokio::test]
async fn _6956_放慢時登入檔變了照樣當下送() {
    let rig = Rig::start(true, Duration::from_secs(3600));
    rig.reaches(1, "開機").await;
    for want in 2..4 {
        tokio::time::sleep(SOON).await;
        assert_eq!(rig.sent(), want - 1);
        rig.wake.notify_one();
        rig.reaches(want, "叫醒").await;
    }
}

#[tokio::test]
async fn _6956_恢復原節奏時補報一次_只補一次_之後照原節奏() {
    let rig = Rig::start(true, Duration::from_secs(3600));
    rig.reaches(1, "開機").await;
    tokio::time::sleep(SOON).await;
    rig.pace.set(Health::Lost, || true);
    rig.reaches(2, "斷線補報").await;
    tokio::time::sleep(LONG).await;
    assert_eq!(rig.sent(), 2, "只補一次");
    let rig = Rig::start(true, EVERY);
    tokio::time::sleep(LONG).await;
    assert_eq!(rig.sent(), 1);
    rig.pace.set(Health::Lost, || true);
    rig.reaches(5, "回原節奏").await;
}

#[tokio::test]
async fn _6956_放慢時沒送成功_照原節奏重試_送成了才放慢() {
    let rig = Rig::start(true, EVERY);
    rig.broken.store(true, Ordering::SeqCst);
    rig.wake.notify_one();
    rig.reaches(5, "失敗照原節奏重試").await;
    rig.broken.store(false, Ordering::SeqCst);
    let now = rig.sent();
    rig.reaches(now + 1, "送成一次").await;
    let settled = rig.sent();
    tokio::time::sleep(LONG).await;
    assert!(rig.sent() <= settled + 1, "送成之後就放慢");
}

#[tokio::test]
async fn _6956_登入狀態送成了才算說過_沒送成下一次看還是有變() {
    let told = LoginTold::new();
    assert!(told.differs(true) && !told.differs(false));
    assert!(told.send(true, async { Err::<(), _>("連不上".to_string()) }).await.is_err());
    assert!(told.differs(true), "沒送成不算說過");
    assert_eq!(told.send(true, async { Ok("收下") }).await, Ok("收下"));
    assert!(!told.differs(true) && told.differs(false));
    assert!(told.send(false, async { Err::<(), _>("連不上".to_string()) }).await.is_err());
    assert!(told.differs(false), "恢復沒送成也要再送");
}
