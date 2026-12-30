use crate::poll_pace::{Poll, PollWatch};
use std::time::Duration;
use tokio::sync::Notify;

pub const POLL_INTERVAL_SECS: u64 = 30;

#[derive(Debug, PartialEq, Eq)]
pub enum Woke {
    /// 門鈴叫醒的
    Bell,
    /// 等滿了（備援輪詢）
    Timer,
}

pub(crate) async fn wait_next(poll: Poll, interval: Duration, wake: &Notify, polls: &mut PollWatch) -> Woke {
    tokio::select! {
        _ = polls.due(poll, interval, tokio::time::Instant::now()) => Woke::Timer,
        _ = wake.notified() => Woke::Bell,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[tokio::test]
    async fn 門鈴響了不用等輪詢間隔() {
        let n = std::sync::Arc::new(Notify::new());
        let n2 = n.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            n2.notify_one();
        });
        let t = Instant::now();
        let w = wait_next(Poll::Command, Duration::from_secs(POLL_INTERVAL_SECS), &n, &mut PollWatch::still()).await;
        assert_eq!(w, Woke::Bell);
        assert!(t.elapsed() < Duration::from_secs(2), "門鈴要馬上醒，實際 {:?}", t.elapsed());
    }

    #[tokio::test]
    async fn 門鈴沒響時照間隔輪詢() {
        let n = Notify::new();
        let t = Instant::now();
        assert_eq!(wait_next(Poll::Command, Duration::from_millis(80), &n, &mut PollWatch::still()).await, Woke::Timer);
        assert!(t.elapsed() >= Duration::from_millis(70));
    }

    #[tokio::test]
    async fn 查的時候響的門鈴留到下一輪() {
        let n = Notify::new();
        n.notify_one();
        let t = Instant::now();
        assert_eq!(wait_next(Poll::Command, Duration::from_secs(POLL_INTERVAL_SECS), &n, &mut PollWatch::still()).await, Woke::Bell);
        assert!(t.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn _6208_放慢時看畫面的備援間隔是兩倍_不是收信那種十分鐘() {
        let pace = crate::poll_pace::PollPace::default();
        let mut polls = pace.watch();
        pace.set(crate::poll_pace::Health::Well, || true);
        let t = Instant::now();
        let woke = tokio::time::timeout(Duration::from_secs(5), wait_next(Poll::Command, Duration::from_millis(80), &Notify::new(), &mut polls)).await;
        assert_eq!(woke, Ok(Woke::Timer));
        assert!(t.elapsed() >= Duration::from_millis(150), "實際 {:?}", t.elapsed());
    }

    #[test]
    fn 守門_備援間隔鎖在30秒() {
        assert_eq!(POLL_INTERVAL_SECS, 30, "#2161 3b：不要退回 10，也不要放到 60");
    }

    #[test]
    fn 守門_ctl串流中的查詢不用輪詢常數() {
        let lib = include_str!("live_port.rs").replace("\r\n", "\n");
        let f = lib.split("fn ctl(&mut self)").nth(1).expect("有 ctl").split("\n    }\n").next().unwrap();
        assert!(f.contains("term_view_pending"), "ctl 串流中仍要查 term_view_pending");
        assert!(!f.contains("POLL_INTERVAL_SECS") && !f.contains("wait_next"), "ctl 不受門鈴與輪詢常數影響");
    }

    #[test]
    fn 守門_輪詢用門鈴醒_備援間隔還在() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        // 輪詢主體在不掛 gui 的 view_poll（#2862）
        let poll = include_str!("view_poll.rs").replace("\r\n", "\n");
        let f = poll.split("fn run_view_poller<").nth(1).expect("有 run_view_poller").split("\n}\n").next().unwrap();
        assert!(f.contains("view_wake::wait_next("), "輪詢要用 wait_next，不能只 sleep");
        assert!(f.contains("view_wake::POLL_INTERVAL_SECS"), "備援輪詢還在");
        assert!(!f.contains("tokio::time::sleep(std::time::Duration::from_secs(10)).await;\n            // 放行條件"), "不能退回純 sleep");
        let bell = lib.split("link_run::hear_with_bell(rings, url, topic, move |up| r.link.polls.bell(up), move |ring| {").nth(1).expect("有門鈴回呼").split(".await;").next().unwrap();
        assert!(bell.contains("view_notify_bell") || bell.contains("view_wake_bell"), "門鈴要叫醒看畫面的輪詢");
        assert!(bell.contains("w.notify_one()"));
    }
}
