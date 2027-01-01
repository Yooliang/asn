//! #3197 的守門測試：額度背景迴圈被卡住的一輪拖死、略過沒有旁證。
//! 全走真的迴圈（`run_rounds`、`Loop::tick_at`）、真的 `LOCK`；「假網路永遠不回」是一個真的卡在條件變數上的 `Net`，不是假造的結果。
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering as Ord};
use std::sync::{Arc, Condvar, Mutex as StdMutex};
use std::time::Duration;

/// 一道門：關著時等的人一直等；打開才放行
struct Door(StdMutex<bool>, Condvar);
impl Door {
    fn new() -> Arc<Door> {
        Arc::new(Door(StdMutex::new(false), Condvar::new()))
    }
    fn open(&self) {
        *self.0.lock().unwrap() = true;
        self.1.notify_all();
    }
    fn wait(&self) {
        let mut g = self.0.lock().unwrap();
        while !*g {
            g = self.1.wait(g).unwrap();
        }
    }
}
/// 測試不管怎麼結束（含失敗）都把門打開，卡住的執行緒才收得掉
struct Opener(Arc<Door>);
impl Drop for Opener {
    fn drop(&mut self) {
        self.0.open();
    }
}

/// 查詢永遠不回的假網路（像卡死的網址解析）：門沒開就一直卡在 `profile`
struct Hang {
    asked: Arc<AtomicUsize>,
    door: Arc<Door>,
}
impl Net for Hang {
    fn profile(&self, _: &[u8]) -> Result<Value, HttpFail> {
        self.asked.fetch_add(1, Ord::SeqCst);
        self.door.wait();
        Err(HttpFail::Timeout)
    }
    fn usage(&self, _: &[u8]) -> Result<Value, HttpFail> {
        Err(HttpFail::Timeout)
    }
}

fn never_busy() -> bool {
    false
}
fn always_busy() -> bool {
    true
}

fn home() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(d.path().join(".claude")).unwrap();
    let cred = json!({ "claudeAiOauth": { "accessToken": "FAKE-ACCESS-3197", "refreshToken": "FAKE-R-3197", "expiresAt": 4_000_000_000_000i64 } });
    std::fs::write(claude_accounts::cred_path(d.path()), cred.to_string()).unwrap();
    std::fs::write(d.path().join(".claude.json"), json!({ "oauthAccount": { "accountUuid": "u-1", "emailAddress": "a@x.test" } }).to_string()).unwrap();
    d
}

type Lines = Arc<StdMutex<Vec<String>>>;

struct Rig {
    _home: tempfile::TempDir,
    asked: Arc<AtomicUsize>,
    nets: Arc<AtomicUsize>,
    door: Arc<Door>,
    _opener: Opener,
    lines: Lines,
}

impl Rig {
    fn new() -> Rig {
        let door = Door::new();
        Rig { _home: home(), asked: Arc::new(AtomicUsize::new(0)), nets: Arc::new(AtomicUsize::new(0)), _opener: Opener(door.clone()), door, lines: Arc::new(StdMutex::new(vec![])) }
    }
    /// 跑 `rounds` 輪；外面再包 8 秒的保險，迴圈被卡死就在這裡紅燈，不會讓測試掛住
    async fn run(&self, t: stall::Timing, rounds: u64) -> bool {
        let (asked, nets, door) = (self.asked.clone(), self.nets.clone(), self.door.clone());
        let make: Arc<dyn Fn() -> Box<dyn Net + Send> + Send + Sync> = Arc::new(move || {
            nets.fetch_add(1, Ord::SeqCst);
            Box::new(Hang { asked: asked.clone(), door: door.clone() })
        });
        let w = self.lines.clone();
        let log = Arc::new(move |s: String| w.lock().unwrap().push(s));
        tokio::time::timeout(Duration::from_secs(8), stall::run_rounds(self._home.path().to_path_buf(), None, log, t, make, never_busy, || 0, Some(rounds))).await.is_ok()
    }
    async fn run_until_back(&self, on_open: fn()) -> bool {
        let (door, lines) = (self.door.clone(), self.lines.clone());
        let stuck = async {
            while !lines.lock().unwrap().iter().any(|l| l.contains("沒回來")) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            door.open();
            on_open();
            while self.with("終於回來了") == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        };
        tokio::select! {
            _ = self.run(quick(), u64::MAX) => false,
            _ = stuck => true,
        }
    }
    fn with(&self, key: &str) -> usize {
        self.lines.lock().unwrap().iter().filter(|l| l.contains(key)).count()
    }
}

