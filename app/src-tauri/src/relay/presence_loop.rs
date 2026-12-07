//! 在線回報迴圈：電腦版（lib/setup.rs）與無視窗版（headless.rs）共用同一份（#2865）。
//! 迴圈本身不掛 gui；每次回報成功後做什麼（電腦版接更新與安裝請求、無視窗版一律回報「不能」）由呼叫端傳進來。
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

pub const HEADLESS_NO_UPDATE: &str = "這台是無視窗版，暫時不能從遠端更新";
pub const HEADLESS_NO_SETUP: &str = "這台是無視窗版，暫時不能從遠端安裝，請在這台用 asn-bridge login 登入";

/// 無視窗版不能自己更新、也不能從手機安裝並登入；但後台收到請求會記成「已取走」，不回報要等 30～40 分鐘才逾時，
/// 所以有請求就明確回報「不能」，手機那邊馬上看到白話原因
pub async fn refuse_remote_requests(r: &Relay) {
    if r.take_update_request() {
        r.report_update_result(false, HEADLESS_NO_UPDATE).await;
    }
    if r.take_setup_request().is_some() {
        r.report_setup_result(false, HEADLESS_NO_SETUP, None).await;
    }
}

/// 無視窗版啟動在線回報（run 與 run_inbox 都呼叫）；停止時對回傳的把手 abort
pub fn spawn_headless(r: std::sync::Arc<Relay>) -> crate::rt::JoinHandle<()> {
    crate::rt::spawn(async move {
        let every = Duration::from_millis(crate::env_ms("ASN_PRESENCE_MS", PRESENCE_EVERY_MS));
        presence_loop(&r, env!("CARGO_PKG_VERSION"), Duration::from_secs(2), every, || refuse_remote_requests(&r)).await
    })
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

    fn no_english(s: &str) -> bool {
        !s.replace("asn-bridge login", "").chars().any(|c| c.is_ascii_alphabetic())
    }

    #[tokio::test]
    async fn 無視窗版_要求更新一律明確回報不能() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        refuse_remote_requests(&r).await;
        assert!(seen.lock().unwrap().is_empty(), "沒有請求就什麼都不送");
        r.update_requested.store(true, Ordering::SeqCst);
        refuse_remote_requests(&r).await;
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].starts_with("POST /relay?action=asn_update_result"), "{}", s[0]);
        assert!(s[0].contains(r#""ok":false"#) && s[0].contains(HEADLESS_NO_UPDATE), "{}", s[0]);
        assert!(no_english(HEADLESS_NO_UPDATE));
        drop(s);
        assert!(!r.take_update_request(), "請求已被取走，不重複回報");
    }

    #[tokio::test]
    async fn 無視窗版_要求安裝一律明確回報不能() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        *r.setup_requested.lock().unwrap() = Some(SetupAsk { by: "u".into(), kind: "claude".into(), device: None, mode: "install".into() });
        refuse_remote_requests(&r).await;
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].starts_with("POST /relay?action=asn_setup_result"), "{}", s[0]);
        assert!(s[0].contains(r#""ok":false"#) && s[0].contains(HEADLESS_NO_SETUP), "{}", s[0]);
        assert!(no_english(HEADLESS_NO_SETUP));
        drop(s);
        assert!(r.take_setup_request().is_none(), "請求已被取走，不重複回報");
    }
}
