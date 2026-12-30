use super::*;
use futures_util::{SinkExt, StreamExt};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

async fn head(s: &mut TcpStream) -> String {
    let mut got = vec![];
    while !got.ends_with(b"\r\n\r\n") {
        got.push(s.read_u8().await.unwrap());
    }
    String::from_utf8(got).unwrap()
}

async fn fake_proxy(answer: &'static str) -> (u16, Arc<Mutex<Vec<String>>>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let asked = Arc::new(Mutex::new(vec![]));
    let seen = asked.clone();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            let ask = head(&mut s).await;
            seen.lock().unwrap().push(ask);
            s.write_all(answer.as_bytes()).await.unwrap();
            if !answer.contains(" 200 ") { continue }
            let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
            while let Some(Ok(m)) = ws.next().await {
                if m.is_text() { ws.send(m).await.unwrap() }
            }
        }
    });
    (port, asked)
}

fn through(port: u16) -> Matcher {
    let proxy = format!("http://boss:s3cret@127.0.0.1:{port}");
    Matcher::builder().all(proxy).no("inside.test").build()
}

#[tokio::test]
async fn 公司網路要經過代理_即時連線從代理走_帶帳密_收送都通() {
    let (port, asked) = fake_proxy("HTTP/1.1 200 Connection established\r\nVia: x\r\n\r\n").await;
    let (mut ws, _) = dial_via("ws://bell.test:8443/socket?x=1", &through(port)).await.unwrap();
    ws.send(Message::text("在嗎")).await.unwrap();
    assert_eq!(ws.next().await.unwrap().unwrap(), Message::text("在嗎"));
    let ask = asked.lock().unwrap()[0].clone();
    assert!(ask.starts_with("CONNECT bell.test:8443 HTTP/1.1\r\nHost: bell.test:8443\r\n"), "{ask}");
    assert!(ask.contains("Proxy-Authorization: Basic Ym9zczpzM2NyZXQ=\r\n"), "{ask}");
}

#[tokio::test]
async fn 代理不讓過_算連不上_錯誤裡沒有帳密() {
    for (answer, want) in [("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n", "407"), ("HTTP/1.1 403 Forbidden\r\n\r\n", "403"), ("nonsense\r\n\r\n", "proxy said")] {
        let (port, _) = fake_proxy(answer).await;
        let e = dial_via("ws://bell.test/socket", &through(port)).await.unwrap_err().to_string();
        assert!(e.contains(want) && !e.contains("s3cret") && !e.contains("Ym9z"), "{e}");
    }
}

#[tokio::test]
async fn 代理開了通道卻不轉送_或整個不回_都不會一直等() {
    for answer in ["HTTP/1.1 200 Connection established\r\n\r\n", ""] {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            head(&mut s).await;
            s.write_all(answer.as_bytes()).await.unwrap();
            std::future::pending::<()>().await;
        });
        let e = tokio::time::timeout(Duration::from_secs(10), dial_via("ws://bell.test/socket", &through(port))).await.expect("一直等").unwrap_err();
        assert!(matches!(&e, Error::Io(io) if io.kind() == ErrorKind::TimedOut), "{e}");
    }
}

#[test]
fn 走不走代理_照網址和不經過代理的清單() {
    let go = |m: &Matcher, u: &str| way(m, &u.parse().unwrap()).map(|(_, to)| to);
    let m = through(1);
    assert_eq!(go(&m, "wss://bell.test/socket").as_deref(), Some("bell.test:443"));
    assert_eq!(go(&m, "ws://bell.test/socket").as_deref(), Some("bell.test:80"));
    for direct in ["wss://inside.test/x", "ws://127.0.0.1:9/x", "ws://localhost:9/x", "ws://[::1]:9/x"] {
        assert_eq!(go(&m, direct), None, "{direct}");
    }
    assert_eq!(go(&Matcher::builder().build(), "wss://bell.test/x"), None);
    assert_eq!(go(&Matcher::builder().all("socks5://127.0.0.1:1").build(), "wss://bell.test/x"), None, "不認得的代理照舊直接連");
}

#[tokio::test]
async fn 沒有代理_照舊直接連() {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (s, _) = l.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(s).await.unwrap();
        ws.send(Message::text("直連")).await.unwrap();
    });
    let (mut ws, _) = dial_via(format!("ws://127.0.0.1:{port}/x"), &through(1)).await.unwrap();
    assert_eq!(ws.next().await.unwrap().unwrap(), Message::text("直連"));
}

#[test]
fn 三條即時連線都從同一支撥出去_不會有一條沒走代理_7687() {
    for (file, src) in [("bell.rs", include_str!("bell.rs")), ("link_run.rs", include_str!("link_run.rs")), ("presence_conn.rs", include_str!("presence_conn.rs"))] {
        assert!(src.contains("crate::ws_dial::dial(") && !src.contains("connect_async"), "{file}");
    }
}
