use super::*;

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _8860_帳號切換_問到空的才算沒有待辦_後台還列著_沒允許_有結果沒送到_都不算() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "88600001-2222-3333-4444-555555555555";
    let ask = AskPolicy { wait: Duration::from_millis(5), reason: NO_WINDOW };
    let round = |relay: Relay, data: std::path::PathBuf, open: bool| async move {
        let (_logs, _notes, log, notify) = recorders();
        incoming_round(&std::sync::Arc::new(relay), &data, local_switch_of, ask, &Mutex::new(String::new()), &log, &notify, &|| open).await
    };
    let dir = tempfile::tempdir().unwrap();
    let data = || dir.path().to_path_buf();
    assert_eq!(round(relay_of(vec![]).0, data(), true).await, Ok(true));
    assert_eq!(round(relay_of(vec![]).0, data(), false).await, Ok(false), "遠端管理關著，這一輪沒有問");
    for why in ["剛收到，等人確認", "收過了，後台還列著"] {
        assert_eq!(round(relay_of(vec![row(ID, false)]).0, data(), true).await, Ok(false), "{why}");
    }
    let refusing = crate::view_poll::tests::FakeBackend::answering("acct_switch_pending", vec![]);
    refusing.break_down("acct_switch_result");
    let late = || Relay::new(refusing.url.clone(), "k".into(), "W".into(), "W-ASN".into());
    outbox_write(dir.path(), &[json!({ "id": ID, "status": "ok", "detail": "", "at": crate::heartbeat::now_ms() })]);
    assert_eq!(round(late(), data(), true).await, Ok(false), "問到空的，可是有結果還沒送到");
    outbox_write(dir.path(), &[]);
    assert_eq!(round(late(), data(), true).await, Ok(true));
    let gone = Relay::new("http://127.0.0.1:9/relay".into(), "k".into(), "W".into(), "W-ASN".into());
    assert!(round(gone, data(), true).await.is_err(), "問失敗");
    inbox();
}

#[tokio::test]
async fn _8860_帳號切換的迴圈_問到空的而且連線會通知_一小時一次_沒收尾或失敗照原節奏() {
    use crate::link_asks_tests::{none_waiting, settle};
    use std::sync::atomic::{AtomicUsize, Ordering};
    for (why, result, known, few) in [
        ("都成立", Ok(true), true, true),
        ("還沒收尾", Ok(false), true, false),
        ("問失敗", Err("斷了".to_string()), true, false),
        ("補漏沒回答", Ok(true), false, false),
    ] {
        let rings = crate::link_run::Rings::default();
        let _ear = rings.subscribe();
        settle(&rings);
        if known {
            rings.waiting_heard(&none_waiting());
        }
        let (n, wake) = (std::sync::Arc::new(AtomicUsize::new(0)), std::sync::Arc::new(tokio::sync::Notify::new()));
        let (count, rung, polls) = (n.clone(), wake.clone(), rings.polls.watch());
        let task = tokio::spawn(async move {
            let tick = move || {
                count.fetch_add(1, Ordering::SeqCst);
                let result = result.clone();
                async move { result }
            };
            report_loop_paced(&rung, Duration::from_millis(1), Duration::from_millis(20), polls, tick).await
        });
        let until = |want: usize| {
            let n = n.clone();
            async move {
                let t0 = Instant::now();
                while n.load(Ordering::SeqCst) < want {
                    assert!(t0.elapsed() < Duration::from_secs(10), "{why}：等不到第 {want} 次");
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            }
        };
        if few {
            until(1).await;
            tokio::time::sleep(Duration::from_millis(500)).await;
            assert_eq!(n.load(Ordering::SeqCst), 1, "{why}");
            wake.notify_one();
            until(2).await;
        } else {
            until(5).await;
        }
        task.abort();
    }
}
