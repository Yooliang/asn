//! #3008 那位一直在忙時，自動交接的重叫要退避（狀態機，純邏輯；巡檢每 30 秒一次）。
use super::tests_retry::win;
use super::*;

const T0: u64 = 1_800_000_000_000;
const A: &str = "sess-0001-aaaa";

/// 開始後第 `secs` 秒巡檢一次，回有沒有叫人交接
fn called(t: &mut Tracker, wins: &[Win], manual: &[String], secs: u64) -> bool {
    t.step(&Input { wins, enabled: true, n: 2, quota_used_pct: 80, quota: &Quota::Known { five: 62.0, week: 55.0 }, manual, now: T0 + secs * 1000 })
        .iter()
        .any(|a| matches!(a, Act::Handover { .. }))
}

/// 在 `from..=to` 秒之間每 30 秒巡一次、叫了就回在忙；回叫的是哪幾秒
fn busy_between(t: &mut Tracker, from: u64, to: u64) -> Vec<u64> {
    let mut at = Vec::new();
    for secs in (from..=to).step_by(30) {
        if called(t, &[win(1, 95)], &[], secs) {
            t.postpone(A);
            at.push(secs);
        }
    }
    at
}

#[test]
fn _3008_一直在忙_重叫間隔拉長_最多五分鐘_忙完幾分鐘內自己再叫() {
    let mut t = Tracker::default();
    assert_eq!(busy_between(&mut t, 0, 1050), [0, 30, 90, 210, 450, 750, 1050]);
    // 這之後忙完了：不用人動手，5 分鐘內再叫到
    let next = (1080..=1350).step_by(30).find(|s| called(&mut t, &[win(1, 95)], &[], *s));
    assert_eq!(next, Some(1350));
}

#[test]
fn _3008_退避中按交接照樣動手() {
    let mut t = Tracker::default();
    busy_between(&mut t, 0, 210);
    assert!(!called(&mut t, &[win(1, 95)], &[], 240), "前提：自動的正在等");
    assert!(called(&mut t, &[win(1, 95)], &[A.to_string()], 270));
}

#[test]
fn _3008_真的叫到之後_下次忙碌從頭算() {
    let mut t = Tracker::default();
    busy_between(&mut t, 0, 210);
    assert!(called(&mut t, &[win(1, 95)], &[], 450));
    t.finish(A, false, T0 + 450_000);
    // 下一輪又遇到忙：第一次仍是下一次巡檢就再叫
    assert!(called(&mut t, &[win(2, 95)], &[], 480));
    t.postpone(A);
    assert!(called(&mut t, &[win(2, 95)], &[], 510));
}

#[test]
fn _3008_退避中的排在前面_不佔掉這一輪的名額() {
    const C: &str = "sess-0003-cccc";
    let mut t = Tracker::default();
    // 甲連忙兩次進入退避（等到第 90 秒）
    assert_eq!(busy_between(&mut t, 0, 30), [0, 30]);
    let mut other = win(1, 95);
    other.sid = C.into();
    let both = [win(1, 95), other];
    // 丙第一次被叫也在忙：延後得比甲晚，之後排在甲後面
    assert!(called(&mut t, &both, &[], 60));
    t.postpone(C);
    assert!(called(&mut t, &both, &[], 75), "甲還在等，輪到丙");
}

#[test]
fn _3008_時鐘往回跳不會卡住() {
    let mut t = Tracker::default();
    busy_between(&mut t, 3600, 3810);
    assert!(called(&mut t, &[win(1, 95)], &[], 0));
}
