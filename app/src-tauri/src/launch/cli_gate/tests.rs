use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Barrier, Mutex};

fn ok() -> Result<RunOutput, ExecErr> {
    Ok(RunOutput { success: true, stdout: "ok".into(), stderr: String::new(), code: Some(0) })
}
fn timeout() -> Result<RunOutput, ExecErr> {
    Err(ExecErr::Timeout("WezTerm 指令逾時（15 秒），已結束該子行程".into()))
}

struct Fake {
    t0: Instant,
    skew: Arc<Mutex<Duration>>,
    lines: Arc<Mutex<Vec<String>>>,
}
impl Fake {
    fn gate(limits: Limits) -> (CliGate, Fake) {
        let f = Fake { t0: Instant::now(), skew: Arc::new(Mutex::new(Duration::ZERO)), lines: Arc::new(Mutex::new(Vec::new())) };
        let (t0, skew, lines) = (f.t0, f.skew.clone(), f.lines.clone());
        let g = CliGate::with(limits, Box::new(move || t0 + *skew.lock().unwrap()), Box::new(move |l| lines.lock().unwrap().push(l.to_string())));
        (g, f)
    }
    fn advance(&self, d: Duration) {
        *self.skew.lock().unwrap() += d;
    }
    fn lines(&self) -> Vec<String> {
        self.lines.lock().unwrap().clone()
    }
}

/// 測試用的限制：最多 `max` 條、其中例行 `routine_max` 條、排隊最久 `wait_ms`
fn lim(max: usize, routine_max: usize, wait_ms: u64) -> Limits {
    Limits { max, routine_max, wait: Duration::from_millis(wait_ms), cool_base: Duration::from_secs(30), cool_max: Duration::from_secs(300) }
}

/// 放掉時（含測試中途 panic）送出 `n` 個放行訊號，免得卡在等放行的執行緒讓 `thread::scope` 永遠收不了尾
struct Release(std::sync::mpsc::Sender<()>, usize);
impl Drop for Release {
    fn drop(&mut self) {
        for _ in 0..self.1 {
            let _ = self.0.send(());
        }
    }
}

/// 等到條件成立（只用 yield，不靠固定睡多久；最多等 10 秒，之後讓測試失敗而不是卡住）
fn spin_until(what: &str, cond: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(10);
    while !cond() {
        assert!(Instant::now() < end, "等不到：{what}");
        std::thread::yield_now();
    }
}

#[test]
fn 取子指令名_跳過_config_與_no_auto_start() {
    let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(sub_of(&a(&["cli", "--no-auto-start", "get-text", "--pane-id", "7"])), Some("get-text"));
    assert_eq!(sub_of(&a(&["--config", "initial_cols=120", "cli", "--no-auto-start", "spawn", "--new-window"])), Some("spawn"));
    assert_eq!(sub_of(&a(&["--version"])), None);
}

/// 決定項 (a)：正式值只由 `production()` 回，不因為編譯成測試而改變（拿掉會紅：例如又把暫停起始值在測試時設成 0）
#[test]
fn 正式值_釘住_暫停永遠不是零() {
    let p = Limits::production();
    assert_eq!(p, Limits { max: 2, routine_max: 1, wait: Duration::from_secs(20), cool_base: Duration::from_secs(30), cool_max: Duration::from_secs(300) });
    assert!(!p.cool_base.is_zero() && p.routine_max < p.max, "要有暫停，而且要留位子給非例行");
    assert_eq!(p.cooldown(1), Duration::from_secs(30));
}

#[test]
fn 排隊_同一個連線檔同時最多兩條_第三條等不到就不送() {
    let (g, f) = Fake::gate(lim(2, 1, 100));
    let both_in = Arc::new(Barrier::new(3)); // 兩條在跑＋主執行緒
    let (release_tx, release_rx) = channel::<()>();
    let release_rx = Mutex::new(release_rx);
    std::thread::scope(|s| {
        let _release = Release(release_tx, 2);
        for _ in 0..2 {
            let (g, b, rx) = (&g, both_in.clone(), &release_rx);
            s.spawn(move || {
                let r = g.run("k", "list", false, || {
                    b.wait();
                    let _ = rx.lock().unwrap().recv();
                    ok()
                });
                assert!(r.is_ok());
            });
        }
        both_in.wait(); // 兩條都真的在跑了（證明同時可以兩條）
        let ran = AtomicUsize::new(0);
        let e = g
            .run("k", "list", false, || {
                ran.fetch_add(1, Ordering::SeqCst);
                ok()
            })
            .unwrap_err();
        assert!(e.starts_with(QUEUE_TIMEOUT) && not_sent(&e), "{e}");
        assert_eq!(ran.load(Ordering::SeqCst), 0, "排隊逾時時不能另外開程序去跑");
        assert!(f.lines().iter().any(|l| l.contains("list") && l.contains("排隊")), "{:?}", f.lines());
    });
}

