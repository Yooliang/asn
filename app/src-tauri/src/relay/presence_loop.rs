//! 在線回報迴圈：不掛 gui，電腦版（lib/setup.rs）與無視窗版共用同一份（#2865）。
//! 每次回報成功後做什麼（電腦版接更新與安裝請求）由呼叫端傳進來。
use super::*;

/// 沒有環境變數時每隔多久回報一次（毫秒）；ASN_PRESENCE_MS 可改
pub const PRESENCE_EVERY_MS: u64 = 60_000;

/// 等 `first` 之後開始回報，回報成功就呼叫 `on_ok`，再等 `every` 或被 `presence_wake` 叫醒（前端改狀態會叫醒立刻回報）。
/// `report_presence` 回 false（後台還沒部署、或已送過離線）就結束，直到下次啟動。其他失敗它自己記 log、回 true，下一輪再試
pub async fn presence_loop<F, Fut>(r: &Relay, version: &str, first: Duration, every: Duration, mut on_ok: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    tokio::time::sleep(first).await;
    while r.report_presence(version, Duration::from_secs(10)).await {
        on_ok().await;
        tokio::select! {
            _ = tokio::time::sleep(every) => {}
            _ = r.presence_wake.notified() => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::fake_server;
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    async fn wait_for(n: &Arc<AtomicUsize>, want: usize) -> bool {
        for _ in 0..200 {
            if n.load(Ordering::SeqCst) >= want {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    #[tokio::test]
    async fn 在線回報迴圈_成功就呼叫回呼_被叫醒立刻再回報_後台未部署就結束() {
        let (url, seen) = fake_server(200);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        let n = Arc::new(AtomicUsize::new(0));
        let (r2, n2) = (r.clone(), n.clone());
        let h = tokio::spawn(async move {
            presence_loop(&r2, "0.1.13", Duration::from_millis(1), Duration::from_secs(3600), move || {
                let n3 = n2.clone();
                async move {
                    n3.fetch_add(1, Ordering::SeqCst);
                }
            })
            .await
        });
        assert!(wait_for(&n, 1).await, "第一次回報成功就呼叫回呼");
        r.presence_wake.notify_one();
        assert!(wait_for(&n, 2).await, "間隔一小時也被叫醒立刻再回報");
        assert_eq!(seen.lock().unwrap().len(), 2);
        h.abort();
        // 404＝後台還沒部署：迴圈結束、回呼不呼叫
        let (url, seen) = fake_server(404);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        let n = Arc::new(AtomicUsize::new(0));
        let n5 = n.clone();
        tokio::time::timeout(
            Duration::from_secs(5),
            presence_loop(&r, "0.1.13", Duration::from_millis(1), Duration::from_secs(3600), move || {
                let n6 = n5.clone();
                async move {
                    n6.fetch_add(1, Ordering::SeqCst);
                }
            }),
        )
        .await
        .expect("後台未部署時迴圈要自己結束");
        assert_eq!(n.load(Ordering::SeqCst), 0);
        assert_eq!(seen.lock().unwrap().len(), 1);
    }
}
