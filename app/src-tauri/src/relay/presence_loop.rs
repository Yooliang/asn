use super::*;

pub const PRESENCE_EVERY_MS: u64 = 60_000;

const PRESENCE_SLOW_FACTOR: u32 = 5;

pub async fn presence_loop<F, Fut>(r: &Relay, version: &str, first: Duration, every: Duration, mut on_ok: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    tokio::time::sleep(first).await;
    loop {
        if !r.report_presence(version, Duration::from_secs(10)).await {
            r.presence_wake.notified().await;
            continue;
        }
        on_ok().await;
        #[cfg(desktop)]
        r.report_unsure_update().await;
        if r.presence_slowed() {
            tokio::time::sleep(every * PRESENCE_SLOW_FACTOR).await;
            continue;
        }
        tokio::select! {
            _ = tokio::time::sleep(every) => {}
            _ = r.presence_wake.notified() => {}
        }
    }
}

pub const HEADLESS_NO_SETUP: &str = "這台是無視窗版，暫時不能從遠端安裝，請在這台用 asn-bridge login 登入";
pub const LOGIN_WINDOW_MODE: &str = "login_window";
pub fn login_window_unavailable() -> String {
    crate::i18n::text("zh-Hant", "accounts.login_window_bad", &[])
}

pub async fn refuse_remote_requests(r: &Relay) {
    if let Some(ask) = r.take_setup_request() {
        let why = if ask.mode == LOGIN_WINDOW_MODE { login_window_unavailable() } else { HEADLESS_NO_SETUP.to_string() };
        r.report_setup_result(false, &why, None).await;
    }
}

pub fn spawn_headless<F, Fut>(r: std::sync::Arc<Relay>, mut on_report: F) -> crate::rt::JoinHandle<()>
where
    F: FnMut() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send,
{
    crate::rt::spawn(async move {
        let every = Duration::from_millis(crate::env_ms("ASN_PRESENCE_MS", PRESENCE_EVERY_MS));
        presence_loop(&r, env!("CARGO_PKG_VERSION"), Duration::from_secs(2), every, || {
            let step = on_report();
            let r = &r;
            async move {
                step.await;
                refuse_remote_requests(r).await;
            }
        })
        .await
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
    async fn 在線回報迴圈_成功就呼叫回呼_被叫醒立刻再回報() {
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
    }

    #[tokio::test]
    async fn 送過離線之後_安裝沒成功_叫回來就接著回報在線() {
        let (url, seen) = fake_server(200);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        let n = Arc::new(AtomicUsize::new(0));
        let (r2, n2) = (r.clone(), n.clone());
        let h = tokio::spawn(async move {
            presence_loop(&r2, "0.1.13", Duration::from_millis(1), Duration::from_millis(30), move || {
                n2.fetch_add(1, Ordering::SeqCst);
                async {}
            })
            .await
        });
        assert!(wait_for(&n, 1).await);
        let r3 = r.clone();
        tokio::task::spawn_blocking(move || r3.report_offline_blocking("0.1.13")).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let quiet = n.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(n.load(Ordering::SeqCst), quiet, "送過離線就安靜");
        r.resume_presence();
        assert!(wait_for(&n, quiet + 2).await, "叫回來之後照舊一輪一輪回報");
        assert!(seen.lock().unwrap().last().unwrap().contains(r#""status":"online""#));
        h.abort();
    }

    fn switchable_server(code: Arc<AtomicUsize>, hits: Arc<AtomicUsize>) -> String {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let _ = c.read(&mut [0u8; 8192]);
                let now = code.load(Ordering::SeqCst);
                hits.fetch_add(1, Ordering::SeqCst);
                let _ = write!(c, "HTTP/1.1 {now} X\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{{\"ok\":true}}");
            }
        });
        url
    }

    #[tokio::test]
    async fn 在線回報_3025_收到404放慢再試_叫醒不連打_成功就回正常間隔_只在進出時記錄() {
        for bad in [404, 400] {
            let (code, hits) = (Arc::new(AtomicUsize::new(bad)), Arc::new(AtomicUsize::new(0)));
            let r = Arc::new(Relay::new(switchable_server(code.clone(), hits.clone()), "k".into(), "H".into(), "H-ASN".into()));
            let lines = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
            let l2 = lines.clone();
            r.set_log_sink(Arc::new(move |s: &str| l2.lock().unwrap().push(s.to_string())));
            let r2 = r.clone();
            // 正常間隔 200 毫秒，放慢後是 1 秒
            let h = tokio::spawn(async move { presence_loop(&r2, "0.1.13", Duration::from_millis(1), Duration::from_millis(200), || async {}).await });
            assert!(wait_for(&hits, 1).await);
            r.presence_wake.notify_one();
            tokio::time::sleep(Duration::from_millis(500)).await;
            assert_eq!(hits.load(Ordering::SeqCst), 1, "放慢中：過了正常間隔、也被叫醒，都不再打");
            assert!(wait_for(&hits, 2).await, "不是永久停：放慢後還會再試");
            assert!(!r.presence_reported());
            code.store(200, Ordering::SeqCst);
            assert!(wait_for(&hits, 3).await);
            let recovered = std::time::Instant::now();
            assert!(wait_for(&hits, 5).await);
            assert!(recovered.elapsed() < Duration::from_millis(900), "恢復後回到正常間隔：{:?}", recovered.elapsed());
            assert!(r.presence_reported(), "恢復後推播註冊的前提成立");
            h.abort();
            let lines = lines.lock().unwrap();
            assert_eq!(lines.len(), 2, "進入與恢復各一行：{lines:?}");
            assert!(lines[0].contains(&format!("HTTP {bad}")) && lines[1].contains("recovered"), "{lines:?}");
        }
    }

    fn no_english(s: &str) -> bool {
        !s.replace("asn-bridge login", "").chars().any(|c| c.is_ascii_alphabetic())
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

    #[tokio::test]
    async fn _6602_無視窗版_要求開登入視窗_回到那台登入_不叫人登入_asn() {
        let (url, seen) = fake_server(200);
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        *r.setup_requested.lock().unwrap() = Some(SetupAsk { by: "u".into(), kind: "pi".into(), device: None, mode: LOGIN_WINDOW_MODE.into() });
        refuse_remote_requests(&r).await;
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].contains(r#""ok":false"#) && s[0].contains(&login_window_unavailable()), "{}", s[0]);
        assert!(!s[0].contains(HEADLESS_NO_SETUP));
    }
}
