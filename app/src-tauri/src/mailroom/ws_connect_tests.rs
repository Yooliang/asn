use crate::ws_connect::{connect_request, connect_via, connect_via_timeout, parse_proxy, proxy_from_env, resolve_proxy, Proxy};
use std::time::Duration;
use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    move |k: &str| map.get(k).cloned()
}

#[test]
fn _3382_沒設代理就直連() {
    assert_eq!(proxy_from_env("wss", "relay.example", 443, env_of(&[])).unwrap(), None);
    assert_eq!(proxy_from_env("wss", "relay.example", 443, env_of(&[("HTTPS_PROXY", "  ")])).unwrap(), None);
}

#[test]
fn _3382_讀https_proxy與帳密() {
    let p = proxy_from_env("wss", "relay.example", 443, env_of(&[("HTTPS_PROXY", "http://user:p%40ss@proxy.example:3128")])).unwrap().unwrap();
    assert_eq!(p.host, "proxy.example");
    assert_eq!(p.port, 3128);
    let req = connect_request("relay.example:443", &p);
    assert!(req.starts_with("CONNECT relay.example:443 HTTP/1.1\r\n"), "{req}");
    assert!(req.contains("Proxy-Authorization: Basic dXNlcjpwQHNz\r\n"), "{req}");
}

#[test]
fn _3382_no_proxy命中就直連() {
    let env = env_of(&[("HTTPS_PROXY", "http://proxy.example:3128"), ("NO_PROXY", "localhost,.example.com,other.example:8443")]);
    assert_eq!(proxy_from_env("wss", "api.example.com", 443, &env).unwrap(), None);
    assert_eq!(proxy_from_env("wss", "other.example", 443, &env).unwrap().map(|p| p.host), Some("proxy.example".into()));
    assert_eq!(proxy_from_env("wss", "other.example", 8443, &env).unwrap(), None);
}

#[test]
fn _3382_不支援的代理種類講清楚() {
    let err = parse_proxy("socks5://proxy.example:1080").unwrap_err();
    assert!(err.contains("socks5"), "{err}");
}

async fn ws_echo_server() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        if let Ok((stream, _)) = listener.accept().await {
            if let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await {
                if let Some(Ok(msg)) = ws.next().await {
                    let _ = ws.send(msg).await;
                }
            }
        }
    });
    port
}

#[tokio::test]
async fn _3382_沒代理直連本機ws() {
    let port = ws_echo_server().await;
    let (mut ws, _) = connect_via(format!("ws://127.0.0.1:{port}/link"), None).await.unwrap();
    ws.send(Message::text("ping")).await.unwrap();
    let got = ws.next().await.unwrap().unwrap();
    assert_eq!(got.to_text().unwrap(), "ping");
}

#[tokio::test]
async fn _3382_經代理connect接上ws() {
    let target_port = ws_echo_server().await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    let seen = std::sync::Arc::new(tokio::sync::Mutex::new(String::new()));
    let seen2 = seen.clone();
    tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            client.read_exact(&mut byte).await.unwrap();
            head.push(byte[0]);
        }
        *seen2.lock().await = String::from_utf8_lossy(&head).to_string();
        client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await.unwrap();
        let mut upstream = tokio::net::TcpStream::connect(("127.0.0.1", target_port)).await.unwrap();
        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
    });
    let proxy = parse_proxy(&format!("http://user:pass@127.0.0.1:{proxy_port}")).unwrap();
    let (mut ws, _) = connect_via("ws://relay.invalid:8443/link", proxy).await.unwrap();
    ws.send(Message::text("hello")).await.unwrap();
    let got = ws.next().await.unwrap().unwrap();
    assert_eq!(got.to_text().unwrap(), "hello");
    let head = seen.lock().await.clone();
    assert!(head.starts_with("CONNECT relay.invalid:8443 HTTP/1.1\r\n"), "{head}");
    assert!(head.contains("Proxy-Authorization: Basic dXNlcjpwYXNz\r\n"), "{head}");
}