#[test]
fn 排隊_不同連線檔各算各的() {
    let (g, _f) = Fake::gate(lim(1, 1, 100));
    let (started_tx, started_rx) = channel::<()>();
    let (release_tx, release_rx) = channel::<()>();
    std::thread::scope(|s| {
        let _release = Release(release_tx, 1);
        let gr = &g;
        s.spawn(move || {
            gr.run("a", "list", false, || {
                started_tx.send(()).unwrap();
                let _ = release_rx.recv();
                ok()
            })
            .unwrap();
        });
        started_rx.recv().unwrap();
        assert!(g.run("b", "list", false, ok).is_ok(), "a 佔滿了，b 照樣進得去");
        assert!(g.run("a", "list", false, ok).is_err(), "同一個連線檔 a 滿了就是滿了");
    });
}

#[test]
fn 位子會還回去_出錯與逾時的指令也不會卡住後面() {
    let (g, _f) = Fake::gate(lim(1, 1, 200));
    for _ in 0..3 {
        let _ = g.run("k", "list", false, timeout);
    }
    assert!(g.run("k", "spawn", false, ok).is_ok());
}

/// M5：RAII——執行的那一步 panic，位子也要還回去
#[test]
fn 位子會還回去_執行中_panic_也一樣() {
    let (g, _f) = Fake::gate(lim(1, 1, 200));
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| g.run("k", "list", false, || -> Result<RunOutput, ExecErr> { panic!("假的當掉") })));
    assert!(r.is_err(), "panic 照常往上傳");
    assert!(g.run("k", "spawn", false, ok).is_ok(), "位子沒還回去的話，這裡會排隊逾時");
    assert_eq!(g.waiting("k"), 0);
}

/// H2：兩個位子被慢的例行讀畫面佔住時，使用者動作仍進得去。拿掉「例行最多一條」會紅（第二條例行也拿到位子，永遠沒有在等的）
#[test]
fn 位子分配_慢的例行讀畫面最多佔一個_開窗與接回照樣進得去() {
    let (g, _f) = Fake::gate(lim(2, 1, 10_000));
    let (started_tx, started_rx) = channel::<()>();
    let (release_tx, release_rx) = channel::<()>();
    std::thread::scope(|s| {
        let _release = Release(release_tx, 1);
        let gr = &g;
        // 第一條慢的例行：佔住一個位子
        s.spawn(move || {
            gr.run("k", "get-text", true, || {
                started_tx.send(()).unwrap();
                let _ = release_rx.recv();
                ok()
            })
            .unwrap();
        });
        started_rx.recv().unwrap();
        // 第二條例行：不能再佔位子，只能排隊
        s.spawn(move || {
            gr.run("k", "get-text", true, ok).unwrap();
        });
        spin_until("第二條例行讀畫面在排隊", || g.waiting("k") == 1);
        // 這時開窗、接回要用的 list、關窗格都要立刻進得去
        for sub in ["spawn", "list", "kill-pane", "send-text"] {
            assert!(g.run("k", sub, false, ok).is_ok(), "{sub} 不能被例行讀畫面擋住");
        }
    });
    assert_eq!(g.waiting("k"), 0);
}

