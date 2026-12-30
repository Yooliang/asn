use super::*;
use crate::poll_pace::{Poll, PollWatch, RESTORED, SLOWED};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Instant;

#[path = "link_list_pace_tests.rs"]
mod list_pace;

const BASE: Duration = Duration::from_secs(120);
const SLOW: Duration = Duration::from_secs(600);

fn slow_on() -> Option<Value> {
    Some(json!({"version": 1, "link_enabled": true, "link_slow_poll": true}))
}

fn quick() -> Pace {
    Pace { core: LinkConfig { ping_ms: 60, ..pace().core }, steady: Duration::from_millis(100), rest: |_, _| Duration::from_secs(60), ..pace() }
}

fn calm() -> Pace {
    Pace { core: LinkConfig { ping_ms: 1000, ..quick().core }, ..quick() }
}

fn pongs(answer: Arc<AtomicBool>, code: Arc<Mutex<Option<u16>>>) -> impl Fn(usize, Option<&str>) -> Vec<Do> {
    move |_, heard| {
        if heard != Some(PING) {
            return vec![];
        }
        if let Some(code) = code.lock().unwrap().take() {
            return vec![Do::Close(code)];
        }
        if answer.load(Ordering::SeqCst) { vec![Do::Say(json!({"v": 1, "t": "pong"}))] } else { vec![] }
    }
}

struct Far {
    answer: Arc<AtomicBool>,
    code: Arc<Mutex<Option<u16>>>,
    _server: Server,
    rig: Rig,
    polls: PollWatch,
}

async fn far(settings: Option<Value>, on_phone: bool, pace: Pace) -> Far {
    far_with(vec![token("tok-1"), token("tok-2")], settings, on_phone, pace).await
}

fn no_push(text: &str) -> (u16, Value) {
    (200, json!({"token": text, "expires_in": 90}))
}

async fn far_with(tokens: Vec<(u16, Value)>, settings: Option<Value>, on_phone: bool, pace: Pace) -> Far {
    let (answer, code) = (Arc::new(AtomicBool::new(true)), Arc::new(Mutex::new(None)));
    let server = server(tokens, pongs(answer.clone(), code.clone())).await;
    let rig = if on_phone { phone(&server.base, settings, pace) } else { rig(&server.base, settings, pace) };
    let polls = rig.relay.link.polls.watch();
    Far { answer, code, _server: server, rig, polls }
}

