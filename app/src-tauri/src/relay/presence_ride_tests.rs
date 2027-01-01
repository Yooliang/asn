use super::*;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn backend(calls: Arc<Mutex<Vec<String>>>) -> String {
    backend_saying(calls, |_| (200, r#"{"ok":true,"live_seconds":600}"#)).await
}

pub(super) async fn backend_saying(calls: Arc<Mutex<Vec<String>>>, say: impl Fn(usize) -> (u16, &'static str) + Send + Sync + 'static) -> String {
    let say = Arc::new(say);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let (calls, say) = (calls.clone(), say.clone());
            tokio::spawn(async move {
                let mut buf = vec![];
                let mut tmp = [0u8; 8192];
                loop {
                    let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
                        match sock.read(&mut tmp).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&tmp[..n]),
                        }
                        continue;
                    };
                    let head = String::from_utf8_lossy(&buf[..end]).to_lowercase();
                    let len = head.lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0);
                    while buf.len() < end + 4 + len {
                        match sock.read(&mut tmp).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&tmp[..n]),
                        }
                    }
                    let path = head.split(' ').nth(1).unwrap_or("");
                    let call = format!("{path} {}", String::from_utf8_lossy(&buf[end + 4..end + 4 + len]));
                    buf.drain(..end + 4 + len);
                    let (code, text) = {
                        let mut calls = calls.lock().unwrap();
                        calls.push(call);
                        say(calls.len() - 1)
                    };
                    let out = format!("HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{text}", text.len());
                    if sock.write_all(out.as_bytes()).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
    url
}

async fn riding() -> (Arc<Relay>, Arc<Mutex<Vec<String>>>, tokio::task::JoinHandle<()>) {
    let calls = Arc::new(Mutex::new(vec![]));
    let url = backend(calls.clone()).await;
    let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
    r.link.polls.set(crate::poll_pace::Health::Well, || true);
    let r2 = r.clone();
    let h = tokio::spawn(async move { presence_loop(&r2, "0.4.26", Duration::from_secs(1), Duration::from_secs(60), || async {}).await });
    tokio::time::sleep(Duration::from_secs(2)).await;
    (r, calls, h)
}

