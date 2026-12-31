use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::Instant;

pub const SLACK_MS: u64 = 5_000;

pub struct ClockStep {
    at: Instant,
    wall: u64,
}

impl ClockStep {
    pub fn new(at: Instant, wall: u64) -> Self {
        Self { at, wall }
    }

    pub fn back_by(&mut self, at: Instant, wall: u64) -> Option<u64> {
        let due = self.wall + at.saturating_duration_since(self.at).as_millis() as u64;
        *self = Self { at, wall };
        Some(due.saturating_sub(wall)).filter(|ms| *ms > SLACK_MS)
    }
}

pub fn steady_ms() -> u64 {
    static WALL_AT_BOOT: OnceLock<u64> = OnceLock::new();
    let up = crate::boottime::now_boot().as_millis() as u64;
    WALL_AT_BOOT.get_or_init(|| crate::heartbeat::now_ms().saturating_sub(up)) + up
}

pub fn in_last(now: u64, at: u64, span_ms: u64) -> bool {
    now.checked_sub(at).is_some_and(|gone| gone < span_ms)
}

pub fn moved_back(at: u64, by_ms: u64, now: u64) -> u64 {
    if at > now { at.saturating_sub(by_ms).min(now) } else { at }
}

pub struct InOrder {
    by_ms: u64,
    now: u64,
    earlier: BTreeMap<u64, u64>,
}

impl InOrder {
    pub fn new(times: impl Iterator<Item = u64>, by_ms: u64, now: u64) -> InOrder {
        let (later, mut kept): (Vec<u64>, Vec<u64>) = times.partition(|at| *at > now);
        kept.sort_unstable_by(|a, b| b.cmp(a));
        kept.dedup();
        let mut before = later.into_iter().map(|at| moved_back(at, by_ms, now)).min().unwrap_or(u64::MAX);
        let earlier = kept.into_iter().map(|at| {
            before = at.min(before.saturating_sub(1));
            (at, before)
        });
        InOrder { by_ms, now, earlier: earlier.collect() }
    }

    pub fn of(&self, at: u64) -> u64 {
        self.earlier.get(&at).copied().unwrap_or_else(|| moved_back(at, self.by_ms, self.now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock_set_back_tests::{alone, set_back};
    use std::time::Duration;

    const H8: u64 = 8 * 3_600_000;

    #[test]
    fn 往回跳才算_正常走_往前跳_睡醒_小幅校正都不算() {
        let t = Instant::now();
        let s = |n| t + Duration::from_secs(n);
        let mut c = ClockStep::new(t, H8);
        assert_eq!(c.back_by(s(1), H8 + 1_000), None);
        assert_eq!(c.back_by(s(2), H8 * 2), None);
        assert_eq!(c.back_by(s(3), H8 * 2 - 3_000), None);
        assert_eq!(c.back_by(s(4), H8), Some(H8 - 2_000));
        assert_eq!(c.back_by(s(5), H8 + 1_000), None);
    }

    #[test]
    fn _8809_電腦時鐘往回撥_經過多久照算() {
        if !alone(module_path!(), "_8809_電腦時鐘往回撥_經過多久照算") {
            return;
        }
        let before = steady_ms();
        set_back();
        std::thread::sleep(Duration::from_millis(20));
        let gone = steady_ms() - before;
        assert!((20..60_000).contains(&gone), "{gone}");
        assert!(crate::heartbeat::now_ms() < before);
    }

    #[test]
    fn 最近一小時_不算電腦時間快的時候記的() {
        let hour = 3_600_000;
        assert!(in_last(H8, H8, hour) && in_last(H8, H8 - hour + 1, hour));
        assert!(!in_last(H8, H8 - hour, hour) && !in_last(H8, H8 + 1, hour));
    }

    #[test]
    fn _8809_時鐘快的時候記的才往回移_本來就對的不動() {
        assert_eq!(moved_back(H8 + 1_000, H8, 2_000), 1_000);
        assert_eq!(moved_back(H8 + 5_000, H8, 2_000), 2_000);
        assert_eq!(moved_back(1_500, H8, 2_000), 1_500);
    }

    #[test]
    fn _8809_一起往回移_先後不變_本來就早的不動() {
        let now = H8;
        let times = [500, now - 40, now - 30, now - 20, now + 1_000, now + 2_000];
        let o = InOrder::new(times.into_iter(), 1_030, now);
        assert_eq!(times.map(|t| o.of(t)), [500, now - 40, now - 32, now - 31, now - 30, now]);
        let same = InOrder::new([now - 5, now].into_iter(), H8, now);
        assert_eq!([now - 5, now].map(|t| same.of(t)), [now - 5, now]);
    }
}