impl Far {
    async fn until(&self, every: Duration) {
        let t0 = Instant::now();
        while self.polls.every(Poll::Mail, BASE) != every {
            assert!(t0.elapsed() < Duration::from_secs(5), "五秒內要變成 {every:?}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    async fn refilled(&mut self) -> bool {
        tokio::time::timeout(Duration::from_millis(300), self.polls.refill()).await.is_ok()
    }

    async fn heard(&self, lines: &[&str], why: &str) {
        let t0 = Instant::now();
        while self.said() != lines && t0.elapsed() < Duration::from_secs(2) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(self.said(), lines, "{why}");
    }

    fn said(&self) -> Vec<String> {
        self.rig.logs.lock().unwrap().iter().filter(|l| *l == SLOWED || *l == RESTORED).cloned().collect()
    }
}

#[tokio::test]
async fn _6208_旗標沒開_連線再健康也照原節奏_不記也不補拉() {
    for settings in [on(), None, Some(json!({"version": 1, "link_enabled": false, "link_slow_poll": true})), Some(json!({"link_enabled": true, "link_slow_poll": "true"}))] {
        let mut far = far(settings.clone(), false, quick()).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(far.polls.every(Poll::Mail, BASE), BASE, "{settings:?}");
        assert!(!far.refilled().await && far.said().is_empty(), "{settings:?}");
    }
}

#[tokio::test]
async fn _6187_後台說這個帳號不推下行_連線再健康也照原節奏() {
    let mut far = far_with(vec![no_push("tok-1")], slow_on(), false, quick()).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(far.polls.every(Poll::Mail, BASE), BASE);
    assert!(!far.refilled().await && far.said().is_empty());
}

#[tokio::test]
async fn _6187_用到一半帳號不推了_續期拿到的憑證沒帶推送_就回原節奏並補拉() {
    let pace = Pace { life: Duration::from_millis(600), ..quick() };
    let mut far = far_with(vec![token("tok-1"), no_push("tok-2"), no_push("tok-3"), no_push("tok-4")], slow_on(), false, pace).await;
    far.until(SLOW).await;
    far.until(BASE).await;
    assert!(far.refilled().await);
    far.heard(&[SLOWED, RESTORED], "").await;
}

#[tokio::test]
async fn _6208_連線接上且心跳連續正常才放慢_剛接上還不算() {
    let far = far(slow_on(), false, Pace { steady: Duration::from_millis(700), ..quick() }).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(far.polls.every(Poll::Mail, BASE), BASE, "心跳有回，但還沒穩定夠久");
    far.until(SLOW).await;
    assert_eq!(far.polls.every(Poll::Command, Duration::from_secs(60)), Duration::from_secs(120));
    far.heard(&[SLOWED], "").await;
}

#[tokio::test]
async fn _6208_心跳漏一次就算不健康_還沒斷線就先回原節奏並補拉_穩定後再放慢() {
    let mut far = far(slow_on(), false, Pace { core: LinkConfig { ping_misses: 1000, ..quick().core }, ..quick() }).await;
    far.until(SLOW).await;
    far.answer.store(false, Ordering::SeqCst);
    far.until(BASE).await;
    assert!(far.refilled().await);
    far.heard(&[SLOWED, RESTORED], "放慢再回原節奏").await;
    assert_eq!(far.rig.logs.lock().unwrap().clone(), [SLOWED, RESTORED], "連線還在，沒有斷線的記錄");
    far.answer.store(true, Ordering::SeqCst);
    far.until(SLOW).await;
    far.heard(&[SLOWED, RESTORED, SLOWED], "").await;
}

#[tokio::test]
async fn _6208_斷線_被取代_被撤銷都立刻回原節奏並補拉一次() {
    for code in [1000, 4409, 4403] {
        let mut far = far(slow_on(), false, quick()).await;
        far.until(SLOW).await;
        *far.code.lock().unwrap() = Some(code);
        far.until(BASE).await;
        assert!(far.refilled().await, "{code}");
        assert!(!far.refilled().await, "{code}：只補一次");
        far.heard(&[SLOWED, RESTORED], &code.to_string()).await;
    }
}

#[tokio::test]
async fn _6208_用到一半把旗標關掉_不必重開_下一次心跳就回原節奏並補拉() {
    let mut far = far(slow_on(), false, quick()).await;
    far.until(SLOW).await;
    save_settings(far.rig._dir.path(), &on().unwrap());
    far.until(BASE).await;
    assert!(far.refilled().await);
}

#[tokio::test]
async fn _6208_連線的背景工作被收掉_不會停在放慢() {
    let far = far(slow_on(), false, quick()).await;
    far.until(SLOW).await;
    far.rig.task.as_ref().unwrap().abort();
    far.until(BASE).await;
}

#[tokio::test]
async fn _6208_手機進背景回原節奏但不補拉_回前景由原本的補漏接手再放慢() {
    let mut far = far(slow_on(), true, quick()).await;
    let mut rings = listen(&far.rig);
    quiet(&mut rings, 200).await;
    assert_eq!(far.polls.every(Poll::Mail, BASE), BASE, "沒進過前景不連線，也不放慢");
    far.rig.relay.set_foreground(true);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    far.until(SLOW).await;
    far.rig.relay.set_foreground(false);
    far.until(BASE).await;
    assert!(!far.refilled().await, "進背景不多拉");
    quiet(&mut rings, 50).await;
    far.rig.relay.set_foreground(true);
    assert_eq!(next(&mut rings).await, Ring::Joined, "回前景先補漏");
    far.until(SLOW).await;
    far.heard(&[SLOWED, RESTORED, SLOWED], "").await;
}

struct Reports(Arc<AtomicUsize>, tokio::task::JoinHandle<()>);

impl Reports {
    async fn of(far: &Far, every: Duration) -> Reports {
        let (n, polls) = (Arc::new(AtomicUsize::new(0)), far.rig.relay.link.polls.watch());
        let count = n.clone();
        let task = tokio::spawn(async move {
            let tick = move || {
                count.fetch_add(1, Ordering::SeqCst);
                async { Ok::<(), String>(()) }
            };
            crate::acct_remote::report_loop_on(&tokio::sync::Notify::new(), polls, Duration::from_millis(1), every, || async { false }, tick).await
        });
        let reports = Reports(n, task);
        reports.reach(1).await;
        reports
    }

    fn n(&self) -> usize {
        self.0.load(Ordering::SeqCst)
    }

    async fn reach(&self, want: usize) {
        let t0 = Instant::now();
        while self.n() < want {
            assert!(t0.elapsed() < Duration::from_secs(5), "五秒內要送到第 {want} 次，只有 {}", self.n());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

impl Drop for Reports {
    fn drop(&mut self) {
        self.1.abort();
    }
}

#[tokio::test]
async fn _6956_登入狀態回報_旗標沒開照原節奏_連線健康才放慢_斷線或關旗標立刻補報並回原節奏() {
    let plain = far(on(), false, quick()).await;
    let every = Duration::from_millis(150);
    Reports::of(&plain, every).await.reach(5).await;
    for cut in [Some(1000), Some(4409), Some(4403), None] {
        let far = far(slow_on(), false, calm()).await;
        far.until(SLOW).await;
        let (reports, rare) = (Reports::of(&far, every).await, Reports::of(&far, Duration::from_secs(3600)).await);
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert_eq!(reports.n(), 1, "{cut:?}：放慢後不照原節奏送");
        match cut {
            Some(code) => *far.code.lock().unwrap() = Some(code),
            None => save_settings(far.rig._dir.path(), &on().unwrap()),
        }
        rare.reach(2).await;
        if cut.is_none() {
            reports.reach(5).await;
        }
        assert_eq!(rare.n(), 2, "{cut:?}：只補一次");
    }
}

#[tokio::test]
async fn _8860_後台發憑證時說會推哪幾種指令_連線穩定又補漏過_只有那幾種等通知() {
    use crate::link_asks::Ask;
    let said = |cmds: Value| (200, json!({"token": "tok-1", "expires_in": 90, "push": true, "push_cmds": cmds}));
    for (cmds, want) in [(json!(["view_req", "launch", "fp_show", "以後才有的"]), vec![Ask::View, Ask::Launch]), (Value::Null, vec![])] {
        let far = far_with(vec![said(cmds.clone())], slow_on(), false, quick()).await;
        let _ear = far.rig.relay.link.subscribe();
        far.until(SLOW).await;
        far.rig.relay.link.polls.bell(true);
        far.rig.relay.link.waiting_heard(&crate::link_asks_tests::none_waiting());
        let from = tokio::time::Instant::now();
        let waits: Vec<Ask> = Ask::ALL.into_iter().filter(|a| far.polls.next(&[*a], BASE, from) > from + BASE).collect();
        assert_eq!(waits, want, "{cmds}");
    }
}
