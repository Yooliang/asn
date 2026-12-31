use super::*;

pub const PRESENCE_EVERY_MS: u64 = 60_000;

pub const PRESENCE_LIVE_S: u64 = 600;
pub(super) const RIDE_SLACK: Duration = Duration::from_secs(60);

pub(super) fn live_ms_of(v: &Value) -> u64 {
    v.get("live_seconds").and_then(Value::as_u64).filter(|s| *s > 0).map_or(0, |s| s.min(PRESENCE_LIVE_S) * 1000)
}

const PRESENCE_SLOW_FACTOR: u32 = 5;

#[derive(Clone, PartialEq)]
pub struct Said {
    pub(super) name: String,
    pub(super) status: String,
    pub(super) psm: String,
    pub(super) caps: Option<Value>,
}

impl Relay {
    pub(super) fn presence_now(&self) -> Said {
        let (status, psm) = self.presence.lock().unwrap().clone();
        Said { name: self.window_name(), status, psm: crate::nowplaying::compose_psm(&psm, &self.now_playing.current()), caps: self.caps() }
    }

    fn presence_outdated(&self) -> bool {
        let now = self.presence_now();
        self.presence_said.lock().unwrap().as_ref() != Some(&now)
    }
}

fn front_every(every: Duration) -> Duration {
    every * 3 / 2
}

pub async fn presence_loop<F, Fut>(r: &Relay, version: &str, first: Duration, every: Duration, mut on_ok: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    tokio::time::sleep(first).await;
    let mut pace = r.link.polls.watch();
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
        let Some(live) = r.presence_live_wait().or_else(|| r.presence_front_calm().then(|| front_every(every))) else {
            tokio::select! {
                _ = tokio::time::sleep(every) => {}
                _ = r.presence_wake.notified() => {}
            }
            continue;
        };
        let mut due = tokio::time::Instant::now() + live;
        let mut look = tokio::time::Instant::now() + every;
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until(due) => match (r.presence_covered_after(due - live), r.presence_live_wait()) {
                    (Some(covered), Some(live)) => due = covered + live + RIDE_SLACK,
                    _ => break,
                },
                _ = r.presence_wake.notified() => break,
                _ = r.foreground_gone(), if r.presence_foreground() == Some(true) => break,
                _ = pace.turned() => if !r.presence_live_wanted() && !r.presence_front_calm() {
                    break;
                },
                _ = tokio::time::sleep_until(look) => {
                    if r.presence_outdated() || (r.presence_live_wait().is_none() && !r.presence_front_calm()) {
                        break;
                    }
                    look = tokio::time::Instant::now() + every;
                },
            }
        }
    }
}

