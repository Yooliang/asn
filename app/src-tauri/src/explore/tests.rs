use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn serve(reply: &'static [u8], wait: Duration) -> (String, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("開得了本機埠");
    let url = format!("http://{}/explore/content.json", listener.local_addr().expect("有位址"));
    let task = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.expect("有人連進來");
        let mut buf = vec![0u8; 4096];
        let n = sock.read(&mut buf).await.expect("讀得到請求");
        tokio::time::sleep(wait).await;
        if sock.write_all(reply).await.is_err() {
            return String::new();
        }
        String::from_utf8_lossy(&buf[..n]).to_lowercase()
    });
    (url, task)
}

fn plain() -> reqwest::Client {
    client(false, Duration::from_millis(600)).expect("建得出連線")
}

const NOW: Duration = Duration::ZERO;

#[tokio::test]
async fn 正常拿到內容和標記() {
    let (url, task) = serve(b"HTTP/1.1 200 OK\r\netag: \"r7\"\r\ncontent-length: 7\r\n\r\n{\"a\":1}", NOW).await;
    let got = content(&plain(), &url, None).await;
    assert_eq!(got, Ok(Content { same: false, etag: "\"r7\"".into(), text: "{\"a\":1}".into() }));
    assert!(!task.await.expect("跑完").contains("if-none-match"));
}

#[tokio::test]
async fn 帶上次的標記去問_沒變就不重傳() {
    let (url, task) = serve(b"HTTP/1.1 304 Not Modified\r\n\r\n", NOW).await;
    let got = content(&plain(), &url, Some("\"r7\"")).await.expect("拿得到");
    assert!(got.same && got.text.is_empty());
    assert!(task.await.expect("跑完").contains("if-none-match: \"r7\""));
}

#[tokio::test]
async fn 標記有換行或太長就不帶() {
    for bad in ["a\r\nx: 1", "", " ", &"x".repeat(MAX_ETAG + 1)] {
        assert!(!etag_ok(bad), "{bad:?}");
    }
    assert!(etag_ok("W/\"abc\""));
}

#[tokio::test]
async fn 太大_轉址_錯誤碼_逾時都算拿不到() {
    let cases: [(&'static [u8], Duration, &str); 4] = [
        (b"HTTP/1.1 200 OK\r\ncontent-length: 300000\r\n\r\n{", NOW, "太大"),
        (b"HTTP/1.1 302 Found\r\nlocation: https://example.com/\r\ncontent-length: 0\r\n\r\n", NOW, "302"),
        (b"HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n", NOW, "503"),
        (b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}", Duration::from_secs(3), ""),
    ];
    for (reply, wait, word) in cases {
        let (url, task) = serve(reply, wait).await;
        let err = content(&plain(), &url, None).await.expect_err("要失敗");
        assert!(err.contains(word), "{err}");
        task.abort();
    }
}

#[tokio::test]
async fn 正式的連線只准_https() {
    let (url, task) = serve(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}", NOW).await;
    assert!(content(&client(true, TIMEOUT).expect("建得出連線"), &url, None).await.is_err());
    task.abort();
    assert!(SITE.starts_with("https://"));
}

#[test]
fn 圖檔只收我們自己資料夾裡的() {
    assert_eq!(image_url("/explore/img/coffee-1.webp").as_deref(), Some("https://relay.myasn.app/explore/img/coffee-1.webp"));
    assert!(image_url("/explore/img/a_b.png").is_some());
    for bad in ["/explore/img/../x.png", "/explore/img/a/b.png", "/explore/img/.png", "/explore/img/A.png", "/explore/img/a.svg", "/ads/a.png", "https://evil.example/a.png", "/explore/img/a.png?x=1", ""] {
        assert!(image_url(bad).is_none(), "{bad}");
    }
}
