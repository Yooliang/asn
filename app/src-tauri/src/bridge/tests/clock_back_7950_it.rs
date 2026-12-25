use super::*;

const H8: u64 = 8 * 3_600_000;

async fn stuck(next_at: u64) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + H8).await;
    h.core.outbox_test_push(&uid(1), vec![], T0 + H8, next_at);
    h
}

#[tokio::test]
async fn 時間往回調_等著重寄的回信下一輪就寄_不用等幾小時() {
    let mut h = stuck(T0 + H8 + 15_000).await;
    h.core.tick(T0).await;
    assert!(h.fr.sent().is_empty());
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + 1_000).await;
    assert_eq!(h.fr.sent().len(), 1);
    assert!(h.core.outbox_ids().is_empty());
}

#[tokio::test]
async fn 時間往回調_收信失敗後的重試也改成現在() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.retry_at = Some(T0 + H8);
    assert!(!h.core.retry_due(T0));
    h.core.clock_back(H8, T0);
    assert!(h.core.retry_due(T0));
}

#[tokio::test]
async fn 重開時_等太久的改成現在_正常的間隔不動() {
    let mut h = stuck(T0 + H8).await;
    h.core.trim_waits(T0);
    h.core.tick(T0).await;
    assert_eq!(h.fr.sent().len(), 1);
    let mut h = stuck(T0 + 1_800_000).await;
    h.core.trim_waits(T0);
    h.core.tick(T0).await;
    assert!(h.fr.sent().is_empty());
}