pub const HEADLESS_NO_SETUP: &str = "這台是無視窗版，暫時不能從遠端安裝，請在這台用 asn-bridge login 登入";
pub const LOGIN_WINDOW_MODE: &str = "login_window";
pub fn login_window_unavailable() -> String {
    crate::i18n::text("zh-Hant", "pi_login.unavailable", &[])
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
    #[cfg(desktop)]
    crate::launch::codex_open::own_provider::tell_other_devices(&r);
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

    fn slow_pace(r: &Relay) {
        r.link.polls.set(crate::poll_pace::Health::Well, || true);
    }

    fn spawn_loop(r: &Arc<Relay>, every: Duration) -> tokio::task::JoinHandle<()> {
        let r2 = r.clone();
        tokio::spawn(async move { presence_loop(&r2, "0.4.26", Duration::from_millis(1), every, || async {}).await })
    }

    async fn sent(seen: &Arc<Mutex<Vec<String>>>, want: usize) -> bool {
        for _ in 0..200 {
            if seen.lock().unwrap().len() >= want {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    #[tokio::test]
    async fn _8823_連線正常已放慢_回報帶十分鐘_後台接受就不照每分鐘報_有變照樣馬上報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(100));
        assert!(sent(&seen, 1).await);
        assert!(seen.lock().unwrap()[0].contains(r#""next_within":600"#), "{}", seen.lock().unwrap()[0]);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(seen.lock().unwrap().len(), 1, "過了好幾個正常間隔也不再報");
        r.set_presence("busy", "開會");
        assert!(sent(&seen, 2).await, "狀態變了馬上報");
        assert!(seen.lock().unwrap()[1].contains(r#""status":"busy""#));
        h.abort();
    }

    #[tokio::test]
    async fn _8918_在線回報失敗_就不再照後台給的十分鐘放慢_下一次照原間隔報() {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let codes = Arc::new(Mutex::new(vec![200u16, 500]));
        let c2 = codes.clone();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let mut buf = vec![0u8; 8192];
                let _ = c.read(&mut buf);
                let code = { let mut q = c2.lock().unwrap(); if q.len() > 1 { q.remove(0) } else { q[0] } };
                let body = if code == 200 { r#"{"ok":true,"live_seconds":600}"# } else { r#"{"error":"internal"}"# };
                let _ = write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
        slow_pace(&r);
        assert!(r.report_presence("0.4.26", Duration::from_secs(5)).await);
        assert_eq!(r.presence_live_wait(), Some(Duration::from_secs(600)), "前提：後台接受十分鐘");
        assert!(r.report_presence("0.4.26", Duration::from_secs(5)).await);
        assert_eq!(r.presence_live_wait(), None, "這次報失敗，後台不一定還記得十分鐘，照原間隔報");
    }

    #[tokio::test]
    async fn _8823_沒放慢或後台沒回秒數_照每個間隔報_不帶秒數() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 3).await, "沒放慢照每個間隔報");
        assert!(!seen.lock().unwrap().iter().any(|b| b.contains("next_within")));
        h.abort();
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 3).await, "舊後台沒回秒數，就算放慢也照每個間隔報");
        h.abort();
    }

    #[tokio::test]
    async fn _8823_手機在前景_推播要看前景_繼續報也不帶秒數() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()).with_foreground_report());
        r.set_foreground(true);
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 3).await);
        assert!(!seen.lock().unwrap().iter().any(|b| b.contains("next_within")));
        h.abort();
    }

    fn server_saying(bodies: Vec<&'static str>) -> (String, Arc<AtomicUsize>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let hits = Arc::new(AtomicUsize::new(0));
        let n = hits.clone();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let _ = c.read(&mut [0u8; 8192]);
                let body = bodies[n.fetch_add(1, Ordering::SeqCst).min(bodies.len() - 1)];
                let _ = write!(c, "HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        (url, hits)
    }

    #[tokio::test]
    async fn _8823_十分鐘才報一次時_連線來叫就馬上去領安裝請求_沒做完之前照每個間隔報() {
        let quiet = r#"{"ok":true,"live_seconds":600}"#;
        let asked = r#"{"ok":true,"live_seconds":600,"setup_requested":true,"setup_requested_by":"u1"}"#;
        let (url, hits) = server_saying(vec![quiet, asked, quiet]);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(100));
        assert!(wait_for(&hits, 1).await);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(hits.load(Ordering::SeqCst), 1, "前提：這台在等十分鐘");
        r.presence_wake.notify_one();
        assert!(wait_for(&hits, 4).await, "叫一聲就去領，還沒做完就照每個間隔報");
        assert!(r.take_setup_request().is_some(), "請求領到了");
        assert!(wait_for(&hits, 5).await);
        tokio::time::sleep(Duration::from_millis(200)).await;
        let settled = hits.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(hits.load(Ordering::SeqCst), settled, "做完就回到十分鐘一次");
        h.abort();
    }

    #[tokio::test]
    async fn _8823_十分鐘才報一次時_改了名字或能力_下一個原間隔就報_沒變不多報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        let on = Arc::new(AtomicBool::new(false));
        let on2 = on.clone();
        r.set_caps_source("t", Arc::new(move || on2.load(Ordering::SeqCst).then(|| serde_json::json!({ "ask_serve": 1 }))));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(80));
        assert!(sent(&seen, 1).await);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(seen.lock().unwrap().len(), 1, "沒變就不報");
        on.store(true, Ordering::SeqCst);
        assert!(sent(&seen, 2).await, "開了遠端管理這類開關");
        assert!(seen.lock().unwrap()[1].contains(r#""ask_serve":1"#));
        *r.window.lock().unwrap() = "小希".into();
        assert!(sent(&seen, 3).await, "這台改了名字");
        assert!(seen.lock().unwrap()[2].contains("小希"));
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(seen.lock().unwrap().len(), 3);
        h.abort();
    }

    #[tokio::test]
    async fn _8823_有更新或安裝請求還沒處理_照每個間隔報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600,"update_requested":true}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 3).await, "更新請求還沒取走就不放慢");
        assert!(!seen.lock().unwrap()[1].contains("next_within"));
        h.abort();
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600,"setup_requested":true,"setup_requested_by":"u1"}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 3).await, "安裝請求還沒取走就不放慢");
        assert!(!seen.lock().unwrap()[1].contains("next_within"));
        h.abort();
    }

    #[tokio::test]
    async fn _8823_先開始報再放慢_之後節奏只是補漏或門鈴變了_不多報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 1).await);
        slow_pace(&r);
        assert!(sent(&seen, 2).await);
        tokio::time::sleep(Duration::from_millis(150)).await;
        let n = seen.lock().unwrap().len();
        assert_eq!(n, 2, "放慢那一刻已經在等，不因為節奏變了馬上再報");
        assert!(seen.lock().unwrap()[n - 1].contains("next_within"));
        r.link.polls.caught(true);
        r.link.polls.bell(true);
        r.link.polls.caught(false);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(seen.lock().unwrap().len(), n, "補漏、門鈴變了都不是在線變了");
        h.abort();
    }

    #[tokio::test]
    async fn _8823_放慢中連線斷了_馬上回到每個間隔報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 1).await);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(seen.lock().unwrap().len(), 1);
        r.link.polls.set(crate::poll_pace::Health::Lost, || true);
        assert!(sent(&seen, 3).await, "連線斷了就不放慢");
        assert!(!seen.lock().unwrap()[2].contains("next_within"));
        h.abort();
    }

    async fn quiet(seen: &Arc<Mutex<Vec<String>>>) -> usize {
        tokio::time::sleep(Duration::from_millis(400)).await;
        seen.lock().unwrap().len()
    }

    #[tokio::test]
    async fn _8823_手機進背景_報一次帶十分鐘就不再每分鐘報_連線收掉也不多報_回前景馬上報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "手機".into()).with_foreground_report());
        r.set_foreground(true);
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_millis(50));
        assert!(sent(&seen, 2).await, "前景照每個間隔報");
        r.set_foreground(false);
        quiet(&seen).await;
        let gone = seen.lock().unwrap().len();
        let last = seen.lock().unwrap()[gone - 1].clone();
        assert!(last.contains(r#""foreground":false"#) && last.contains(r#""next_within":600"#), "{last}");
        r.link.polls.set(crate::poll_pace::Health::Away, || true);
        r.link.polls.bell(true);
        r.link.polls.bell(false);
        assert_eq!(quiet(&seen).await, gone, "背景裡連線收掉、門鈴斷了又接上，都不多報");
        r.set_foreground(true);
        assert!(sent(&seen, gone + 1).await);
        let back = seen.lock().unwrap()[gone].clone();
        assert!(back.contains(r#""foreground":true"#) && !back.contains("next_within"), "{back}");
        h.abort();
    }

    #[test]
    fn _8823_手機在前景放慢後_一次沒報成再試一次_還在三分鐘內() {
        let every = Duration::from_millis(PRESENCE_EVERY_MS);
        let timeout = Duration::from_secs(10);
        assert!(include_str!("presence_loop.rs").contains("r.report_presence(version, Duration::from_secs(10))"));
        assert!(front_every(every) + timeout + every < Duration::from_secs(180));
    }

    #[tokio::test]
    async fn _8823_手機在前景隔久一點報_頁面被凍住沒說進背景_前景一過期就報() {
        let (url, seen) = super::super::tests::fake_server_with(200, r#"{"ok":true,"live_seconds":600}"#);
        let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "手機".into()).with_foreground_report());
        r.set_foreground_at(true, crate::heartbeat::now_ms() - crate::relay::FG_TTL_MS + 700);
        slow_pace(&r);
        let h = spawn_loop(&r, Duration::from_secs(30));
        assert!(sent(&seen, 1).await);
        assert!(seen.lock().unwrap()[0].contains(r#""foreground":true"#));
        let told = || seen.lock().unwrap().iter().any(|b| b.contains(r#""foreground":false"#));
        for _ in 0..300 {
            if told() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(told(), "前景過期就報，不用等滿四十五秒");
        h.abort();
    }

    #[tokio::test]
    async fn _8823_手機在前景_連線正常隔一倍半才報_不帶秒數_斷線或報失敗就照每個間隔() {
        const EVERY: Duration = Duration::from_millis(200);
        let (code, hits) = (Arc::new(AtomicUsize::new(200)), Arc::new(AtomicUsize::new(0)));
        let r = Arc::new(Relay::new(switchable_server(code.clone(), hits.clone()), "k".into(), "H".into(), "手機".into()).with_foreground_report());
        r.set_foreground(true);
        slow_pace(&r);
        let h = spawn_loop(&r, EVERY);
        let within = |n: u32| {
            let hits = hits.clone();
            async move {
                let was = hits.load(Ordering::SeqCst);
                tokio::time::sleep(EVERY * n).await;
                hits.load(Ordering::SeqCst) - was
            }
        };
        assert!(wait_for(&hits, 1).await);
        let calm = within(10).await;
        assert!((5..=7).contains(&calm), "隔一倍半才報：{calm}");
        code.store(500, Ordering::SeqCst);
        within(2).await;
        let failing = within(10).await;
        assert!(failing >= 8, "報失敗就照每個間隔再試：{failing}");
        code.store(200, Ordering::SeqCst);
        within(2).await;
        r.link.polls.set(crate::poll_pace::Health::Lost, || true);
        let lost = within(10).await;
        assert!(lost >= 8, "連線斷了照每個間隔報：{lost}");
        h.abort();
    }

    #[tokio::test]
    async fn _8823_手機在背景_舊後台沒回秒數_或有請求還沒處理_照每個間隔報() {
        for body in [r#"{"ok":true}"#, r#"{"ok":true,"live_seconds":600,"update_requested":true}"#] {
            let (url, seen) = super::super::tests::fake_server_with(200, body);
            let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "手機".into()).with_foreground_report());
            let h = spawn_loop(&r, Duration::from_millis(50));
            assert!(sent(&seen, 4).await, "{body}");
            h.abort();
        }
    }

    #[test]
    fn _8823_後台接受的秒數_超過十分鐘照十分鐘_沒有或是零當沒接受() {
        assert_eq!(live_ms_of(&serde_json::json!({ "live_seconds": 600 })), 600_000);
        assert_eq!(live_ms_of(&serde_json::json!({ "live_seconds": 9999 })), 600_000);
        assert_eq!(live_ms_of(&serde_json::json!({ "live_seconds": 0 })), 0);
        assert_eq!(live_ms_of(&serde_json::json!({ "live_seconds": "600" })), 0);
        assert_eq!(live_ms_of(&serde_json::json!({ "ok": true })), 0);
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
