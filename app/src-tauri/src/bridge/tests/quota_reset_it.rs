use super::quota_it::quota_line;
use super::*;

const TQ: u64 = T0 + 300 * 86_400_000;

#[tokio::test]
async fn 再幾分鐘就重置_到時間就補送_不會多等一小時() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ).await;
    h.core.on_worker_line(quota_line(TQ / 1000 + 300), TQ).await;
    h.core.on_worker_line(WorkerLine::Line(json!({"type": "result", "is_error": true, "result": "You've hit your limit"}).to_string()), TQ + 1).await;
    let n = h.said().len();
    h.core.tick(TQ + 7 * 60_000).await;
    assert_eq!(h.said().len(), n + 1);
}

#[tokio::test]
async fn 沒說幾點重置_照舊一小時後試一次_還沒到不試() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ).await;
    let limit = || WorkerLine::Line(json!({"type": "result", "is_error": true, "result": "You've hit your limit"}).to_string());
    h.core.on_worker_line(limit(), TQ).await;
    h.core.on_worker_line(limit(), TQ + 1).await;
    let n = h.said().len();
    h.core.tick(TQ + 3_590_000).await;
    assert_eq!(h.said().len(), n);
    h.core.tick(TQ + 3_600_001).await;
    assert_eq!(h.said().len(), n + 1);
}