#[test]
fn 最近失敗_逾時後例行工作略過_使用者動作照跑() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    assert!(g.run("k", "get-text", true, timeout).is_err());
    let ran = AtomicUsize::new(0);
    let e = g
        .run("k", "get-text", true, || {
            ran.fetch_add(1, Ordering::SeqCst);
            ok()
        })
        .unwrap_err();
    assert!(e.starts_with(SKIPPED) && not_sent(&e) && is_skipped(&e), "{e}");
    assert_eq!(ran.load(Ordering::SeqCst), 0, "暫停期間例行的不能真的去讀");
    // X2：非例行的就算也是 get-text（按允許、代答、看畫面前都先讀畫面）也要照送
    for sub in ["get-text", "spawn", "list", "kill-pane", "send-text", "set-tab-title"] {
        assert!(g.run("k", sub, false, ok).is_ok(), "{sub} 是使用者動作或接回，不受暫停影響");
    }
    assert!(g.run("other", "get-text", true, ok).is_ok(), "別的連線檔不受影響");
    f.advance(Duration::from_secs(31));
    assert!(g.run("k", "get-text", true, ok).is_ok(), "暫停過了就恢復");
}

/// X2：被略過不算失敗——不累計、不延長暫停、不多寫 log
#[test]
fn 最近失敗_被略過不算失敗() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    let _ = g.run("k", "get-text", true, timeout);
    let lines = f.lines().len();
    for _ in 0..5 {
        assert!(g.run("k", "get-text", true, ok).unwrap_err().starts_with(SKIPPED));
    }
    assert_eq!(f.lines().len(), lines, "略過不寫 log");
    assert!(g.cooldown_left("k").unwrap() <= Duration::from_secs(30), "略過不延長暫停");
    f.advance(Duration::from_secs(31));
    let _ = g.run("k", "get-text", true, timeout); // 若略過被算成失敗，這裡會是第七次而不是第二次
    assert_eq!(g.cooldown_left("k").unwrap(), Duration::from_secs(60), "第二次失敗＝停 60 秒");
}

#[test]
fn 最近失敗_連續失敗越停越久_有上限_成功就清掉() {
    let l = lim(2, 1, 500);
    assert_eq!([1, 2, 3, 4, 5, 6, 7, 40].map(|n| l.cooldown(n).as_secs()), [30, 60, 120, 240, 300, 300, 300, 300]);
    let (g, f) = Fake::gate(l);
    let _ = g.run("k", "get-text", true, timeout);
    f.advance(Duration::from_secs(31));
    let _ = g.run("k", "get-text", true, timeout); // 第二次失敗：停 60 秒
    f.advance(Duration::from_secs(31));
    assert!(g.run("k", "get-text", true, ok).unwrap_err().starts_with(SKIPPED), "第二次失敗要停更久");
    f.advance(Duration::from_secs(30));
    assert!(g.run("k", "get-text", true, ok).is_ok());
    let _ = g.run("k", "get-text", true, timeout); // 成功清過，又從 30 秒起算
    f.advance(Duration::from_secs(31));
    assert!(g.run("k", "get-text", true, ok).is_ok());
}

#[test]
fn 最近失敗_動作類指令逾時也會讓例行工作暫停() {
    let (g, _f) = Fake::gate(lim(2, 1, 500));
    let _ = g.run("k", "spawn", false, timeout);
    assert!(g.run("k", "get-text", true, ok).unwrap_err().starts_with(SKIPPED));
}

#[test]
fn 最近失敗_連不上算沒回應_找不到窗格不算() {
    let fail = |stderr: &str| Ok(RunOutput { success: false, stdout: String::new(), stderr: stderr.into(), code: Some(1) });
    let (g, _f) = Fake::gate(lim(2, 1, 500));
    let _ = g.run("k", "kill-pane", false, || fail("Error: pane id 9 not found"));
    assert!(g.run("k", "get-text", true, ok).is_ok(), "服務有回應的失敗不暫停");
    let _ = g.run("k", "list", false, || fail("failed to connect to Socket(x): Connection refused (os error 10061)"));
    assert!(g.run("k", "get-text", true, ok).unwrap_err().starts_with(SKIPPED));
}

#[test]
fn 最近失敗_執行檔起不來不算服務沒回應() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    let _ = g.run("k", "get-text", true, || Err(ExecErr::CannotRun(format!("{CANNOT_RUN} wezterm.exe：找不到"))));
    assert!(g.run("k", "get-text", true, ok).is_ok());
    assert!(f.lines().iter().any(|l| l.contains("起不來")));
}

