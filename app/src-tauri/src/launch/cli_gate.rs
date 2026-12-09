//! 終端服務指令（`wezterm cli`）的統一出口（#2424 D）。
//! 終端服務間歇性變慢時，ASN 每次都另開一個 cli 子程序、逾時就砍，沒有排隊也沒有節流，會越轟炸越慢。
//! 這裡只管三件事，不碰指令本身的內容：
//! 1. 同一個連線檔同時最多 [`MAX_CONCURRENT`] 條指令在跑，其餘排隊等（有上限，等不到就不送）。
//!    背景的例行工作（讀畫面、掃已結束的窗格）最多只佔 [`ROUTINE_MAX`] 條，永遠留位子給使用者動作與接回。
//! 2. 任何一條指令逾時或連不上後，例行工作暫停一小段時間（連續失敗越停越久）；
//!    使用者動作（按允許、看畫面、開窗、接回、關窗格…）不受暫停影響（但仍要排隊）。
//!    「例行」由呼叫端用 [`routine`] 明確標出來，不看子指令名。
//!    例外：呼叫端用 [`not_up_yet`] 標明「終端服務本來就還沒起來」時，連不上（cli 非 0 結束）是預期的答案，不暫停也不記失敗。
//! 3. 每次逾時或失敗在 ui.log 寫一行：子指令名、耗時、結果。不寫畫面內容、不寫完整參數。
//!
//! 另外只計數、不影響上面任何判斷（#2460）：每 10 分鐘一行 `cli-gate …` 進 ui.log，依來源（[`source`] 標記）分開數實際下出去的次數，
//! 連同被略過、排隊逾時、夥伴畫面監看被自己配額擋掉的次數。新增會下終端指令的呼叫來源時，要用 [`source`] 標，不然算進「其他」。
//!
//! 呼叫點只有 `RealRunner::run`／`run_clean`（見 wezterm.rs）：所有 cli 都從那兩個函式出去。
//! 正式與測試走同一條程式碼：閘門的各項上限都由建構時注入（[`Limits`]），[`Limits::production`] 只回正式值。
#![cfg(desktop)]

use super::wezterm::{RunOutput, CANNOT_RUN};
use crate::key_tables::MuxSocketMap;
use std::cell::Cell;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 同一個連線檔同時在跑的 cli 上限
pub const MAX_CONCURRENT: usize = 2;
/// 其中例行工作最多佔幾條（其餘位子永遠留給非例行的指令）
pub const ROUTINE_MAX: usize = 1;
/// 排隊最久等多久（比單條 cli 的逾時長一點，前面兩條都逾時之後下一條還輪得到）
pub const QUEUE_WAIT: Duration = Duration::from_secs(20);
/// 例行工作暫停的起始長度，連續失敗每次加倍
pub const COOL_BASE: Duration = Duration::from_secs(30);
/// 暫停的長度上限
pub const COOL_MAX: Duration = Duration::from_secs(300);
/// 排隊等不到位子時錯誤訊息的開頭（呼叫端靠它分辨「這條指令根本沒送出」）
pub const QUEUE_TIMEOUT: &str = "終端服務忙碌";
/// 例行工作被暫停時錯誤訊息的開頭
pub const SKIPPED: &str = "終端服務剛才沒有回應，暫時略過讀畫面";

/// 這個錯誤訊息代表「指令根本沒有送出去」（執行檔起不來、排隊等不到、被暫停略過）：
/// 窗格不可能因此被開出來，開窗那一邊可以放心當作沒開；
/// 它也**不是**「終端服務沒有回應」的證據：連線測試、卡死處置都不能因此當成服務掛了
pub fn not_sent(e: &str) -> bool {
    e.starts_with(CANNOT_RUN) || e.starts_with(QUEUE_TIMEOUT) || e.starts_with(SKIPPED)
}

/// 這個錯誤是例行工作被暫停略過（呼叫端不要把它算成讀取失敗）
pub fn is_skipped(e: &str) -> bool {
    e.starts_with(SKIPPED)
}

/// 實際去跑 cli 那一步的失敗，分型別（不靠比對訊息文字）
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExecErr {
    /// 執行檔起不來（缺檔、被擋、權限）：這台電腦的問題，不是終端服務沒回應
    CannotRun(String),
    /// 逾時（已結束該子程序）
    Timeout(String),
    /// 其他（例如等待子程序失敗）
    Other(String),
}

