use super::claude_screen::classify;
use super::progress::*;
use crate::key_tables::{SessionIdTable, TermIdTable};

const TICK: u64 = 5_000;
const MINUTE: u64 = 60_000;
const T0: u64 = 1_800_000_000_000;
const WINDOW: &str = "w1";
const SESSION: &str = "s1";
const REAL_BUSY_ROW: &str = "✻ Mustering…";

fn real(fixture_file: &str) -> String {
    let path = format!("{}/tests/fixtures/term-screens/{fixture_file}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("讀不到樣本 {path}：{e}")).replace("\r\n", "\n")
}

fn running_at(at: u64) -> String {
    let secs = (at - T0) / 1000;
    let glyph = ['✻', '✶', '✢', '·'][(secs / 5 % 4) as usize];
    let text = real("claude-running.txt");
    assert!(text.contains(REAL_BUSY_ROW));
    text.replacen(REAL_BUSY_ROW, &format!("{glyph} Mustering… ({}m {}s · ↑ {} tokens · esc to interrupt)", secs / 60, secs % 60, secs * 3), 1)
}

fn hints(state: Option<&str>) -> TermIdTable<BusyHint> {
    busy_hint(state).map(|h| (WINDOW.to_string(), h)).into_iter().collect()
}

fn listed(w: &StallWatch) -> Option<u64> {
    let table: SessionIdTable<u64> = w.by_session(|id| (id == WINDOW).then_some(SESSION));
    table.get(SESSION).copied()
}

fn tick(w: &mut StallWatch, state: Option<&str>, read: ScreenRead<'_>, now: u64) -> Option<u64> {
    let table = hints(state);
    w.sweep(&table, now);
    if let Some(hint) = table.get(WINDOW) {
        let asking = matches!(read, ScreenRead::Seen(text) if classify(text).is_some());
        w.see(WINDOW, *hint, read, asking, now);
    }
    listed(w)
}

fn run(w: &mut StallWatch, state: Option<&str>, from: u64, to: u64, frame: impl Fn(u64) -> String) -> Vec<Option<u64>> {
    (from..=to).step_by(TICK as usize).map(|now| tick(w, state, ScreenRead::Seen(&frame(now)), now)).collect()
}

#[test]
fn _7006_忙碌_十一分鐘只有轉圈與秒數在變_帶第一次看到的時間_時間不再變() {
    for state in [Some("busy"), None] {
        let mut w = StallWatch::default();
        let seen = run(&mut w, state, T0, T0 + 11 * MINUTE, running_at);
        let crossed = (MAYBE_STUCK_AFTER_MS / TICK) as usize;
        assert!(seen[..=crossed].iter().all(Option::is_none), "{state:?} 十分鐘整還不帶");
        assert!(seen[crossed + 1..].iter().all(|at| *at == Some(T0)), "{state:?} 過線之後都是同一個時間");
    }
}

#[test]
fn _7006_中間多出一行輸出就重新計時_不帶() {
    let mut w = StallWatch::default();
    let seen = run(&mut w, Some("busy"), T0, T0 + 11 * MINUTE, |now| {
        let text = running_at(now);
        if now < T0 + 6 * MINUTE { text } else { format!("● 又做完一步\n{text}") }
    });
    assert!(seen.iter().all(Option::is_none));
}

#[test]
fn _7006_連續忙碌一小時_畫面一直有輸出_從頭到尾都不帶() {
    let mut w = StallWatch::default();
    let seen = run(&mut w, Some("busy"), T0, T0 + 60 * MINUTE, |now| format!("● 第 {} 步\n{}", (now - T0) / (5 * MINUTE), running_at(now)));
    assert!(seen.iter().all(Option::is_none));
}

#[test]
fn _7006_恢復有輸出就不再帶() {
    let mut w = StallWatch::default();
    run(&mut w, Some("busy"), T0, T0 + 11 * MINUTE, running_at);
    assert_eq!(listed(&w), Some(T0));
    let now = T0 + 11 * MINUTE + TICK;
    assert_eq!(tick(&mut w, Some("busy"), ScreenRead::Seen(&format!("● 又動了\n{}", running_at(now))), now), None);
}

#[test]
fn _7006_閒置_背景工作_排程等待_等你回答_放多久都不帶() {
    let idle = real("claude-idle-after-reply.txt");
    for state in ["idle", "background", "scheduled", "waiting_user", "怪東西"] {
        let mut w = StallWatch::default();
        assert!(run(&mut w, Some(state), T0, T0 + 30 * MINUTE, |_| running_at(T0)).iter().all(Option::is_none), "{state}");
    }
    let mut w = StallWatch::default();
    assert!(run(&mut w, None, T0, T0 + 30 * MINUTE, |_| idle.clone()).iter().all(Option::is_none), "沒有外掛、畫面沒有忙碌列");
}

#[test]
fn _7006_閒置很久之後才開始忙_從開始忙那一刻算() {
    let idle = real("claude-idle-after-reply.txt");
    for (before, after) in [(Some("idle"), Some("busy")), (None, None)] {
        let mut w = StallWatch::default();
        run(&mut w, before, T0, T0 + 60 * MINUTE, |_| idle.clone());
        let start = T0 + 60 * MINUTE + TICK;
        assert!(run(&mut w, after, start, start + 9 * MINUTE, running_at).iter().all(Option::is_none), "{after:?}");
        run(&mut w, after, start + 9 * MINUTE + TICK, start + 11 * MINUTE, running_at);
        assert_eq!(listed(&w), Some(start), "{after:?}");
    }
}

#[test]
fn _7006_停在權限框就算外掛還寫忙碌也不帶_計時一起清掉() {
    let asking = real("claude-permission-bash.txt");
    assert!(classify(&asking).is_some(), "真樣本要認得出是權限框");
    let mut w = StallWatch::default();
    assert!(run(&mut w, Some("busy"), T0, T0 + 30 * MINUTE, |_| asking.clone()).iter().all(Option::is_none));
    let start = T0 + 30 * MINUTE + TICK;
    assert!(run(&mut w, Some("busy"), start, start + 9 * MINUTE, running_at).iter().all(Option::is_none), "答完之後從頭算");
}

#[test]
fn _7006_讀畫面失敗那幾次不帶_也不當成有進度_讀回來接著算() {
    let mut w = StallWatch::default();
    run(&mut w, Some("busy"), T0, T0 + 11 * MINUTE, running_at);
    let mut now = T0 + 11 * MINUTE;
    for _ in 0..3 {
        now += TICK;
        assert_eq!(tick(&mut w, Some("busy"), ScreenRead::Failed, now), None);
    }
    now += TICK;
    assert_eq!(tick(&mut w, Some("busy"), ScreenRead::Seen(&running_at(now)), now), Some(T0));
}

#[test]
fn _7006_視窗關了_外掛改報閒置_或兩分鐘沒讀到畫面_就不再帶() {
    for (state, wait) in [(Some("idle"), TICK), (Some("background"), TICK)] {
        let mut w = StallWatch::default();
        run(&mut w, Some("busy"), T0, T0 + 11 * MINUTE, running_at);
        w.sweep(&hints(state), T0 + 11 * MINUTE + wait);
        assert_eq!(listed(&w), None, "{state:?}");
    }
    let mut w = StallWatch::default();
    run(&mut w, Some("busy"), T0, T0 + 11 * MINUTE, running_at);
    w.sweep(&hints(Some("busy")), T0 + 13 * MINUTE);
    assert_eq!(listed(&w), Some(T0), "輪流讀的空檔照帶");
    w.sweep(&hints(Some("busy")), T0 + 13 * MINUTE + 1);
    assert_eq!(listed(&w), None, "太久沒讀到就不說它停滯");
    w.sweep(&TermIdTable::default(), T0 + 14 * MINUTE);
    assert!(run(&mut w, Some("busy"), T0 + 14 * MINUTE, T0 + 23 * MINUTE, running_at).iter().all(Option::is_none), "關掉再出現的視窗從頭算");
}

#[test]
fn _7006_沒有終端可讀的視窗不帶() {
    let mut w = StallWatch::default();
    for minute in 0..=30 {
        assert_eq!(tick(&mut w, Some("busy"), ScreenRead::Unsupported, T0 + minute * MINUTE), None);
    }
}

#[test]
fn _7006_結果經同一個出口交給名單_換一輪就整份換掉() {
    let sid = "7006-only-this-test";
    publish_stalled([(sid.to_string(), T0)].into());
    assert_eq!(stalled_sessions().get(sid), Some(&T0));
    publish_stalled(SessionIdTable::new());
    assert!(stalled_sessions().is_empty());
}

#[test]
fn _7006_讀畫面的背景迴圈每輪掃掉不忙的_讀到就比對_最後交出去() {
    let src = include_str!("term/screen_loop.rs");
    let at = |needle: &str| src.find(needle).unwrap_or_else(|| panic!("screen_loop.rs 要有 {needle}"));
    let order = [at("self.busy(&rows)"), at("self.stall.sweep(&busy, now)"), at("self.see_stall(&id, &busy, &view, now)"), at("progress::publish_stalled(self.stall.by_session(")];
    assert!(order.windows(2).all(|w| w[0] < w[1]), "{order:?}");
}
