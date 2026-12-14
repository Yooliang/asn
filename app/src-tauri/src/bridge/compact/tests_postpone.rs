//! #2990 叫了卻沒動手（狀態機，純邏輯）：那位夥伴正在處理另一個操作。不算叫過這一輪；
//! 延後過的視窗排在沒延後過的後面，延後過的之間最久沒被叫的排前面。
use super::tests_retry::win;
use super::*;

const T0: u64 = 1_800_000_000_000;
const MIN: u64 = 60_000;
const N: u32 = 2;
const A: &str = "sess-0001-aaaa";
const C: &str = "sess-0003-cccc";

/// 名單順序固定是甲、丙
fn both(count: u32) -> [Win; 2] {
    let (a, mut c) = (win(count, 95), win(count, 95));
    assert_eq!(a.sid, A);
    c.sid = C.into();
    [a, c]
}

fn step(t: &mut Tracker, wins: &[Win], manual: &[String], k: u64) -> Vec<String> {
    t.step(&Input { wins, enabled: true, n: N, quota_used_pct: 80, quota: &Quota::Known { five: 62.0, week: 55.0 }, manual, now: T0 + k * MIN })
        .into_iter()
        .filter_map(|a| match a {
            Act::Handover { sid, .. } => Some(sid),
            Act::Mail { .. } | Act::Hold { .. } => None,
        })
        .collect()
}

#[test]
fn _2990_甲一直忙_丙只有第一次忙_丙會再被叫到() {
    let mut t = Tracker::default();
    let mut called = Vec::new();
    for k in 0..4 {
        let got = step(&mut t, &both(1), &[], k);
        assert_eq!(got.len(), 1, "第 {k} 次：{got:?}");
        // 甲每次都忙；丙第一次忙、第二次做得下去
        if got[0] == A || !called.contains(&got[0]) {
            t.postpone(&got[0]);
        }
        called.push(got[0].clone());
    }
    assert_eq!(called, [A, C, A, C]);
}

#[test]
fn _2990_延後過的真的叫到之後_回到照名單順序() {
    let mut t = Tracker::default();
    assert_eq!(step(&mut t, &both(1), &[], 0), [A]);
    t.postpone(A);
    assert_eq!(step(&mut t, &both(1), &[], 1), [C], "延後過的排後面");
    t.finish(C, false, T0 + MIN);
    assert_eq!(step(&mut t, &both(1), &[], 2), [A]);
    t.finish(A, false, T0 + 2 * MIN);
    // 兩個都又壓縮了一次：甲上次已經叫到了，不再排後面
    assert_eq!(step(&mut t, &both(2), &[], 3), [A]);
}

#[test]
fn _2990_延後只還原成叫之前的輪數_不是歸零() {
    let mut t = Tracker::default();
    step(&mut t, &[win(1, 95)], &[], 0);
    t.finish(A, false, T0);
    assert_eq!(t.last_called(A), 2);
    assert_eq!(step(&mut t, &[win(2, 95)], &[], 1), [A]);
    assert_eq!(t.last_called(A), 3);
    t.postpone(A);
    assert_eq!(t.last_called(A), 2);
}

#[test]
fn _2990_手動交接延後_不動自動叫過的紀錄() {
    let mut t = Tracker::default();
    step(&mut t, &[win(1, 95)], &[], 0);
    t.finish(A, false, T0);
    assert_eq!(step(&mut t, &[win(1, 95)], &[A.to_string()], 1), [A], "本人按了交接");
    t.postpone(A);
    assert_eq!(t.last_called(A), 2);
    assert_ne!(t.view()[A].state, "handing");
}