impl ExecErr {
    pub fn into_message(self) -> String {
        match self {
            ExecErr::CannotRun(m) | ExecErr::Timeout(m) | ExecErr::Other(m) => m,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// 同時在跑的上限
    pub max: usize,
    /// 其中例行工作最多幾條（要比 `max` 小，才留得出位子給非例行）
    pub routine_max: usize,
    pub wait: Duration,
    pub cool_base: Duration,
    pub cool_max: Duration,
}

impl Limits {
    /// 正式值。只有這裡決定正式值，測試用自己建的 [`Limits`]，不靠 `cfg!(test)` 改行為
    pub fn production() -> Self {
        Limits { max: MAX_CONCURRENT, routine_max: ROUTINE_MAX, wait: QUEUE_WAIT, cool_base: COOL_BASE, cool_max: COOL_MAX }
    }

    /// 連續第 `streak` 次失敗後要暫停多久（第 1 次＝起始長度，之後加倍，最長 `cool_max`）
    pub fn cooldown(&self, streak: u32) -> Duration {
        if self.cool_base.is_zero() || streak == 0 {
            return Duration::ZERO;
        }
        let shift = (streak - 1).min(16);
        self.cool_base.saturating_mul(1u32 << shift).min(self.cool_max)
    }
}

#[derive(Default)]
struct Busy {
    /// 在跑的總數
    total: usize,
    /// 其中例行的
    routine: usize,
    /// 正在排隊等位子的
    waiting: usize,
}

#[derive(Default)]
struct State {
    busy: MuxSocketMap<Busy>,
    fails: MuxSocketMap<Fail>,
}

struct Fail {
    streak: u32,
    until: Instant,
}

pub struct CliGate {
    limits: Limits,
    state: Mutex<State>,
    cv: Condvar,
    clock: Box<dyn Fn() -> Instant + Send + Sync>,
    log: Box<dyn Fn(&str) + Send + Sync>,
    /// 統計（只計數；鎖裡不呼叫別的鎖、不寫 log）
    stats: Mutex<StatBook>,
    report_every: Duration,
}

/// 拿到位子的憑證：放掉（含 panic）就把位子還回去並叫醒排隊的
struct Slot<'a> {
    gate: &'a CliGate,
    key: String,
    routine: bool,
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        let mut st = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(b) = st.busy.get_mut(&self.key) {
            b.total = b.total.saturating_sub(1);
            if self.routine {
                b.routine = b.routine.saturating_sub(1);
            }
        }
        tidy(&mut st, &self.key);
        drop(st);
        self.gate.cv.notify_all();
    }
}

/// 沒有人在跑也沒有人在等就把這個連線檔的記錄收掉
fn tidy(st: &mut State, key: &str) {
    if st.busy.get(key).is_some_and(|b| b.total == 0 && b.waiting == 0) {
        st.busy.remove(key);
    }
}

thread_local! {
    static ROUTINE: Cell<bool> = const { Cell::new(false) };
    static NOT_UP_YET: Cell<bool> = const { Cell::new(false) };
}

/// 在 `f` 執行期間把本執行緒的 `flag` 設為真，出來就還原、panic 也還原
fn flagged<T>(flag: &'static std::thread::LocalKey<Cell<bool>>, f: impl FnOnce() -> T) -> T {
    struct Restore(&'static std::thread::LocalKey<Cell<bool>>, bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            self.0.with(|r| r.set(self.1));
        }
    }
    let _restore = Restore(flag, flag.with(|r| r.replace(true)));
    f()
}

/// 把 `f` 裡下的 cli 標成「例行」（背景讀畫面、掃已結束窗格這類背景工作）：
/// 終端服務剛逾時時會被暫停略過，而且最多佔 [`ROUTINE_MAX`] 個位子。
/// 其他（使用者按的、開窗、接回…）一律不要包，那些只排隊、不略過
pub fn routine<T>(f: impl FnOnce() -> T) -> T {
    flagged(&ROUTINE, f)
}