pub(super) fn reports(calls: &Arc<Mutex<Vec<String>>>) -> usize {
    calls.lock().unwrap().iter().filter(|p| p.contains("asn_presence")).count()
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏那次帶了在線回報_後台收了_自己那次就照補漏的時間往後延() {
    let (r, calls, h) = riding().await;
    assert_eq!(reports(&calls), 1, "開頭先自己報一次，拿到十分鐘");
    tokio::time::sleep(Duration::from_secs(300)).await;
    let body = r.resume_asking("resume", Some(json!({"cursor": {}}))).unwrap();
    assert_eq!(body["presence"]["next_within"], json!(600), "補漏帶上一樣的在線回報");
    assert_eq!(body["presence"]["status"], json!("online"));
    r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true, "live_seconds": 600}})));
    tokio::time::sleep(Duration::from_secs(400)).await;
    assert_eq!(reports(&calls), 1, "原本第十分鐘那次不用自己報");
    tokio::time::sleep(Duration::from_secs(201)).await;
    assert_eq!(reports(&calls), 1, "多等一分鐘，同時到期的那次補漏會先帶走");
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(reports(&calls), 2, "沒有再搭補漏，照補漏那次往後十一分鐘自己報");
    assert!(super::presence_loop::RIDE_SLACK < Duration::from_secs(150), "後台多給兩分半，多等的要在裡面");
    h.abort();
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏每十分鐘帶著_跟自己報的十分鐘撞在同一刻也讓補漏帶_不會兩邊都報() {
    let (r, calls, h) = riding().await;
    tokio::time::sleep(Duration::from_secs(598)).await;
    for round in 1..=6 {
        if round > 1 {
            tokio::time::sleep(Duration::from_secs(600)).await;
        }
        let _ = r.resume_asking("resume", Some(json!({"cursor": {}}))).unwrap();
        r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true, "live_seconds": 600}})));
        assert_eq!(reports(&calls), 1, "第 {round} 次補漏");
    }
    h.abort();
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏失敗或後台沒收在線那段_自己照原本的十分鐘報() {
    for answer in [Err("resume HTTP 500".to_string()), Ok(json!({"v": 1})), Ok(json!({"v": 1, "presence": {"error": "internal", "status": 500}}))] {
        let (r, calls, h) = riding().await;
        tokio::time::sleep(Duration::from_secs(300)).await;
        assert!(r.resume_asking("resume", Some(json!({}))).unwrap().get("presence").is_some());
        r.resume_heard("resume", &answer);
        tokio::time::sleep(Duration::from_secs(301)).await;
        assert_eq!(reports(&calls), 2, "{answer:?}");
        h.abort();
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_沒放慢或後台沒給有效期_補漏不帶在線回報() {
    let calls = Arc::new(Mutex::new(vec![]));
    let url = backend(calls).await;
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    assert!(r.resume_asking("resume", Some(json!({}))).unwrap().get("presence").is_none(), "還沒拿到有效期");
    assert!(r.resume_asking("room_list", None).is_none());
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏帶回遠端更新或安裝請求_馬上叫醒在線回報去處理_不等原本十分鐘() {
    let calls = Arc::new(Mutex::new(vec![]));
    let url = backend(calls.clone()).await;
    let r = Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
    r.link.polls.set(crate::poll_pace::Health::Well, || true);
    let handled = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (r2, n) = (r.clone(), handled.clone());
    let h = tokio::spawn(async move {
        presence_loop(&r2, "0.4.26", Duration::from_secs(1), Duration::from_secs(60), move || {
            n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async {}
        })
        .await
    });
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(handled.load(std::sync::atomic::Ordering::SeqCst), 1, "前提：開頭自己報一次");
    tokio::time::sleep(Duration::from_secs(100)).await;
    let _ = r.resume_asking("resume", Some(json!({"cursor": {}}))).unwrap();
    r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true, "live_seconds": 600, "update_requested": true}})));
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(handled.load(std::sync::atomic::Ordering::SeqCst), 2, "後台已經記成取走了，這台要馬上接手");
    let _ = r.resume_asking("resume", Some(json!({"cursor": {}}))).unwrap();
    r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true, "live_seconds": 600}})));
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(handled.load(std::sync::atomic::Ordering::SeqCst), 2, "沒有請求就不叫醒");
    h.abort();
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏帶走了新名字_不用再自己報一次() {
    let (r, calls, h) = riding().await;
    *r.window.lock().unwrap() = "小希".into();
    let body = r.resume_asking("resume", Some(json!({}))).unwrap();
    assert!(body["presence"].to_string().contains("小希"));
    r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true, "live_seconds": 600}})));
    tokio::time::sleep(Duration::from_secs(300)).await;
    assert_eq!(reports(&calls), 1);
    h.abort();
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏在路上時狀態或名字改了_補漏的舊內容後到_一分鐘內再報一次新的() {
    for change in ["狀態", "說明", "名字"] {
        let (r, calls, h) = riding().await;
        assert!(r.resume_asking("resume", Some(json!({}))).unwrap().get("presence").is_some());
        match change {
            "狀態" => r.presence.lock().unwrap().0 = "busy".into(),
            "說明" => r.presence.lock().unwrap().1 = "開會".into(),
            _ => *r.window.lock().unwrap() = "小希".into(),
        }
        r.presence_wake.notify_one();
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(reports(&calls), 2, "{change}：改了馬上報");
        r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true, "live_seconds": 600}})));
        tokio::time::sleep(Duration::from_secs(61)).await;
        assert_eq!(reports(&calls), 3, "{change}：舊內容後到，補報一次");
        tokio::time::sleep(Duration::from_secs(300)).await;
        assert_eq!(reports(&calls), 3, "{change}：報過就不再多報");
        h.abort();
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_補漏帶了在線回報_後台收了但沒給有效期_回到每分鐘報() {
    let (r, calls, h) = riding().await;
    let _ = r.resume_asking("resume", Some(json!({}))).unwrap();
    r.resume_heard("resume", &Ok(json!({"v": 1, "presence": {"ok": true}})));
    tokio::time::sleep(Duration::from_secs(290)).await;
    assert!(reports(&calls) >= 2, "後台那邊只剩五分鐘，不能等到第十分鐘才報");
    h.abort();
}

#[tokio::test(start_paused = true)]
async fn _8823_門鈴每半分鐘斷一次接一次_改了名字還是一分鐘內報() {
    let (r, calls, h) = riding().await;
    *r.window.lock().unwrap() = "小希".into();
    for i in 0..4 {
        r.link.polls.bell(i % 2 == 0);
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
    assert_eq!(reports(&calls), 2);
    h.abort();
}