#[tokio::test]
async fn _3382_代理拒絕時錯誤不帶帳密() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 1024];
        let _ = client.read(&mut buf).await;
        let _ = client.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await;
    });
    let proxy = Proxy { host: "127.0.0.1".into(), port: proxy_port, auth: Some("c2VjcmV0".into()) };
    let err = connect_via("wss://relay.invalid/link", Some(proxy)).await.unwrap_err().to_string();
    assert!(err.contains("407"), "{err}");
    assert!(!err.contains("c2VjcmV0") && !err.contains("secret"), "{err}");
}

#[test]
fn _3382_非linux不讀代理照舊直連() {
    let env = env_of(&[("ALL_PROXY", "socks5://proxy.example:1080")]);
    assert_eq!(resolve_proxy(false, "wss", "relay.example", 443, &env).unwrap(), None);
    assert!(resolve_proxy(true, "wss", "relay.example", 443, &env).unwrap_err().contains("socks5"));
}

#[test]
fn _3382_no_proxy萬用與ipv6() {
    let env = env_of(&[("HTTPS_PROXY", "http://proxy.example:3128"), ("NO_PROXY", "*.example.com,[::1]:8443,2001:db8::1")]);
    assert_eq!(proxy_from_env("wss", "api.example.com", 443, &env).unwrap(), None);
    assert_eq!(proxy_from_env("wss", "::1", 8443, &env).unwrap(), None);
    assert!(proxy_from_env("wss", "::1", 443, &env).unwrap().is_some());
    assert_eq!(proxy_from_env("wss", "2001:db8::1", 443, &env).unwrap(), None);
}

#[test]
fn _3382_帳號沒密碼補冒號且debug遮罩() {
    let p = parse_proxy("http://user@proxy.example:3128").unwrap().unwrap();
    assert!(connect_request("relay.example:443", &p).contains("Proxy-Authorization: Basic dXNlcjo=\r\n"));
    let shown = format!("{p:?}");
    assert!(shown.contains("***") && !shown.contains("dXNlcjo="), "{shown}");
}

#[tokio::test]
async fn _3382_代理不回應會逾時() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (_client, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_secs(5)).await;
    });
    let proxy = parse_proxy(&format!("http://127.0.0.1:{proxy_port}")).unwrap();
    let started = std::time::Instant::now();
    let err = connect_via_timeout("wss://relay.invalid/link", proxy, Duration::from_millis(150)).await.unwrap_err().to_string();
    assert!(err.contains("timed out"), "{err}");
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
}

#[tokio::test]
async fn _3382_代理回其他2xx也接上ws() {
    let target_port = ws_echo_server().await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut client, _) = listener.accept().await.unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            client.read_exact(&mut byte).await.unwrap();
            head.push(byte[0]);
        }
        client.write_all(b"HTTP/1.1 201 Created\r\n\r\n").await.unwrap();
        let mut upstream = tokio::net::TcpStream::connect(("127.0.0.1", target_port)).await.unwrap();
        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
    });
    let proxy = parse_proxy(&format!("http://127.0.0.1:{proxy_port}")).unwrap();
    let (mut ws, _) = connect_via("ws://relay.invalid:8443/link", proxy).await.unwrap();
    ws.send(Message::text("hi")).await.unwrap();
    assert_eq!(ws.next().await.unwrap().unwrap().to_text().unwrap(), "hi");
}

#[test]
fn _3382_代理沒寫埠號用80() {
    assert_eq!(parse_proxy("http://proxy.example").unwrap().unwrap().port, 80);
    assert_eq!(parse_proxy("http://[2001:db8::1]").unwrap().unwrap().port, 80);
    assert_eq!(parse_proxy("http://proxy.example:3128").unwrap().unwrap().port, 3128);
}