/// 把 `f` 裡下的 cli 標成「終端服務本來就還沒起來」（#2964：沒有起過、或剛起還在等它接受連線）：
/// cli 非 0 結束是預期的答案，不累加暫停、不寫失敗紀錄。逾時、起不來、等子程序出錯照常算
pub fn not_up_yet<T>(f: impl FnOnce() -> T) -> T {
    flagged(&NOT_UP_YET, f)
}

fn in_routine() -> bool {
    ROUTINE.with(Cell::get)
}

/// 這條 cli 是誰下的（只用來統計，不影響任何排隊、略過、逾時的判斷）。沒標＝「其他」（使用者動作、開窗、send-text…）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// 夥伴畫面監看（asn-screen-watch）
    ScreenWatch,
    /// 終端監看（asn-mux-watch：掃已結束的窗格）
    MuxWatch,
    /// 看畫面視窗的讀取
    View,
}

thread_local! {
    static SOURCE: Cell<Option<Source>> = const { Cell::new(None) };
}

/// 把 `f` 裡下的 cli 標上來源，只影響統計。出來就還原、panic 也還原。
/// 新增一個會下終端指令的呼叫來源時，要在這裡標，不然會被算進「其他」
pub fn source<T>(s: Source, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<Source>);
    impl Drop for Restore {
        fn drop(&mut self) {
            SOURCE.with(|r| r.set(self.0));
        }
    }
    let _restore = Restore(SOURCE.with(|r| r.replace(Some(s))));
    f()
}

fn current_source() -> Option<Source> {
    SOURCE.with(Cell::get)
}

/// 統計的寫出間隔
pub const REPORT_EVERY: Duration = Duration::from_secs(600);

/// 一段時間內各來源實際下出去的 cli 次數，以及被擋掉的次數
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Stats {
    pub screen_watch: u64,
    pub mux_watch: u64,
    pub list: u64,
    pub view: u64,
    pub other: u64,
    /// 夥伴畫面監看自己每分鐘配額擋掉的輪數（跟 screen-watch 那行的 capped 同一個數）
    pub capped: u64,
    /// 例行工作被暫停略過（沒送出）
    pub skipped: u64,
    /// 排隊等不到位子（沒送出）
    pub queue_timeout: u64,
}

impl Stats {
    pub fn calls(&self) -> u64 {
        self.screen_watch + self.mux_watch + self.list + self.view + self.other
    }

    /// 子指令是 list 就算 list，不管誰下的；其餘看來源標記，沒標算其他
    fn add_call(&mut self, sub: &str, src: Option<Source>) {
        match (sub, src) {
            ("list", _) => self.list += 1,
            (_, Some(Source::ScreenWatch)) => self.screen_watch += 1,
            (_, Some(Source::MuxWatch)) => self.mux_watch += 1,
            (_, Some(Source::View)) => self.view += 1,
            (_, None) => self.other += 1,
        }
    }

    /// 寫進 ui.log 的那一行內文（格式固定）
    pub fn line(&self, secs: u64) -> String {
        format!(
            "cli-gate secs={secs} calls={} screen-watch={} mux-watch={} list={} view={} other={} capped={} skipped={} queue_timeout={}",
            self.calls(),
            self.screen_watch,
            self.mux_watch,
            self.list,
            self.view,
            self.other,
            self.capped,
            self.skipped,
            self.queue_timeout
        )
    }
}

struct StatBook {
    cur: Stats,
    since: Instant,
}

/// 從參數裡取出 cli 的子指令名（`[--config x] cli --no-auto-start <子指令> …`）；不是 cli 呼叫＝None
pub fn sub_of(args: &[String]) -> Option<&str> {
    let i = args.iter().position(|a| a == "cli")?;
    args[i + 1..].iter().map(String::as_str).find(|a| !a.starts_with("--"))
}

/// stderr 看起來是「連不上終端服務」（不是「找不到那個窗格」這類服務有回應的失敗）
fn looks_unreachable(stderr: &str) -> bool {
    let s = stderr.to_lowercase();
    ["failed to connect", "connection", "os error", "timed out", "timeout", "broken pipe"].iter().any(|m| s.contains(m))
}

