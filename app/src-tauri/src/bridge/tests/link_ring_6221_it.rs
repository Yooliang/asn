use super::*;
use crate::bell::{BellKind, Ring};

#[test]
fn _6221_連線層的下行叫醒真的收信迴圈_不等輪詢_連響被合併() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let mut c = cfg(work.path(), sessions.path());
    c.engine_only = true;
    (c.poll_ms, c.roster_ms, c.tick_ms, c.watch_ms) = (600_000, 600_000, 600_000, 600_000);
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    crate::rt::block_on(async {
        let run = super::super::start(c, relay.clone(), Some("ws://127.0.0.1:9/".into())).expect("內建橋啟動");
        let reach = |want: usize| {
            let fr = &fr;
            async move {
                let t0 = std::time::Instant::now();
                while inbox_query_count(fr) < want && t0.elapsed() < std::time::Duration::from_secs(20) {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                }
                inbox_query_count(fr)
            }
        };
        assert_eq!(reach(1).await, 1, "啟動先收一次");
        for _ in 0..20 {
            relay.link.ring(Ring::Bell(BellKind::Scoped("mail".into())));
        }
        assert!(reach(2).await >= 2, "下行要叫醒收信，不等輪詢");
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(inbox_query_count(&fr) <= 6, "連響二十次要合併，只收了 {} 次", inbox_query_count(&fr));
        run.stop();
    });
}

#[cfg(term_host)]
#[test]
fn _6223_無畫面橋收到帳號切換的下行就叫醒取指令迴圈_電腦版內建橋不重複叫() {
    let fr = FakeRelay::start();
    for (acct_wake, want) in [(true, true), (false, false)] {
        let work = tempfile::tempdir().unwrap();
        let sessions = tempfile::tempdir().unwrap();
        let mut c = cfg(work.path(), sessions.path());
        (c.engine_only, c.acct_wake) = (true, acct_wake);
        let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        crate::rt::block_on(async {
            let _turn = crate::link_run_tests::cmd::ACCT_WAKE.lock().await;
            let run = super::super::start(c, relay.clone(), Some("ws://127.0.0.1:9/".into())).expect("內建橋啟動");
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            relay.link.ring(Ring::Bell(BellKind::Scoped("acct_switch".into())));
            let woke = tokio::time::timeout(std::time::Duration::from_secs(2), crate::acct_remote::INCOMING_WAKE.notified()).await.is_ok();
            assert_eq!(woke, want);
            run.stop();
        });
    }
}