/// 錯誤分類靠型別：訊息裡剛好有「逾時」兩個字的別種錯，不會被當成逾時
#[test]
fn 錯誤分類靠型別_不比對訊息文字() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    let _ = g.run("k", "list", false, || Err(ExecErr::Other("等待子行程失敗：逾時的假訊息".into())));
    let _ = g.run("k2", "list", false, || Err(ExecErr::Timeout("沒有那兩個字的逾時".into())));
    let lines = f.lines();
    assert!(lines[0].contains("出錯") && !lines[0].contains("逾時了"), "{}", lines[0]);
    assert!(lines[1].contains("逾時"), "{}", lines[1]);
}

#[test]
fn 逾時_log_有子指令名與耗時_不含畫面內容與參數() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    let _ = g.run("k", "get-text", true, timeout);
    let _ = g.run("k2", "list", false, || Ok(RunOutput { success: false, stdout: "機密畫面內容 ABC".into(), stderr: "wezterm 說：failed to connect 機密".into(), code: Some(1) }));
    let lines = f.lines();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(lines[0].contains("get-text") && lines[0].contains("逾時") && lines[0].contains("毫秒") && lines[0].contains("暫停 30 秒"), "{}", lines[0]);
    assert!(lines[1].contains("list") && lines[1].contains("失敗") && lines[1].contains("結束碼 1") && lines[1].contains("毫秒"), "{}", lines[1]);
    let all = lines.join("\n");
    assert!(!all.contains("機密") && !all.contains("ABC"), "log 不能有畫面內容或 stderr：{all}");
}

#[test]
fn 成功的指令不寫_log() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    g.run("k", "get-text", true, ok).unwrap();
    assert!(f.lines().is_empty());
}

/// 例行標記：只在 `routine` 裡有效、出來就還原、panic 也還原；而且只影響標了的那條執行緒
#[test]
fn 例行標記_範圍內才算_出來就還原() {
    assert!(!in_routine());
    routine(|| {
        assert!(in_routine());
        routine(|| assert!(in_routine()));
        assert!(in_routine(), "內層結束不能把外層的標記洗掉");
        std::thread::scope(|s| {
            s.spawn(|| assert!(!in_routine(), "別的執行緒不受影響")).join().unwrap();
        });
    });
    assert!(!in_routine());
    let _ = std::panic::catch_unwind(|| routine(|| panic!("假的當掉")));
    assert!(!in_routine(), "panic 也要還原");
}

/// 出口：`gated_with` 依呼叫端的標記決定略過與否（不是看子指令名）；不是 cli 的呼叫直接執行
#[test]
fn 出口_依呼叫端標記決定略過_不看子指令名() {
    let (g, _f) = Fake::gate(lim(2, 1, 500));
    let args = |sub: &str| ["cli".to_string(), "--no-auto-start".into(), sub.to_string()];
    let env: crate::env_table::EnvVars = [("WEZTERM_UNIX_SOCKET".to_string(), "S".to_string())].into_iter().collect();
    let _ = gated_with(&g, &args("get-text"), &env, timeout);
    // 沒標例行（例如按允許前先讀畫面）：照送
    assert!(gated_with(&g, &args("get-text"), &env, ok).is_ok(), "沒標例行的 get-text 不能被略過");
    let _ = gated_with(&g, &args("get-text"), &env, timeout); // 上一條成功把暫停清掉了，再失敗一次
    // 標了例行：略過
    let e = routine(|| gated_with(&g, &args("get-text"), &env, ok)).unwrap_err();
    assert!(is_skipped(&e), "{e}");
    // 不是 cli 的呼叫（沒有 cli 子指令）：不排隊、不略過
    assert!(routine(|| gated_with(&g, &["--version".to_string()], &env, ok)).is_ok());
}

#[test]
fn 出口只有_realrunner_的兩個函式_逾時有收屍() {
    let src = crate::settings::src_scan::module_source("launch/wezterm.rs").replace("\r\n", "\n");
    let run = src.split("impl Runner for RealRunner").nth(1).unwrap();
    for f in ["fn run(&self", "fn run_clean(&self"] {
        let body = run.split(f).nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(body.contains("cli_gate::gated("), "{f} 要經過統一出口");
    }
    // 逾時：結束之後一定 wait（收屍，不留殭屍程序）
    // 到函式結束（第一個頂格的右大括號）為止；讀管線那一段搬到 launch/child_pipes.rs 之後，不能再拿常數當結尾（#3232）
    let exec = src.split("fn exec_typed").nth(1).unwrap().split("\n}\n").next().unwrap();
    let (k, w) = (exec.find("child.kill()").unwrap(), exec.find("child.wait()").unwrap());
    assert!(k < w, "kill 之後要 wait");
}