/// 逾時或失敗那一行 log 的內文：只有子指令名、耗時、結果（不含畫面內容與完整參數）
pub fn fail_line(sub: &str, ms: u128, what: &str, pause: Option<Duration>) -> String {
    let mut line = format!("終端服務指令 {sub} {what}（耗時 {ms} 毫秒）");
    if let Some(p) = pause {
        line.push_str(&format!("，例行讀畫面暫停 {} 秒", p.as_secs()));
    }
    line
}

impl CliGate {
    pub fn new(limits: Limits) -> Self {
        Self::with(limits, Box::new(Instant::now), Box::new(|l| super::term::view_log(l)))
    }

    pub fn with(limits: Limits, clock: Box<dyn Fn() -> Instant + Send + Sync>, log: Box<dyn Fn(&str) + Send + Sync>) -> Self {
        let since = clock();
        Self { limits, state: Mutex::new(State::default()), cv: Condvar::new(), clock, log, stats: Mutex::new(StatBook { cur: Stats::default(), since }), report_every: REPORT_EVERY }
    }

    fn bump(&self, f: impl FnOnce(&mut Stats)) {
        f(&mut self.stats.lock().unwrap_or_else(|e| e.into_inner()).cur);
    }

    /// 夥伴畫面監看這一輪被自己的每分鐘配額擋掉了 `n` 輪（`n`＝0 不記）；順便看該不該寫統計
    pub fn add_capped(&self, n: u64) {
        self.bump(|s| s.capped += n);
        self.maybe_report();
    }

    /// 離上次寫已經過了 [`REPORT_EVERY`] 就寫一行並歸零。鎖只用來取出數字，log 在鎖外寫
    fn maybe_report(&self) {
        let now = (self.clock)();
        let line = {
            let mut b = self.stats.lock().unwrap_or_else(|e| e.into_inner());
            let elapsed = now.saturating_duration_since(b.since);
            if elapsed < self.report_every {
                return;
            }
            let line = b.cur.line(elapsed.as_secs());
            b.cur = Stats::default();
            b.since = now;
            line
        };
        (self.log)(&line);
    }

