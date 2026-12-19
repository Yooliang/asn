use super::*;
use super::quota_it::quota_line;

const TQ: u64 = T0 + 400 * 86_400_000;

#[tokio::test]
async fn t1938_重置後試送加零到六十秒抖動_不同台不在同一時刻() {
    let resets = TQ / 1000 + 1800;
    let mut untils = Vec::new();
    for jitter in [0u64, 30_000, 60_000, 999_999] {
        let mut h = harness(&[("T-乙", "idle")]).await;
        h.core.quota_jitter = Arc::new(move || jitter);
        h.fr.put(mail(1, json!({})));
        h.core.pull("test", TQ).await;
        h.core.on_worker_line(quota_line(resets), TQ + 1000).await;
        let want = resets * 1000 + 60_000 + jitter.min(60_000);
        assert_eq!(h.core.inbox_hold_until(), Some(want), "jitter={jitter}");
        untils.push(want);
        if jitter == 30_000 {
            h.core.tick(resets * 1000 + 60_000).await;
            assert_eq!(h.said().len(), 1, "舊的固定時刻還沒到抖動後的試送時間，不送");
            h.core.tick(want).await;
            assert_eq!(h.said().len(), 2, "到抖動後的時刻才試送最舊的一封");
        }
    }
    untils.sort_unstable();
    untils.dedup();
    assert_eq!(untils.len(), 3, "0、30 秒、60 秒三種抖動落在三個不同時刻，超過上限的夾到 60 秒");
}
