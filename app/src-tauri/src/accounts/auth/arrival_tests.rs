use super::*;

static ARRIVED_PORTS: std::sync::Mutex<Vec<u16>> = std::sync::Mutex::new(vec![]);

fn arrived(port: u16) -> usize {
    ARRIVED_PORTS.lock().unwrap().iter().filter(|p| **p == port).count()
}

pub(super) fn serve_one(l: &TcpListener, delay_ms: u64, status: &str, body: &str) -> String {
    let (mut s, _) = l.accept().unwrap();
    let mut buf = vec![0u8; 8192];
    let mut n = 0;
    while n < buf.len() {
        let k = s.read(&mut buf[n..]).unwrap();
        if k == 0 {
            return String::from_utf8_lossy(&buf[..n]).into_owned();
        }
        n += k;
        let t = String::from_utf8_lossy(&buf[..n]).to_string();
        if let Some(i) = t.find("\r\n\r\n") {
            let len = t.to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.trim().split("\r\n").next().and_then(|x| x.trim().parse::<usize>().ok())).unwrap_or(0);
            if n >= i + 4 + len {
                break;
            }
        }
    }
    ARRIVED_PORTS.lock().unwrap().push(s.local_addr().unwrap().port());
    std::thread::sleep(Duration::from_millis(delay_ms));
    let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    String::from_utf8_lossy(&buf[..n]).into_owned()
}

pub(crate) async fn leave_once_arrived(a: &AuthState, port: u16) {
    let (c, base) = (reqwest::Client::new(), format!("http://127.0.0.1:{port}"));
    until_arrived(port, Duration::from_secs(30), a.access_token(&c, &base, "A")).await;
}

async fn until_arrived<T: std::fmt::Debug>(port: u16, limit: Duration, asking: impl std::future::Future<Output = T>) {
    let before = arrived(port);
    let in_flight = async {
        while arrived(port) == before {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::select! {
        biased;
        _ = in_flight => (),
        r = asking => panic!("登入服務還沒回就有結果：{r:?}"),
        _ = tokio::time::sleep(limit) => panic!("等了 {limit:?}，登入服務還沒收到請求"),
    }
}

#[tokio::test]
#[should_panic(expected = "登入服務還沒收到請求")]
async fn 請求一直沒送出去_等到期限就失敗並說明_不會永遠掛著() {
    until_arrived(0, Duration::from_millis(50), std::future::pending::<()>()).await;
}

#[tokio::test]
async fn 機器忙時請求晚一點才送出_也要等登入服務收到才走掉() {
    let a = signed_in_with("RT");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    let before = arrived(p);
    tokio::spawn(async { std::thread::sleep(Duration::from_millis(120)) });
    leave_once_arrived(&a, p).await;
    assert_eq!(arrived(p), before + 1);
    assert!(h.join().unwrap().contains("\"refresh_token\":\"RT\""));
}