// ---- #2460 統計 ----

#[test]
fn 統計_各來源標記後各算各的_沒標算其他_list_看子指令() {
    let (g, _f) = Fake::gate(lim(2, 1, 500));
    source(Source::ScreenWatch, || routine(|| g.run("k", "get-text", true, ok))).unwrap();
    source(Source::ScreenWatch, || routine(|| g.run("k", "get-text", true, ok))).unwrap();
    source(Source::MuxWatch, || routine(|| g.run("k", "get-text", true, ok))).unwrap();
    source(Source::View, || g.run("k", "get-text", false, ok)).unwrap();
    g.run("k", "send-text", false, ok).unwrap();
    g.run("k", "spawn", false, ok).unwrap();
    // list 不管誰標的都算 list
    g.run("k", "list", false, ok).unwrap();
    source(Source::MuxWatch, || g.run("k", "list", false, ok)).unwrap();
    source(Source::View, || g.run("k", "list", false, ok)).unwrap();
    let s = g.stats();
    assert_eq!((s.screen_watch, s.mux_watch, s.view, s.other, s.list), (2, 1, 1, 2, 3), "{s:?}");
    assert_eq!(s.calls(), 9);
    assert_eq!((s.capped, s.skipped, s.queue_timeout), (0, 0, 0));
}

#[test]
fn 統計_來源標記出來就還原_panic_也還原_別的執行緒不受影響() {
    assert_eq!(current_source(), None);
    source(Source::View, || {
        assert_eq!(current_source(), Some(Source::View));
        source(Source::MuxWatch, || assert_eq!(current_source(), Some(Source::MuxWatch)));
        assert_eq!(current_source(), Some(Source::View), "內層結束要還原成外層");
        std::thread::scope(|s| {
            s.spawn(|| assert_eq!(current_source(), None)).join().unwrap();
        });
    });
    assert_eq!(current_source(), None);
    let _ = std::panic::catch_unwind(|| source(Source::View, || panic!("假的當掉")));
    assert_eq!(current_source(), None, "panic 也要還原");
}

#[test]
fn 統計_被略過與排隊逾時各被數到_沒送出的不算呼叫() {
    let (g, _f) = Fake::gate(lim(1, 1, 50));
    let _ = g.run("k", "get-text", true, timeout); // 這一條有送出，算一次呼叫
    assert!(g.run("k", "get-text", true, ok).unwrap_err().starts_with(SKIPPED));
    assert!(g.run("k", "get-text", true, ok).unwrap_err().starts_with(SKIPPED));
    let (started_tx, started_rx) = channel::<()>();
    let (release_tx, release_rx) = channel::<()>();
    std::thread::scope(|s| {
        let _release = Release(release_tx, 1);
        let gr = &g;
        s.spawn(move || {
            gr.run("q", "spawn", false, || {
                started_tx.send(()).unwrap();
                let _ = release_rx.recv();
                ok()
            })
            .unwrap();
        });
        started_rx.recv().unwrap();
        assert!(g.run("q", "spawn", false, ok).unwrap_err().starts_with(QUEUE_TIMEOUT));
    });
    let s = g.stats();
    assert_eq!((s.skipped, s.queue_timeout), (2, 1), "{s:?}");
    assert_eq!(s.calls(), 2, "略過與排隊逾時的沒送出，不算實際呼叫：{s:?}");
}

#[test]
fn 統計_夥伴畫面監看自己被擋的次數帶進來() {
    let (g, _f) = Fake::gate(lim(2, 1, 500));
    g.add_capped(0);
    g.add_capped(3);
    g.add_capped(2);
    assert_eq!(g.stats().capped, 5);
}

