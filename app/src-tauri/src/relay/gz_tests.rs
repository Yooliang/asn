use super::*;
use std::io::Write;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn packed(t: &str) -> Vec<u8> {
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    e.write_all(t.as_bytes()).unwrap();
    e.finish().unwrap()
}

async fn server(status: &'static str, encoding: &'static str, body: Vec<u8>) -> (String, Arc<Mutex<Vec<String>>>) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/relay", l.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(vec![]));
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            let mut b = vec![0u8; 8192];
            let n = s.read(&mut b).await.unwrap_or(0);
            log.lock().unwrap().push(String::from_utf8_lossy(&b[..n]).to_lowercase());
            let head = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\n{encoding}content-length: {}\r\nconnection: close\r\n\r\n", body.len());
            let _ = s.write_all(head.as_bytes()).await;
            let _ = s.write_all(&body).await;
            let _ = s.shutdown().await;
        }
    });
    (url, seen)
}

fn relay(url: &str) -> Relay {
    Relay::new(url.into(), "k".into(), "n".into(), "w".into())
}

const GZ: &str = "content-encoding: gzip\r\n";

#[tokio::test]
async fn _7660_呼叫後台說收壓縮的_回來的內容解開後跟沒壓縮一樣() {
    let text = json!({ "windows": (0..200).map(|i| json!({ "name": format!("夥伴{i}"), "status": "忙碌" })).collect::<Vec<_>>() }).to_string();
    let small = packed(&text);
    assert!(small.len() * 5 < text.len());
    let (gz, seen) = server("200 OK", GZ, small).await;
    let (plain, _) = server("200 OK", "", text.clone().into_bytes()).await;
    let want: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(relay(&gz).api("list", None).await.unwrap(), want);
    assert_eq!(relay(&plain).api("list", None).await.unwrap(), want, "後台沒壓縮照舊");
    assert_eq!(relay(&gz).call_with_key("k2", "whoami", None).await.unwrap(), (200, want));
    let seen = seen.lock().unwrap();
    assert!(seen.len() == 2 && seen.iter().all(|r| r.contains("accept-encoding: gzip")), "{seen:?}");
}

#[tokio::test]
async fn _7660_壓縮的錯誤回應照樣讀得到代碼() {
    let (url, _) = server("403 Forbidden", GZ, packed(r#"{"error":"quota","scope":"day"}"#)).await;
    assert_eq!(relay(&url).api("send", None).await.unwrap_err(), "send HTTP 403 quota:day");
    let (url, _) = server("500 Internal Server Error", GZ, packed(r#"{"error":"internal"}"#)).await;
    assert_eq!(relay(&url).api("list", None).await.unwrap_err(), "list HTTP 500 internal");
}

#[tokio::test]
async fn _7660_壓縮的內容壞掉_寄信不當成功() {
    let mut half = packed(&json!({ "id": "x".repeat(4000) }).to_string());
    half.truncate(half.len() / 2);
    let (url, _) = server("200 OK", GZ, half).await;
    let body = json!({ "to": "b", "body": "嗨", "client_id": "11111111-2222-4333-8444-555555555555" });
    let e = relay(&url).api("send", Some(body)).await.unwrap_err();
    assert!(e.contains(crate::err_code::READ_BROKEN), "{e}");
}

#[test]
fn _7660_解開後超過上限就停_剛好在上限的照收() {
    let small = packed(&"a".repeat(4000));
    assert_eq!(gz::unpack(&small, 4000), Ok("a".repeat(4000)));
    assert_eq!(gz::unpack(&small, 3999), Err(()));
}