fn quick() -> stall::Timing {
    stall::Timing { tick_limit: Duration::from_millis(150), pause: Duration::from_millis(20), watch_after: Duration::from_secs(3600), watch_poll: Duration::from_secs(3600), note_every: Duration::from_secs(3600) }
}

// ---------- 1：卡住的一輪不能拖死迴圈、也不能堆積 ----------
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 一輪讀取永遠不回_迴圈記一行後照常轉_不另開新的執行緒() {
    let rig = Rig::new();
    assert!(rig.run(quick(), 30).await, "迴圈被卡住的一輪拖死了：沒有逾時就會永遠停在等待");
    assert_eq!(rig.with("沒回來"), 1, "逾時只記一行：{:?}", rig.lines.lock().unwrap());
    let l = rig.lines.lock().unwrap().iter().find(|l| l.contains("沒回來")).cloned().unwrap();
    assert!(l.contains("busy=false") && l.contains("退避閘"), "要附 busy 與退避閘的數字：{l}");
    assert!(!l.contains('@'), "不放信箱：{l}");
    assert_eq!(rig.nets.load(Ord::SeqCst), 1, "上一輪還沒回來就不另開阻塞執行緒（30 輪只開過一條）");
    assert_eq!(rig.asked.load(Ord::SeqCst), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 卡住很久之後每小時才再提一次_不洗版() {
    let rig = Rig::new();
    let t = stall::Timing { note_every: Duration::from_millis(250), ..quick() };
    let t0 = std::time::Instant::now();
    assert!(rig.run(t, 40).await);
    let most = t0.elapsed().as_millis() as usize / 250;
    let n = rig.with("上一輪還沒結束");
    assert!((2..=most).contains(&n), "每隔 250 毫秒最多提醒一次、不是每輪都寫：{n}，最多 {most}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 卡住的一輪後來回來了_拿回原本的_Loop_退避閘不歸零() {
    let rig = Rig::new();
    assert!(rig.run_until_back(|| ()).await, "{:?}", rig.lines.lock().unwrap());
    assert_eq!(rig.asked.load(Ord::SeqCst), 1, "若換成全新的 Loop，退避閘歸零，會立刻又查一次");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 卡住的一輪後來回來了_別處切換帳號也不會讓退避閘歸零() {
    let rig = Rig::new();
    assert!(rig.run_until_back(super::kick).await, "{:?}", rig.lines.lock().unwrap());
    assert_eq!(rig.asked.load(Ord::SeqCst), 1, "全域的切換次數不歸測試的迴圈管：別處切換帳號，這邊的退避閘不該歸零");
}

// ---------- 3：看門狗 ----------
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 看門狗_很久沒有任何一輪跑完就記一行_限速() {
    let rig = Rig::new();
    let t = stall::Timing { watch_after: Duration::from_millis(300), watch_poll: Duration::from_millis(40), ..quick() };
    assert!(rig.run(t, 45).await);
    assert_eq!(rig.with("沒有任何一輪跑完"), 1, "看門狗只記一行（限速）：{:?}", rig.lines.lock().unwrap());
    let l = rig.lines.lock().unwrap().iter().find(|l| l.contains("沒有任何一輪跑完")).cloned().unwrap();
    assert!(l.contains("busy=") && l.contains("退避閘") && l.contains("還沒回來"), "要附 busy、閘與這一輪的狀況：{l}");
}

// ---------- 2：略過的原因不再沉默 ----------
fn lines() -> (Lines, impl Fn(String) + Sync) {
    let v: Lines = Arc::new(StdMutex::new(vec![]));
    let w = v.clone();
    (v, move |s: String| w.lock().unwrap().push(s))
}

const T0: i64 = 1_792_843_200_000;

#[test]
fn 一直在切換中_第一次與每小時都記一行_附累計次數與連續分鐘() {
    let h = home();
    let (l, log) = lines();
    let mut lp = Loop::default();
    let net = Hang { asked: Arc::new(AtomicUsize::new(0)), door: Door::new() };
    for m in 0..=125 {
        assert!(!lp.tick_at(0, h.path(), None, T0 + m * 60_000, &net, &always_busy, &log));
    }
    let v = l.lock().unwrap().clone();
    assert_eq!(v.len(), 3, "第 0、60、120 分鐘各一行：{v:?}");
    assert!(v[0].contains("帳號正在切換"), "{}", v[0]);
    assert!(v[1].contains("已連續 60 分鐘") && v[1].contains("累計略過 61 次"), "{}", v[1]);
    assert!(v[2].contains("已連續 120 分鐘"), "{}", v[2]);
    assert_eq!(net.asked.load(Ord::SeqCst), 0, "略過不連網");
}

#[test]
fn 略過原因改變就重新算_有查過就結束連續() {
    let mut r = stall::SkipReport::default();
    assert_eq!(r.note(Skip::Switching, T0, None).len(), 1);
    assert_eq!(r.note(Skip::Switching, T0 + 60_000, None).len(), 0);
    assert_eq!(r.note(Skip::Mismatch, T0 + 120_000, None).len(), 1, "原因變了，當成新的一段");
    assert_eq!(r.note(Skip::Mismatch, T0 + 180_000, None).len(), 0);
    r.clear();
    assert_eq!(r.note(Skip::Mismatch, T0 + 240_000, None).len(), 1, "中間有查過，再略過就重新記");
}

// ---------- 4：帳號鎖是誰佔著 ----------
#[test]
fn 切換中的略過行帶著是誰佔著鎖_真的鎖() {
    let h = home();
    let (l, log) = lines();
    let mut lp = Loop::default();
    let net = Hang { asked: Arc::new(AtomicUsize::new(0)), door: Door::new() };
    let (_g, _q) = claude_accounts::lock_for_test("test_hold");
    assert!(!lp.tick_at(0, h.path(), None, T0, &net, &claude_accounts::switch_busy, &log), "真的鎖被佔著：這一輪略過");
    let v = l.lock().unwrap().clone();
    assert_eq!(v.len(), 1, "{v:?}");
    assert!(v[0].contains("test_hold") && v[0].contains("已 0 秒"), "要寫出誰、多久：{}", v[0]);
}

#[test]
fn 帳號鎖被同一次佔用超過三十秒_只多記一行() {
    use claude_accounts::HoldInfo;
    let held = |secs, seq| Some(HoldInfo { who: "local_switch", age: Duration::from_secs(secs), seq });
    let mut r = stall::SkipReport::default();
    assert_eq!(r.note(Skip::Switching, T0, held(5, 1)).len(), 1, "才 5 秒：只有第一次的略過行");
    let v = r.note(Skip::Switching, T0 + 60_000, held(65, 1));
    assert_eq!(v.len(), 1, "{v:?}");
    assert!(v[0].contains("local_switch") && v[0].contains("超過 30 秒") && v[0].contains("已 65 秒"), "{}", v[0]);
    assert_eq!(r.note(Skip::Switching, T0 + 120_000, held(125, 1)).len(), 0, "同一次佔用只記一次");
    assert_eq!(r.note(Skip::Switching, T0 + 180_000, held(40, 2)).len(), 1, "換了一次佔用，再記");
}