#[test]
fn 統計_十分鐘寫一行_格式固定_寫完歸零() {
    let (g, f) = Fake::gate(lim(2, 1, 500));
    source(Source::ScreenWatch, || g.run("k", "get-text", true, ok)).unwrap();
    source(Source::MuxWatch, || g.run("k", "get-text", true, ok)).unwrap();
    g.run("k", "list", false, ok).unwrap();
    g.run("k", "spawn", false, ok).unwrap();
    g.add_capped(4);
    f.advance(Duration::from_secs(599));
    g.run("k", "spawn", false, ok).unwrap();
    assert!(f.lines().is_empty(), "不到十分鐘不寫：{:?}", f.lines());
    f.advance(Duration::from_secs(1));
    g.run("k", "list", false, ok).unwrap(); // 這一條是寫出之後的新一段
    assert_eq!(f.lines(), vec!["cli-gate secs=600 calls=5 screen-watch=1 mux-watch=1 list=1 view=0 other=2 capped=4 skipped=0 queue_timeout=0".to_string()]);
    let s = g.stats();
    assert_eq!((s.calls(), s.list, s.capped), (1, 1, 0), "寫出後歸零，只剩寫出之後的那一條：{s:?}");
    // 下一段又要滿十分鐘才寫；只靠 add_capped 的巡視也會寫
    f.advance(Duration::from_secs(600));
    g.add_capped(0);
    let lines = f.lines();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!(lines[1], "cli-gate secs=600 calls=1 screen-watch=0 mux-watch=0 list=1 view=0 other=0 capped=0 skipped=0 queue_timeout=0");
}

/// 行為不變：同一串呼叫，有標來源與沒標來源，每一條的結果（成功／略過／排隊逾時）完全一樣
#[test]
fn 統計_不改行為_有標來源與沒標來源的限流略過結果相同() {
    let play = |tag: bool| -> Vec<String> {
        let (g, f) = Fake::gate(lim(2, 1, 50));
        let mut out = Vec::new();
        let call = |g: &CliGate, sub: &str, rt: bool, r: fn() -> Result<RunOutput, ExecErr>| {
            let go = || g.run("k", sub, rt, r);
            let res = if tag { source(Source::ScreenWatch, go) } else { go() };
            match res {
                Ok(_) => "ok".to_string(),
                Err(e) if is_skipped(&e) => "skipped".to_string(),
                Err(e) if e.starts_with(QUEUE_TIMEOUT) => "queue".to_string(),
                Err(_) => "err".to_string(),
            }
        };
        out.push(call(&g, "get-text", true, timeout));
        out.push(call(&g, "get-text", true, ok));
        out.push(call(&g, "spawn", false, ok));
        f.advance(Duration::from_secs(31));
        out.push(call(&g, "get-text", true, ok));
        out.push(call(&g, "list", false, timeout));
        out.push(call(&g, "get-text", true, ok));
        out.push(format!("{:?}", g.cooldown_left("k")));
        out
    };
    assert_eq!(play(true), play(false));
}

/// 守門：每個已知來源的呼叫點都要標來源；拿掉任一個標記，那一路會被算進「其他」而這裡變紅
#[test]
fn 統計守門_每個呼叫來源都有標記() {
    let term = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
    for need in [
        "Source::ScreenWatch, || super::cli_gate::routine(|| terms.partner_screen_view(&id))",
        "Source::ScreenWatch, || terms.other_account_continue(&id))", // 換帳號畫面代按（#2725）：本人要的動作，不算例行、不略過
        "Source::MuxWatch, || super::cli_gate::routine(|| w.pane_exit(sock, *pane, Some(nonce)))",
        "Source::View, || self.wez(&dir).get_text_escapes(",
        "Source::View, || w.get_text_escapes_history(",
        "super::cli_gate::global().add_capped(",
    ] {
        assert!(term.contains(need), "term.rs 缺：{need}");
    }
    assert_eq!(term.matches("cli_gate::source(").count(), 6, "term.rs 的來源標記只有這六處（第六處是 term/peek.rs 開窗逾時的唯讀判斷，記在夥伴畫面監看）；新增來源要一起更新這裡");
    let sw = include_str!("../screen_watch.rs");
    assert!(sw.contains("pub fn capped_total("), "夥伴畫面監看要把被擋的次數交出來");
    // 標記只影響統計：cli_gate 的判斷（run／acquire）不能讀來源
    let src = include_str!("../cli_gate.rs").replace("\r\n", "\n");
    let acquire = src.split("fn acquire(").nth(1).unwrap().split("/// 記這一條的結果").next().unwrap();
    assert!(!acquire.contains("current_source"), "排隊判斷不能看來源");
}
