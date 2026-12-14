//! 額度背景迴圈「卡住也要留得下旁證」（#3197）：
//! - 每一輪讀取有時限：超過就記一行、迴圈繼續；卡住的那條阻塞執行緒殺不掉，只好留著，而且在它回來之前不另開新的（不堆積）。
//! - 略過的原因（切換中、對不上、登入變了）不再有沉默的：每種原因第一次、之後每小時各記一行，附累計次數與連續分鐘數。
//! - 看門狗：一陣子沒有任何一輪跑完，另一個輕量計時器記一行（附退避閘與帳號鎖的狀態），限速。
//!
//! 診斷只進 log（`log` 參數，正式是 ui.log 那一個出口），畫面不動；不含信箱、權杖，只有數字與固定名字。
use super::*;
use claude_accounts::HoldInfo;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 帳號鎖被同一個人佔超過這麼久就多記一行
pub(super) const HELD_LONG: Duration = Duration::from_secs(30);
const HOUR: Duration = Duration::from_secs(3600);

/// 迴圈的各種時限（正式值在 `REAL`，測試給短的）
#[derive(Clone, Copy)]
pub(super) struct Timing {
    /// 一輪讀取最久等多久
    pub tick_limit: Duration,
    /// 兩輪之間睡多久
    pub pause: Duration,
    /// 多久沒有任何一輪跑完，看門狗就記一行
    pub watch_after: Duration,
    /// 看門狗多久看一次
    pub watch_poll: Duration,
    /// 同一種提醒（卡住中、看門狗）最快多久再記一次
    pub note_every: Duration,
}

pub(super) const REAL: Timing = Timing {
    tick_limit: Duration::from_secs(60),
    pause: Duration::from_secs(60),
    watch_after: Duration::from_secs(15 * 60),
    watch_poll: Duration::from_secs(60),
    note_every: HOUR,
};

// ---------- 略過原因的記錄 ----------
fn skip_text(s: Skip) -> &'static str {
    match s {
        Skip::Switching => "帳號正在切換，或登入檔正被別的動作改",
        Skip::Mismatch => "憑證和目前登入的帳號對不上，可能正在切換",
        Skip::Changed => "查的過程中登入變了",
    }
}

fn hold_text(h: Option<HoldInfo>) -> String {
    match h {
        Some(h) => format!("；帳號鎖由 {} 持有，已 {} 秒", h.who, h.age.as_secs()),
        None => "；沒有記到帳號鎖的持有者".to_string(),
    }
}

/// 連續略過的記帳：同一個原因第一次記一行、之後每小時記一行（附累計次數與連續分鐘數）；原因改變就重新算
#[derive(Default)]
pub(super) struct SkipReport {
    reason: Option<Skip>,
    since_ms: i64,
    count: u64,
    last_note_ms: i64,
    /// 已經為哪一次帳號鎖佔用記過「超過 30 秒」
    over_seq: Option<u64>,
}

impl SkipReport {
    /// 這一輪略過了。回要寫進 log 的行（可能沒有）。`holder`＝此刻帳號鎖的持有者（只有 Switching 用得到）
    pub fn note(&mut self, skip: Skip, now_ms: i64, holder: Option<HoldInfo>) -> Vec<String> {
        let mut out = vec![];
        let who = if skip == Skip::Switching { hold_text(holder) } else { String::new() };
        if self.reason != Some(skip) {
            *self = SkipReport { reason: Some(skip), since_ms: now_ms, count: 1, last_note_ms: now_ms, over_seq: None };
            out.push(format!("額度讀取 Claude：這一輪沒查（{}）{who}", skip_text(skip)));
        } else {
            self.count += 1;
            if now_ms - self.last_note_ms >= HOUR.as_millis() as i64 {
                self.last_note_ms = now_ms;
                let mins = (now_ms - self.since_ms) / 60_000;
                out.push(format!("額度讀取 Claude：已連續 {mins} 分鐘沒查（{}），累計略過 {} 次{who}", skip_text(skip), self.count));
            }
        }
        if let Some(h) = holder.filter(|h| skip == Skip::Switching && h.age >= HELD_LONG && self.over_seq != Some(h.seq)) {
            self.over_seq = Some(h.seq);
            out.push(format!("額度讀取 Claude：帳號鎖被 {} 佔著超過 {} 秒（已 {} 秒）", h.who, HELD_LONG.as_secs(), h.age.as_secs()));
        }
        out
    }

    /// 這一輪有真的查（成功或失敗）：連續略過就此結束
    pub fn clear(&mut self) {
        *self = SkipReport::default();
    }
}

// ---------- 迴圈 ----------
fn gate_text(g: &Gate) -> String {
    // Gate 只有三個數字欄位（next_at、fails、rejected），沒有信箱與權杖，直接用除錯格式印
    format!("退避閘 {g:?}")
}

/// 迴圈與看門狗共用的「最近狀況」：只有數字。迴圈的 `Loop` 交給阻塞執行緒之後拿不到，所以閘的樣子另外存一份
struct Pulse {
    last_done: Instant,
    running_since: Option<Instant>,
    gate: Gate,
}

