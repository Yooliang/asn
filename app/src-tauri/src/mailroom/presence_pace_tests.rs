use crate::presence_pace::*;
use serde_json::json;
use std::time::{Duration, Instant};

const BUSY: &str = "p_0123456789abcdef0123";
const WAIT: &str = "p_abcdef0123456789abcd";

fn states(pairs: &[(&str, &'static str)]) -> States {
    pairs.iter().map(|(k, c)| (k.to_string(), *c)).collect()
}

fn at(base: Instant, ms: u64) -> Instant {
    base + Duration::from_millis(ms)
}

#[test]
fn _5111_送出的內容是版本加夥伴編號對狀態碼() {
    let s = states(&[(BUSY, "b"), (WAIT, "w")]);
    assert_eq!(track_payload(&s), json!({"v": 1, "p": {BUSY: "b", WAIT: "w"}}));
    assert_eq!(track_payload(&States::new()), json!({"v": 1, "p": {}}));
}

#[test]
fn _5111_狀態變了要安靜兩秒才送_中間再變就重算() {
    let t = Instant::now();
    let mut p = Pacer::new(Pacing::default());
    p.offer(states(&[(BUSY, "b")]), t);
    assert_eq!(p.poll(at(t, 1_000)), Poll::Wait(Duration::from_millis(1_000)));
    p.offer(states(&[(BUSY, "i")]), at(t, 1_500));
    assert_eq!(p.poll(at(t, 2_000)), Poll::Wait(Duration::from_millis(1_500)), "一變就重新數兩秒");
    assert_eq!(p.poll(at(t, 3_499)), Poll::Wait(Duration::from_millis(1)));
    assert_eq!(p.poll(at(t, 3_500)), Poll::Send(states(&[(BUSY, "i")])), "只送最後那一份");
    assert_eq!(p.poll(at(t, 3_501)), Poll::Idle);
}

#[test]
fn _5111_一直在變也最多拖十秒() {
    let t = Instant::now();
    let mut p = Pacer::new(Pacing::default());
    p.offer(states(&[(BUSY, "b")]), t);
    for k in 1..=6u64 {
        let ms = k * 1_500;
        p.offer(states(&[(BUSY, if k % 2 == 1 { "i" } else { "b" })]), at(t, ms));
        assert!(matches!(p.poll(at(t, ms)), Poll::Wait(_)), "第 {ms} 毫秒還在等");
    }
    assert_eq!(p.poll(at(t, 9_999)), Poll::Wait(Duration::from_millis(1)));
    assert_eq!(p.poll(at(t, 10_000)), Poll::Send(states(&[(BUSY, "b")])));
}

#[test]
fn _5111_和上次送出的一樣就不送() {
    let t = Instant::now();
    let mut p = Pacer::new(Pacing::default());
    p.offer(states(&[(BUSY, "b")]), t);
    assert!(matches!(p.poll(at(t, 2_000)), Poll::Send(_)));
    p.offer(states(&[(BUSY, "b")]), at(t, 5_000));
    assert_eq!(p.poll(at(t, 8_000)), Poll::Idle, "六十秒一次的定時回報不會造成重送");
    p.offer(states(&[(BUSY, "i")]), at(t, 9_000));
    p.offer(states(&[(BUSY, "b")]), at(t, 9_500));
    assert_eq!(p.poll(at(t, 20_000)), Poll::Idle, "變過去又變回來，等於沒變");
}

#[test]
fn _5111_三十秒內最多送六次_第七次等最舊的那次滿三十秒() {
    let t = Instant::now();
    let mut p = Pacer::new(Pacing::default());
    for i in 0..6u64 {
        let code = if i % 2 == 0 { "b" } else { "i" };
        p.offer(states(&[(BUSY, code)]), at(t, i * 3_000));
        assert!(matches!(p.poll(at(t, i * 3_000 + 2_000)), Poll::Send(_)), "第 {} 次", i + 1);
    }
    p.offer(states(&[(BUSY, "w")]), at(t, 18_000));
    assert_eq!(p.poll(at(t, 20_000)), Poll::Wait(Duration::from_millis(12_000)), "最舊的一次在第 2 秒，滿 30 秒是第 32 秒");
    assert_eq!(p.poll(at(t, 32_000)), Poll::Send(states(&[(BUSY, "w")])));
}

#[test]
fn _5111_重新加入後把上次送出的再送一次() {
    let t = Instant::now();
    let mut p = Pacer::new(Pacing::default());
    p.offer(states(&[(BUSY, "b")]), t);
    assert!(matches!(p.poll(at(t, 2_000)), Poll::Send(_)));
    p.resend(at(t, 3_000));
    assert_eq!(p.poll(at(t, 3_000)), Poll::Send(states(&[(BUSY, "b")])));
    let mut fresh = Pacer::new(Pacing::default());
    fresh.resend(t);
    assert_eq!(fresh.poll(t), Poll::Idle, "還沒送過就沒東西可重送");
}

#[test]
fn _5111_預設是兩秒安靜_三十秒最多六次() {
    let p = Pacing::default();
    assert_eq!((p.settle, p.window, p.max_sends), (Duration::from_secs(2), Duration::from_secs(30), 6));
}