    /// 目前累計的統計（測試與除錯用）
    pub fn stats(&self) -> Stats {
        self.stats.lock().unwrap_or_else(|e| e.into_inner()).cur
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 這個連線檔的例行工作還要暫停多久（沒有暫停＝None）
    pub fn cooldown_left(&self, key: &str) -> Option<Duration> {
        let st = self.lock();
        let f = st.fails.get(key)?;
        let now = (self.clock)();
        (f.until > now).then(|| f.until - now)
    }

    /// 所有連線檔裡最長的暫停還剩多久（都沒有暫停＝None）。背景重試用：暫停期間連 list 都先不叫
    pub fn longest_cooldown(&self) -> Option<Duration> {
        let st = self.lock();
        let now = (self.clock)();
        st.fails.values().filter_map(|f| (f.until > now).then(|| f.until - now)).max()
    }

    /// 這個連線檔現在有幾條在排隊等位子
    pub fn waiting(&self, key: &str) -> usize {
        self.lock().busy.get(key).map_or(0, |b| b.waiting)
    }

    /// 排隊、執行、記結果。`routine`＝這條是背景例行工作（見 [`routine`]）。`exec` 才是真的去跑 cli 的那一步
    pub fn run(&self, key: &str, sub: &str, routine: bool, exec: impl FnOnce() -> Result<RunOutput, ExecErr>) -> Result<RunOutput, String> {
        self.maybe_report();
        if routine {
            if let Some(left) = self.cooldown_left(key) {
                self.bump(|s| s.skipped += 1);
                return Err(format!("{SKIPPED}（約 {} 秒後再試）", left.as_secs() + 1));
            }
        }
        let slot = match self.acquire(key, sub, routine) {
            Ok(slot) => slot,
            Err(e) => {
                self.bump(|s| s.queue_timeout += 1);
                return Err(e);
            }
        };
        let src = current_source();
        self.bump(|s| s.add_call(sub, src));
        let t0 = Instant::now();
        let r = exec();
        // 先還位子、再記 log／狀態：寫檔慢不能佔著位子
        drop(slot);
        self.note(key, sub, t0.elapsed().as_millis(), &r);
        r.map_err(ExecErr::into_message)
    }

    fn acquire(&self, key: &str, sub: &str, routine: bool) -> Result<Slot<'_>, String> {
        let deadline = Instant::now() + self.limits.wait;
        let mut st = self.lock();
        let mut waiting = false;
        loop {
            let b = st.busy.entry(key.to_string()).or_default();
            if b.total < self.limits.max && (!routine || b.routine < self.limits.routine_max) {
                b.total += 1;
                b.routine += usize::from(routine);
                b.waiting = b.waiting.saturating_sub(usize::from(waiting));
                return Ok(Slot { gate: self, key: key.to_string(), routine });
            }
            let now = Instant::now();
            if now >= deadline {
                b.waiting = b.waiting.saturating_sub(usize::from(waiting));
                tidy(&mut st, key);
                drop(st);
                (self.log)(&format!("終端服務指令 {sub} 排隊 {} 秒仍輪不到，這次沒有送出", self.limits.wait.as_secs()));
                return Err(format!("{QUEUE_TIMEOUT}，排隊 {} 秒仍輪不到，這次沒有送出", self.limits.wait.as_secs()));
            }
            if !waiting {
                b.waiting += 1;
                waiting = true;
            }
            st = self.cv.wait_timeout(st, deadline - now).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    /// 記這一條的結果：成功或服務有回應就清掉連續失敗；逾時或連不上就累計並暫停例行工作。失敗一律寫一行 log
    fn note(&self, key: &str, sub: &str, ms: u128, r: &Result<RunOutput, ExecErr>) {
        match r {
            Ok(o) if o.success => self.clear(key),
            Ok(_) if NOT_UP_YET.with(Cell::get) => {}
            Ok(o) => {
                let code = o.code.map_or("無結束碼".to_string(), |c| format!("結束碼 {c}"));
                // 服務有回（例如找不到那個窗格）不算它沒回應；stderr 只拿來判斷、不寫進 log
                let pause = looks_unreachable(&o.stderr).then(|| self.mark(key)).flatten();
                if pause.is_none() {
                    self.clear(key);
                }
                (self.log)(&fail_line(sub, ms, &format!("失敗（{code}）"), pause));
            }
            // 執行檔起不來是這台電腦的問題，不是終端服務沒回應：只記一行，不暫停
            Err(ExecErr::CannotRun(_)) => (self.log)(&fail_line(sub, ms, "起不來", None)),
            Err(e) => {
                let what = if matches!(e, ExecErr::Timeout(_)) { crate::err_code::TIMED_OUT } else { "出錯" };
                let pause = self.mark(key);
                (self.log)(&fail_line(sub, ms, what, pause));
            }
        }
    }

    fn clear(&self, key: &str) {
        self.lock().fails.remove(key);
    }

    /// 連續失敗加一，回這次要暫停多久（沒開暫停＝None）
    fn mark(&self, key: &str) -> Option<Duration> {
        let mut st = self.lock();
        let streak = st.fails.get(key).map_or(0, |f| f.streak) + 1;
        let pause = self.limits.cooldown(streak);
        let until = (self.clock)() + pause;
        st.fails.insert(key.to_string(), Fail { streak, until });
        (!pause.is_zero()).then_some(pause)
    }
}

/// 正式用的全域閘門（同一個 ASN 行程裡所有 cli 共用）
pub fn global() -> &'static CliGate {
    static G: OnceLock<CliGate> = OnceLock::new();
    G.get_or_init(|| CliGate::new(Limits::production()))
}

/// `RealRunner` 的出口：是 `cli` 呼叫而且帶了連線檔才排隊；其他（`--version` 之類不碰終端服務的）直接執行
pub fn gated(args: &[String], env: &crate::env_table::EnvVars, exec: impl FnOnce() -> Result<RunOutput, ExecErr>) -> Result<RunOutput, String> {
    gated_with(global(), args, env, exec)
}

/// 同 [`gated`]，閘門由呼叫端給（測試用自己建的閘門）
pub fn gated_with(gate: &CliGate, args: &[String], env: &crate::env_table::EnvVars, exec: impl FnOnce() -> Result<RunOutput, ExecErr>) -> Result<RunOutput, String> {
    match (sub_of(args), env.get("WEZTERM_UNIX_SOCKET")) {
        (Some(sub), Some(sock)) => gate.run(sock, sub, in_routine(), exec),
        _ => exec().map_err(ExecErr::into_message),
    }
}

#[cfg(test)]
mod tests;