fn running_text(p: &Pulse) -> String {
    match p.running_since {
        Some(t) => format!("這一輪已跑 {} 秒還沒回來", t.elapsed().as_secs()),
        None => "目前沒有一輪在跑".to_string(),
    }
}

struct DogGuard(tokio::task::JoinHandle<()>);
impl Drop for DogGuard {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn watchdog(pulse: Arc<Mutex<Pulse>>, log: Arc<impl Fn(String) + Sync + Send + 'static>, t: Timing, busy: fn() -> bool) -> DogGuard {
    DogGuard(tokio::spawn(async move {
        let mut last_note: Option<Instant> = None;
        loop {
            tokio::time::sleep(t.watch_poll).await;
            let line = {
                let p = pulse.lock().unwrap_or_else(|e| e.into_inner());
                let idle = p.last_done.elapsed();
                (idle >= t.watch_after && last_note.is_none_or(|n| n.elapsed() >= t.note_every)).then(|| {
                    format!("額度讀取 Claude：已 {} 秒沒有任何一輪跑完（{}；busy={}；{}{}）", idle.as_secs(), running_text(&p), busy(), gate_text(&p.gate), hold_text(claude_accounts::lock_holder()))
                })
            };
            if let Some(line) = line {
                last_note = Some(Instant::now());
                log(line);
            }
        }
    }))
}

/// 迴圈本體。`make_net`＝每一輪（在阻塞執行緒裡）造一個查詢介面；`busy`＝帳號是否正在切換；`rounds`＝最多跑幾輪（測試用，正式 None＝一直跑）。
/// 每一輪的 `Loop` 交給阻塞執行緒；超過時限沒回來就記一行，把那個等待的把手留著：回來了就拿回 `Loop`（退避閘原封不動），
/// 還沒回來就這一輪不另開執行緒，每 `note_every` 記一行
pub(super) async fn run_rounds<L: Fn(String) + Sync + Send + 'static>(home: std::path::PathBuf, cfg_env: Option<std::ffi::OsString>, log: Arc<L>, t: Timing, make_net: Arc<dyn Fn() -> Box<dyn Net + Send> + Send + Sync>, busy: fn() -> bool, kicks: fn() -> u64, rounds: Option<u64>) {
    let pulse = Arc::new(Mutex::new(Pulse { last_done: Instant::now(), running_since: None, gate: Gate::default() }));
    let _dog = watchdog(pulse.clone(), log.clone(), t, busy);
    let mut lp = Loop::default();
    let mut pending: Option<tokio::task::JoinHandle<Loop>> = None;
    let mut last_note: Option<Instant> = None;
    let mut n = 0u64;
    loop {
        if rounds.is_some_and(|r| n >= r) {
            return;
        }
        n += 1;
        if let Some(h) = pending.take() {
            if h.is_finished() {
                let late = pulse.lock().unwrap_or_else(|e| e.into_inner()).running_since.map_or(0, |s| s.elapsed().as_secs());
                lp = h.await.unwrap_or_default();
                log(format!("額度讀取 Claude：卡住的那一輪終於回來了（共 {late} 秒），迴圈照常繼續"));
                let mut p = pulse.lock().unwrap_or_else(|e| e.into_inner());
                p.gate = lp.gate.clone();
                p.last_done = Instant::now();
                p.running_since = None;
            } else {
                if last_note.is_none_or(|x| x.elapsed() >= t.note_every) {
                    last_note = Some(Instant::now());
                    let p = pulse.lock().unwrap_or_else(|e| e.into_inner());
                    log(format!("額度讀取 Claude：上一輪還沒結束（{}），這一輪不另開執行緒；busy={}；{}", running_text(&p), busy(), gate_text(&p.gate)));
                }
                pending = Some(h);
                tokio::time::sleep(t.pause).await;
                continue;
            }
        }
        let (h, c, l, mk) = (home.clone(), cfg_env.clone(), log.clone(), make_net.clone());
        pulse.lock().unwrap_or_else(|e| e.into_inner()).running_since = Some(Instant::now());
        let mut moved = std::mem::take(&mut lp);
        let mut task = tokio::task::spawn_blocking(move || {
            let net = mk();
            moved.tick_at(kicks(), &h, c, crate::heartbeat::now_ms() as i64, &*net, &busy, &|s| l(s));
            moved
        });
        match tokio::time::timeout(t.tick_limit, &mut task).await {
            Ok(r) => {
                // 阻塞工作 panic：交出去的 Loop 沒了，用新的（退避閘歸零，下一輪照常查）
                lp = r.unwrap_or_default();
                let mut p = pulse.lock().unwrap_or_else(|e| e.into_inner());
                p.gate = lp.gate.clone();
                p.last_done = Instant::now();
                p.running_since = None;
            }
            Err(_) => {
                let p = pulse.lock().unwrap_or_else(|e| e.into_inner());
                log(format!("額度讀取 Claude：這一輪超過 {} 秒沒回來，迴圈照常繼續（卡住的執行緒留在背景）；busy={}；{}（閘為這一輪開始前的樣子）{}", t.tick_limit.as_secs(), busy(), gate_text(&p.gate), hold_text(claude_accounts::lock_holder())));
                last_note = Some(Instant::now());
                pending = Some(task);
            }
        }
        tokio::time::sleep(t.pause).await;
    }
}
