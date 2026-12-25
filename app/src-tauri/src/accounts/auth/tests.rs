use super::*;
use std::net::TcpStream;
use std::sync::Arc;

// ----- PKCE、state -----
#[test]
fn pkce_挑戰碼符合_rfc7636_範例() {
    // RFC 7636 附錄 B 的範例
    assert_eq!(challenge_of("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
}

#[test]
fn 驗證碼與_state_長度夠且每次不同() {
    let (v1, v2) = (new_verifier(), new_verifier());
    assert!(v1.len() >= 43 && v1.len() <= 128 && v1 != v2);
    assert!(v1.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    let (s1, s2) = (new_state(), new_state());
    assert!(s1.len() >= 22 && s1 != s2);
    assert!(new_device_id().len() >= 16);
}

#[test]
fn 登入網址帶_pkce_參數且回呼網址被編碼() {
    let u = authorize_url("https://x.supabase.co", "google", &redirect_to(49201, "ST"), "CH").unwrap();
    assert!(u.starts_with("https://x.supabase.co/auth/v1/authorize?provider=google&redirect_to="));
    assert!(u.contains("redirect_to=http%3A%2F%2F127.0.0.1%3A49201%2Fcallback%3Fstate%3DST"));
    assert!(u.ends_with("&code_challenge=CH&code_challenge_method=s256"));
    assert!(authorize_url("https://x.supabase.co", "facebook", "r", "c").is_err());
    assert!(authorize_url("https://x.supabase.co", "google&evil=1", "r", "c").is_err());
}

#[test]
fn 加解密失敗的記錄行_動作名加八位十六進位錯誤碼() {
    assert_eq!(dpapi_err_line("加密", 0x5), "Windows 加密失敗 0x00000005");
    assert_eq!(dpapi_err_line("解密", 0x8009000B), "Windows 解密失敗 0x8009000B");
}

#[test]
fn 加解密失敗的記錄_同一組動作與錯誤碼只記一次() {
    let seen = std::sync::Mutex::new(std::collections::HashSet::new());
    assert!(dpapi_first_seen(&seen, "解密", 0x8009000B));
    assert!(!dpapi_first_seen(&seen, "解密", 0x8009000B), "同一組第二次不再記");
    assert!(dpapi_first_seen(&seen, "解密", 0x5), "錯誤碼不同要記");
    assert!(dpapi_first_seen(&seen, "加密", 0x8009000B), "動作不同要記");
}

#[test]
fn 保存失敗給人看的話_不含技術名詞與錯誤碼() {
    for bad in ["DPAPI", "0x", "Crypt", "GetLastError"] {
        assert!(!SAVE_FAIL_TEXT.contains(bad), "畫面文字不能帶 {bad}");
    }
    assert!(SAVE_FAIL_TEXT.contains("請用平常的方式登入 Windows"));
}

#[test]
fn 後台網址換成專案根網址() {
    assert_eq!(auth_base_from("https://abc.supabase.co/functions/v1/relay"), "https://abc.supabase.co");
    assert_eq!(auth_base_from("https://abc.supabase.co/functions/v1/relay/"), "https://abc.supabase.co");
    assert_eq!(auth_base_from("http://127.0.0.1:5555/relay"), "http://127.0.0.1:5555");
}

// ----- 回呼解析 -----
fn req(path: &str, host: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: x\r\n\r\n")
}

#[test]
fn 回呼_state_一致才收授權碼() {
    let ok = classify_request(&req("/callback?state=ST&code=abc%20d", "127.0.0.1:49200"), "ST", 49200);
    assert_eq!(ok, CallbackKind::Code("abc d".into()));
    // state 不符、缺 state、少一個字都不收
    for t in ["/callback?state=XX&code=c", "/callback?code=c", "/callback?state=S&code=c", "/callback?state=&code=c"] {
        assert_eq!(classify_request(&req(t, "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(400), "{t}");
    }
}

#[test]
fn 回呼_路徑方法與主機要對() {
    assert_eq!(classify_request(&req("/favicon.ico", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(404));
    assert_eq!(classify_request(&req("/callback/../x?state=ST&code=c", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(404));
    assert_eq!(classify_request("POST /callback?state=ST&code=c HTTP/1.1\r\nHost: 127.0.0.1:49200\r\n\r\n", "ST", 49200), CallbackKind::Rejected(405));
    assert_eq!(classify_request(&req("/callback?state=ST&code=c", "evil.example:49200"), "ST", 49200), CallbackKind::Rejected(400));
    assert_eq!(classify_request(&req("/callback?state=ST&code=c", "127.0.0.1:1"), "ST", 49200), CallbackKind::Rejected(400));
    assert_eq!(classify_request(&req("/callback?state=ST&code=c", "localhost:49200"), "ST", 49200), CallbackKind::Code("c".into()));
}

#[test]
fn 回呼_登入失敗要先驗_state() {
    let f = classify_request(&req("/callback?state=ST&error=access_denied&error_description=User+denied", "127.0.0.1:49200"), "ST", 49200);
    assert_eq!(f, CallbackKind::Failed("User denied".into()));
    // 別人亂塞的 error（沒有正確 state）不能中斷登入
    assert_eq!(classify_request(&req("/callback?error=x", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(400));
    // 有 state 但什麼都沒有
    assert_eq!(classify_request(&req("/callback?state=ST", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(400));
}

#[test]
fn 百分比解碼() {
    assert_eq!(percent_decode("a%2Fb%3D%E4%B8%AD+x"), "a/b=中 x");
    assert_eq!(percent_decode("%zz%4"), "%zz%4");
}

// ----- 本機伺服器：真的連 127.0.0.1 -----
// 這幾個測試都從 49200 起搶埠；平行跑時，別的測試會在這裡剛放掉的埠上重新監聽（Linux 上立刻就搶得到），
// 害「收完就關閉」的檢查連到別人的伺服器。所以同一時間只讓一個測試占用回送埠。
static LOOPBACK_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn loopback_guard() -> std::sync::MutexGuard<'static, ()> {
    LOOPBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}
fn get(port: u16, path: &str) -> String {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out
}

#[test]
fn 伺服器只收一次有效回呼_雜訊不會中斷_收完就關閉() {
    let _g = loopback_guard();
    let (l, port) = bind_loopback().unwrap();
    assert!((PORT_FIRST..=PORT_LAST).contains(&port));
    let cancel = Arc::new(AtomicBool::new(false));
    let c2 = cancel.clone();
    let h = std::thread::spawn(move || wait_for_code(l, port, "STATE1", Duration::from_secs(10), &c2));
    assert!(get(port, "/favicon.ico").starts_with("HTTP/1.1 404"));
    assert!(get(port, "/callback?state=WRONG&code=evil").starts_with("HTTP/1.1 400"));
    let ok = get(port, "/callback?state=STATE1&code=thecode");
    assert!(ok.starts_with("HTTP/1.1 200") && ok.contains("登入完成") && ok.contains("Content-Security-Policy"));
    assert!(!ok.contains("thecode"), "回應頁不回顯授權碼");
    assert_eq!(h.join().unwrap().unwrap(), "thecode");
    // 已經收完：伺服器關了，不能再連（或連了也沒人收）
    std::thread::sleep(Duration::from_millis(100));
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
}

#[test]
fn 伺服器逾時與取消() {
    let _g = loopback_guard();
    let (l, port) = bind_loopback().unwrap();
    let cancel = AtomicBool::new(false);
    let e = wait_for_code(l, port, "S", Duration::from_millis(200), &cancel).unwrap_err();
    assert!(e.contains("逾時"));
    let (l, port) = bind_loopback().unwrap();
    cancel.store(true, Ordering::Relaxed);
    assert!(wait_for_code(l, port, "S", Duration::from_secs(5), &cancel).unwrap_err().contains("取消"));
}

#[test]
fn 伺服器收到登入失敗回呼就回報原因() {
    let _g = loopback_guard();
    let (l, port) = bind_loopback().unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    let c2 = cancel.clone();
    let h = std::thread::spawn(move || wait_for_code(l, port, "S", Duration::from_secs(10), &c2));
    let page = get(port, "/callback?state=S&error=access_denied&error_description=nope");
    assert!(page.contains("登入沒有完成"));
    assert!(h.join().unwrap().unwrap_err().contains("nope"));
}

// ----- 權杖 JSON -----
#[test]
fn 權杖_json_解析() {
    let s = session_from_json(r#"{"access_token":"A","refresh_token":"R","expires_in":3600,"user":{"id":"u","email":"a@b.c"}}"#, 1000).unwrap();
    assert_eq!((s.access_token.as_str(), s.refresh_token.as_str(), s.expires_at_ms), ("A", "R", 1000 + 3_600_000));
    assert_eq!(s.email.as_deref(), Some("a@b.c"));
    assert!(s.fresh(1000, 60_000) && !s.fresh(1000 + 3_600_000 - 59_000, 60_000));
    assert!(session_from_json(r#"{"access_token":"","refresh_token":"R"}"#, 0).is_err());
    assert!(session_from_json("not json", 0).is_err());
}

// ----- 儲存層（假的記憶體儲存） -----
#[derive(Default)]
struct MemStore(Mutex<Option<StoredLogin>>);
impl TokenStore for MemStore {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, l: &StoredLogin) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(l.clone());
        Ok(())
    }
    fn clear(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

fn sess(rt: &str, exp: u64) -> Session {
    Session { access_token: "AT".into(), refresh_token: rt.into(), expires_at_ms: exp, email: Some("me@x.y".into()), avatar_url: None }
}

#[test]
fn 狀態_登入後有_email_登出清乾淨且只存更新憑證() {
    let a = AuthState::new(Box::new(MemStore::default()));
    assert_eq!(a.status(), AuthStatus { signed_in: false, email: None, login_not_saved: false });
    a.set_session(sess("RT1", now_ms() + 3_600_000)).unwrap();
    assert_eq!(a.status(), AuthStatus { signed_in: true, email: Some("me@x.y".into()), login_not_saved: false });
    let stored = a.store.load().unwrap().unwrap();
    assert_eq!(stored.refresh_token, "RT1");
    a.sign_out().unwrap();
    assert_eq!(a.status(), AuthStatus { signed_in: false, email: None, login_not_saved: false });
    assert!(a.store.load().unwrap().is_none());
}

#[test]
fn 狀態_重開程式後從存檔得知已登入() {
    let store = MemStore::default();
    store.save(&StoredLogin { refresh_token: "RT".into(), email: Some("a@b.c".into()) }).unwrap();
    let a = AuthState::new(Box::new(store));
    assert_eq!(a.status(), AuthStatus { signed_in: true, email: Some("a@b.c".into()), login_not_saved: false });
}

#[tokio::test]
async fn 存取憑證還新就直接用_不連網() {
    let a = AuthState::new(Box::new(MemStore::default()));
    a.set_session(sess("RT", now_ms() + 3_600_000)).unwrap();
    // 位址不通：若真的去換會失敗
    let t = a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "anon").await.unwrap();
    assert_eq!(t, "AT");
}

#[tokio::test]
async fn 沒登入要憑證會失敗() {
    let a = AuthState::new(Box::new(MemStore::default()));
    assert!(a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "anon").await.is_err());
}

/// 假的登入服務：回固定的 HTTP 回應（只連 127.0.0.1），並把請求內容記下來
fn fake_auth_server(status: &str, body: &'static str) -> (u16, std::thread::JoinHandle<String>) {
    fake_auth_server_after(0, status, body)
}

/// 收到請求後等 delay_ms 才回：測呼叫端中途走掉
fn fake_auth_server_after(delay_ms: u64, status: &str, body: &'static str) -> (u16, std::thread::JoinHandle<String>) {
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = l.local_addr().unwrap().port();
    let status = status.to_string();
    let h = std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        let mut buf = vec![0u8; 8192];
        let mut n = 0;
        let mut want = usize::MAX;
        while n < buf.len() {
            let k = s.read(&mut buf[n..]).unwrap();
            if k == 0 {
                break;
            }
            n += k;
            let t = String::from_utf8_lossy(&buf[..n]).to_string();
            if let Some(i) = t.find("\r\n\r\n") {
                if want == usize::MAX {
                    let len = t.to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.trim().split("\r\n").next().and_then(|x| x.trim().parse::<usize>().ok())).unwrap_or(0);
                    want = i + 4 + len;
                }
                if n >= want {
                    break;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(delay_ms));
        write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        String::from_utf8_lossy(&buf[..n]).into_owned()
    });
    (port, h)
}

#[tokio::test]
async fn 換取權杖_送驗證碼與授權碼_成功() {
    let (port, h) = fake_auth_server("200 OK", r#"{"access_token":"NEWAT","refresh_token":"NEWRT","expires_in":3600,"user":{"email":"z@z.z"}}"#);
    let s = exchange_code(&reqwest::Client::new(), &format!("http://127.0.0.1:{port}"), "ANON", "CODE1", "VERIF1").await.unwrap();
    assert_eq!((s.access_token.as_str(), s.refresh_token.as_str()), ("NEWAT", "NEWRT"));
    let seen = h.join().unwrap();
    assert!(seen.starts_with("POST /auth/v1/token?grant_type=pkce"));
    assert!(seen.to_ascii_lowercase().contains("apikey: anon"));
    assert!(seen.contains("\"auth_code\":\"CODE1\"") && seen.contains("\"code_verifier\":\"VERIF1\""));
}

#[tokio::test]
async fn 換取權杖_後台拒絕與暫時錯誤要分開() {
    let (p1, h1) = fake_auth_server("400 Bad Request", r#"{"error_description":"invalid flow state"}"#);
    match exchange_code(&reqwest::Client::new(), &format!("http://127.0.0.1:{p1}"), "A", "c", "v").await {
        Err(AuthFail::Rejected(m, _)) => assert!(m.contains("invalid flow state")),
        _ => panic!("應該是被拒絕"),
    }
    let _ = h1.join();
    let (p2, h2) = fake_auth_server("503 Service Unavailable", "{}");
    assert!(matches!(exchange_code(&reqwest::Client::new(), &format!("http://127.0.0.1:{p2}"), "A", "c", "v").await, Err(AuthFail::Transient(_))));
    let _ = h2.join();
}

#[tokio::test]
async fn 存取憑證過期就用更新憑證換_換到的新更新憑證存回去() {
    let store = MemStore::default();
    store.save(&StoredLogin { refresh_token: "OLDRT".into(), email: Some("keep@x.y".into()) }).unwrap();
    let a = AuthState::new(Box::new(store));
    let (port, h) = fake_auth_server("200 OK", r#"{"access_token":"AT2","refresh_token":"RT2","expires_in":3600}"#);
    let t = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{port}"), "ANON").await.unwrap();
    assert_eq!(t, "AT2");
    assert!(h.join().unwrap().contains("\"refresh_token\":\"OLDRT\""));
    let s = a.store.load().unwrap().unwrap();
    assert_eq!((s.refresh_token.as_str(), s.email.as_deref()), ("RT2", Some("keep@x.y")), "輪替後的更新憑證存回去、email 保留");
}

#[tokio::test]
async fn 更新憑證被拒絕就登出_暫時錯誤則保留() {
    let store = MemStore::default();
    store.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
    let a = AuthState::new(Box::new(store));
    let (p, h) = fake_auth_server("503 Service Unavailable", "{}");
    assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
    let _ = h.join();
    assert!(a.status().signed_in, "暫時錯誤不登出");
    let (p, h) = fake_auth_server("400 Bad Request", r#"{"error_code":"refresh_token_not_found","error_description":"Invalid Refresh Token"}"#);
    let e = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap_err();
    let _ = h.join();
    assert!(e.contains("重新登入"));
    assert!(!a.status().signed_in, "被拒絕就清掉");
}

const RENEWED: &str = r#"{"access_token":"AT2","refresh_token":"RT2","expires_in":3600}"#;

fn signed_in_with(rt: &str) -> AuthState {
    let store = MemStore::default();
    store.save(&StoredLogin { refresh_token: rt.into(), email: None }).unwrap();
    AuthState::new(Box::new(store))
}

/// 呼叫一次、50 毫秒就放棄（像 signing_token 的逾時）
async fn give_up_early(a: &AuthState, port: u16) {
    let c = reqwest::Client::new();
    let base = format!("http://127.0.0.1:{port}");
    assert!(tokio::time::timeout(Duration::from_millis(50), a.access_token(&c, &base, "A")).await.is_err());
}

#[tokio::test]
async fn 同時要憑證_只換一次() {
    let a = signed_in_with("RT");
    let (p, h) = fake_auth_server_after(100, "200 OK", RENEWED); // 只收一個請求：第二個會等到逾時而失敗
    let (c, base) = (reqwest::Client::new(), format!("http://127.0.0.1:{p}"));
    let got = tokio::join!(a.access_token(&c, &base, "A"), a.access_token(&c, &base, "A"), a.access_token(&c, &base, "A"));
    assert_eq!((got.0.unwrap(), got.1.unwrap(), got.2.unwrap()), ("AT2".to_string(), "AT2".to_string(), "AT2".to_string()));
    assert!(h.join().unwrap().contains("\"refresh_token\":\"RT\""));
}

#[tokio::test]
async fn 呼叫端逾時走掉_新憑證不會弄丟() {
    let a = signed_in_with("RT");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    give_up_early(&a, p).await;
    h.join().unwrap();
    for _ in 0..100 {
        if a.store.load().unwrap().unwrap().refresh_token == "RT2" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2", "沒有人再呼叫也已存檔");
    // 伺服器只收一個請求：下一次呼叫接手結果，不再送
    let t = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap();
    assert_eq!(t, "AT2");
}

#[tokio::test]
async fn 換到一半登出_不會復活() {
    let a = signed_in_with("RT");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    give_up_early(&a, p).await;
    a.sign_out().unwrap();
    h.join().unwrap();
    let e = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap_err();
    assert_eq!(e, "還沒有登入");
    assert!(a.store.load().unwrap().is_none());
    assert!(!a.status().signed_in);
}

#[tokio::test]
async fn 換到一半重新登入_舊憑證被拒不登出() {
    let a = signed_in_with("OLD");
    let (p, h) = fake_auth_server_after(200, "400 Bad Request", r#"{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#);
    give_up_early(&a, p).await;
    a.store.save(&StoredLogin { refresh_token: "NEW".into(), email: None }).unwrap();
    h.join().unwrap();
    let (p2, h2) = fake_auth_server("200 OK", RENEWED);
    let t = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p2}"), "A").await.unwrap();
    assert_eq!(t, "AT2");
    assert!(h2.join().unwrap().contains("\"refresh_token\":\"NEW\""));
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2");
}

#[tokio::test]
async fn 暫時失敗後_等待期間不打登入服務_過了才再試() {
    let mut a = signed_in_with("RT");
    a.retry_wait_ms = 60_000;
    let (p, h) = fake_auth_server("503 Service Unavailable", "{}"); // 只收一個請求：再打就會等到逾時
    let (c, base) = (reqwest::Client::new(), format!("http://127.0.0.1:{p}"));
    assert!(a.access_token(&c, &base, "A").await.is_err());
    h.join().unwrap();
    let t0 = std::time::Instant::now();
    let e = a.access_token(&c, &base, "A").await.unwrap_err();
    assert!(e.contains("稍後會自動再試"), "{e}");
    assert!(t0.elapsed() < Duration::from_secs(1), "等待期間不連線");
    assert!(a.status().signed_in, "等待期間不登出");
    a.retry_after_ms.store(1, Ordering::SeqCst); // 等待時間到
    let (p2, h2) = fake_auth_server("200 OK", RENEWED);
    assert_eq!(a.access_token(&c, &format!("http://127.0.0.1:{p2}"), "A").await.unwrap(), "AT2");
    h2.join().unwrap();
    assert_eq!(a.retry_after_ms.load(Ordering::SeqCst), 0, "成功後清掉");
}

#[test]
fn 正式版的等待時間大於畫面查詢間隔() {
    assert!(RETRY_WAIT_MS > 15_000);
}

#[tokio::test]
async fn 逾時衝突太頻繁不登出_下次重試成功() {
    let store = MemStore::default();
    store.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
    let a = AuthState::new(Box::new(store));
    for status in ["408 Request Timeout", "409 Conflict", "425 Too Early", "429 Too Many Requests"] {
        let (p, h) = fake_auth_server(status, r#"{"error_code":"conflict","msg":"Too many concurrent token refresh requests"}"#);
        let e = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap_err();
        let _ = h.join();
        assert!(!e.contains("重新登入"), "{status}: {e}");
        assert!(a.status().signed_in, "{status} 不登出");
    }
    let (p, h) = fake_auth_server("200 OK", r#"{"access_token":"AT2","refresh_token":"RT2","expires_in":3600}"#);
    assert_eq!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap(), "AT2", "下次呼叫會重試");
    assert!(h.join().unwrap().contains("\"refresh_token\":\"RT\""), "重試用的是原本的更新憑證");
}

#[tokio::test]
async fn 檔案儲存_409_不刪登入檔_400_才刪() {
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("login.bin");
    #[cfg(windows)]
    let st = FileStore { path: path.clone(), prot: Dpapi };
    #[cfg(not(windows))]
    let st = FileStore { path: path.clone(), prot: PlainFile };
    st.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
    let a = AuthState::new(Box::new(st));
    let (p, h) = fake_auth_server("409 Conflict", "{}");
    assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
    let _ = h.join();
    assert!(path.exists(), "暫時錯誤要留著登入檔");
    let (p, h) = fake_auth_server("400 Bad Request", r#"{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#);
    assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
    let _ = h.join();
    assert!(!path.exists(), "憑證無效才刪");
}

#[cfg(all(feature = "gui", desktop))]
#[tokio::test]
async fn 清掉登入時_狀態碼寫進_ui_log_暫時錯誤不寫_不含憑證與_email() {
    let d = tempfile::tempdir().unwrap();
    let store = MemStore::default();
    store.save(&StoredLogin { refresh_token: "RT-SECRET".into(), email: Some("a@b.c".into()) }).unwrap();
    let mut a = AuthState::new(Box::new(store));
    a.on_signout = Some(crate::ui_log::signout_logger(d.path().to_path_buf()));
    let log = crate::ui_log::path(d.path());
    let (p, h) = fake_auth_server("409 Conflict", r#"{"error_code":"conflict"}"#);
    assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
    let _ = h.join();
    assert!(!log.exists(), "暫時錯誤沒有清登入，不寫");
    let (p, h) = fake_auth_server("400 Bad Request", r#"{"error_code":"refresh_token_not_found","msg":"secret-message"}"#);
    assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
    let _ = h.join();
    let t = std::fs::read_to_string(&log).unwrap();
    assert!(t.contains("status=400") && t.contains("error_code=refresh_token_not_found"), "{t}");
    for leak in ["RT-SECRET", "a@b.c", "secret-message"] {
        assert!(!t.contains(leak), "{t}");
    }
}

#[test]
fn 暫時錯誤的狀態碼與錯誤代碼過濾() {
    for c in [408, 409, 425, 429] {
        assert!(temporary_client_error(c), "{c}");
    }
    for c in [400, 401, 403, 404, 422, 500] {
        assert!(!temporary_client_error(c), "{c}");
    }
    assert_eq!(token_error_code(r#"{"error_code":"refresh_token_not_found"}"#), "refresh_token_not_found");
    assert_eq!(token_error_code(r#"{"error":"invalid_grant"}"#), "invalid_grant");
    assert_eq!(token_error_code(r#"{"error_code":"a b@c.d"}"#), "abcd", "只留英數與底線");
    assert_eq!(token_error_code("不是 JSON"), "");
}

// ----- 檔案儲存 -----
#[test]
fn 檔案儲存_存讀清_檔案裡看不到明文() {
    let d = tempfile::tempdir().unwrap();
    #[cfg(windows)]
    let st = FileStore { path: d.path().join("login.bin"), prot: Dpapi };
    #[cfg(not(windows))]
    let st = FileStore { path: d.path().join("login.bin"), prot: PlainFile };
    assert!(st.load().unwrap().is_none());
    let l = StoredLogin { refresh_token: "SECRET-REFRESH-TOKEN-123".into(), email: Some("a@b.c".into()) };
    st.save(&l).unwrap();
    assert!(st.load().unwrap().unwrap() == l);
    #[cfg(windows)]
    {
        let raw = std::fs::read(d.path().join("login.bin")).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("SECRET-REFRESH-TOKEN-123"), "Windows 上存檔是 DPAPI 加密的");
    }
    st.clear().unwrap();
    st.clear().unwrap();
    assert!(st.load().unwrap().is_none());
}

#[test]
fn 檔案儲存_壞檔當作沒登入() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("login.bin"), b"garbage").unwrap();
    #[cfg(windows)]
    let st = FileStore { path: d.path().join("login.bin"), prot: Dpapi };
    #[cfg(not(windows))]
    let st = FileStore { path: d.path().join("login.bin"), prot: PlainFile };
    assert!(st.load().unwrap().is_none());
}

#[test]
fn 後台回應帶帳號頭像網址_avatar_url_優先_沒有就用_picture() {
    let a = session_from_json(r#"{"access_token":"A","refresh_token":"R","user":{"email":"a@b.c","user_metadata":{"avatar_url":"https://x/a.png","picture":"https://x/p.png"}}}"#, 1).unwrap();
    assert_eq!(a.avatar_url.as_deref(), Some("https://x/a.png"));
    let b = session_from_json(r#"{"access_token":"A","refresh_token":"R","user":{"user_metadata":{"picture":"https://x/p.png"}}}"#, 1).unwrap();
    assert_eq!(b.avatar_url.as_deref(), Some("https://x/p.png"));
    let c = session_from_json(r#"{"access_token":"A","refresh_token":"R","user":{"email":"a@b.c"}}"#, 1).unwrap();
    assert_eq!(c.avatar_url, None);
}

#[test]
fn 權杖類型不能被印出或序列化() {
    // 守門：Session、StoredLogin 不准 derive Debug／Serialize（會讓權杖不小心進 log 或傳給前端）
    let src = crate::settings::src_scan::module_source("accounts/auth.rs");
    for name in ["pub struct Session", "pub struct StoredLogin"] {
        let at = src.find(name).unwrap();
        // 往前看緊貼著的幾行（不用「往前 300 位元組」：切在中文字中間會 panic，檔案切開後位移變了就踩到）
        let derive = src[..at].lines().rev().take(8).find(|l| l.trim_start().starts_with("#[derive")).unwrap_or("");
        assert!(!derive.contains("Debug") && !derive.contains("Serialize"), "{name} 不能 derive Debug／Serialize：{derive}");
    }
}

// ===== #1764 B：降低誤清登入 =====

/// 依序回應的假登入服務：每一筆＝（回應前先等幾毫秒、狀態、內容）；回每個請求的原文
fn fake_seq(resp: Vec<(u64, &'static str, &'static str)>) -> (u16, std::thread::JoinHandle<Vec<String>>) {
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = l.local_addr().unwrap().port();
    let h = std::thread::spawn(move || {
        let mut seen = vec![];
        for (delay, status, body) in resp {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = vec![0u8; 8192];
            let mut n = 0;
            while n < buf.len() {
                let k = s.read(&mut buf[n..]).unwrap();
                if k == 0 {
                    break;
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
            std::thread::sleep(Duration::from_millis(delay));
            let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            seen.push(String::from_utf8_lossy(&buf[..n]).into_owned());
        }
        seen
    });
    (port, h)
}

const RENEWED3: &str = r#"{"access_token":"AT3","refresh_token":"RT3","expires_in":3600}"#;

/// 存檔會失敗的儲存層：fail 大於 0＝再失敗這麼多次；-1＝一直失敗；0＝正常
struct FlakyInner {
    cur: Mutex<Option<StoredLogin>>,
    fail: std::sync::atomic::AtomicI32,
}
struct Flaky(Arc<FlakyInner>);
impl TokenStore for Flaky {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        Ok(self.0.cur.lock().unwrap().clone())
    }
    fn save(&self, l: &StoredLogin) -> Result<(), String> {
        let n = self.0.fail.load(Ordering::SeqCst);
        if n != 0 {
            if n > 0 {
                self.0.fail.fetch_sub(1, Ordering::SeqCst);
            }
            return Err("磁碟寫不進去".into());
        }
        *self.0.cur.lock().unwrap() = Some(l.clone());
        Ok(())
    }
    fn clear(&self) -> Result<(), String> {
        *self.0.cur.lock().unwrap() = None;
        Ok(())
    }
}
fn flaky_with(rt: &str, fail: i32) -> (AuthState, Arc<FlakyInner>) {
    let inner = Arc::new(FlakyInner { cur: Mutex::new(Some(StoredLogin { refresh_token: rt.into(), email: None })), fail: std::sync::atomic::AtomicI32::new(fail) });
    (AuthState::new(Box::new(Flaky(inner.clone()))), inner)
}
fn rt_in(inner: &FlakyInner) -> String {
    inner.cur.lock().unwrap().as_ref().map(|l| l.refresh_token.clone()).unwrap_or_default()
}
fn noted(a: &mut AuthState) -> Arc<Mutex<Vec<String>>> {
    let v = Arc::new(Mutex::new(Vec::<String>::new()));
    let v2 = v.clone();
    a.on_note = Some(Arc::new(move |m| v2.lock().unwrap().push(m.to_string())));
    v
}
fn base(p: u16) -> String {
    format!("http://127.0.0.1:{p}")
}

#[test]
fn 錯誤代碼對照_只有明確的才算失效() {
    for c in ["refresh_token_not_found", "session_not_found", "session_expired", "invalid_grant", "user_banned", "user_not_found"] {
        assert_eq!(refresh_verdict(c, ""), RefreshVerdict::Definitive, "{c}");
    }
    assert_eq!(refresh_verdict("refresh_token_already_used", ""), RefreshVerdict::Reused);
    assert_eq!(refresh_verdict("invalid_grant", "Invalid Refresh Token: Already Used"), RefreshVerdict::Reused, "舊版後台的寫法");
    for c in ["", "bad_jwt", "validation_failed", "no_authorization", "something_new"] {
        assert_eq!(refresh_verdict(c, "Invalid Refresh Token"), RefreshVerdict::Doubtful, "{c}");
    }
}

#[tokio::test]
async fn 明確的錯誤代碼才清掉登入() {
    for body in [
        r#"{"error_code":"refresh_token_not_found"}"#,
        r#"{"error_code":"session_not_found"}"#,
        r#"{"error_code":"session_expired"}"#,
        r#"{"error_code":"user_banned"}"#,
        r#"{"error_code":"user_not_found"}"#,
        r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token: Refresh Token Not Found"}"#,
    ] {
        let a = signed_in_with("RT");
        let (p, h) = fake_seq(vec![(0, "400 Bad Request", body)]);
        let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
        let _ = h.join();
        assert_eq!(e, ERR_LOGIN_EXPIRED, "{body}");
        assert!(!a.status().signed_in, "{body} 要清掉登入");
    }
}

#[tokio::test]
async fn 四零一_四零三_四零四與不認得的四開頭_保留登入並記錄() {
    for (status, body) in [
        ("401 Unauthorized", r#"{"msg":"gateway"}"#),
        ("403 Forbidden", r#"{"error_code":"bad_jwt"}"#),
        ("404 Not Found", "{}"),
        ("418 Teapot", r#"{"error_code":"something_new"}"#),
        ("400 Bad Request", r#"{"error_description":"Invalid Refresh Token"}"#),
    ] {
        let mut a = signed_in_with("RT");
        let log = noted(&mut a);
        let (p, h) = fake_seq(vec![(0, status, body)]);
        let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
        let _ = h.join();
        assert!(!e.contains("重新登入"), "{status}：{e}");
        assert!(a.status().signed_in, "{status} 不能清掉登入");
        assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT", "{status} 登入檔原封不動");
        let l = log.lock().unwrap().join("|");
        assert!(l.contains("保留登入") && l.contains(&format!("status={}", &status[..3])), "{status}：{l}");
    }
}

#[tokio::test]
async fn 五開頭與網路錯誤也保留登入() {
    let a = signed_in_with("RT");
    let (p, h) = fake_seq(vec![(0, "500 Internal Server Error", "{}")]);
    assert!(a.access_token(&reqwest::Client::new(), &base(p), "A").await.is_err());
    let _ = h.join();
    assert!(a.status().signed_in);
    // 連不上（沒人在聽的埠）
    let a = signed_in_with("RT");
    let e = a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "A").await.unwrap_err();
    assert!(!e.contains("重新登入"), "{e}");
    assert!(a.status().signed_in);
}

#[tokio::test]
async fn 連續不確定的錯誤_第五次通知畫面_仍不清登入檔() {
    let mut a = signed_in_with("RT");
    let hits = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let h2 = hits.clone();
    a.on_trouble = Some(Box::new(move || {
        h2.fetch_add(1, Ordering::SeqCst);
    }));
    let (p, h) = fake_seq(vec![(0, "403 Forbidden", "{}"); 5]);
    let c = reqwest::Client::new();
    let mut last = String::new();
    for i in 0..5 {
        last = a.access_token(&c, &base(p), "A").await.unwrap_err();
        if i < 4 {
            assert!(!last.contains("重新登入"), "第 {} 次還只是暫時錯誤：{last}", i + 1);
            assert_eq!(hits.load(Ordering::SeqCst), 0);
        }
    }
    let _ = h.join();
    assert_eq!(last, ERR_LOGIN_EXPIRED, "第五次起交給畫面提示重新登入");
    assert_eq!(hits.load(Ordering::SeqCst), 1, "只通知一次");
    assert!(a.status().signed_in && a.store.load().unwrap().is_some(), "登入檔留著");
    assert_eq!(crate::auth_notice::classify(&last, true), crate::auth_notice::SigningFail::LoginExpired);
}

#[tokio::test]
async fn 中間成功一次_不確定錯誤的連續次數歸零() {
    let a = signed_in_with("RT");
    let (p, h) = fake_seq(vec![(0, "403 Forbidden", "{}"), (0, "403 Forbidden", "{}"), (0, "200 OK", RENEWED)]);
    let c = reqwest::Client::new();
    assert!(a.access_token(&c, &base(p), "A").await.is_err());
    assert!(a.access_token(&c, &base(p), "A").await.is_err());
    assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
    let _ = h.join();
    assert_eq!(a.doubtful_streak.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn 換登入碼被拒照舊算被拒絕_不受更新憑證的新規則影響() {
    let (p, h) = fake_seq(vec![(0, "403 Forbidden", r#"{"error_description":"nope"}"#)]);
    let r = exchange_code(&reqwest::Client::new(), &base(p), "A", "c", "v").await;
    let _ = h.join();
    assert!(matches!(r, Err(AuthFail::Rejected(_, _))));
}

#[tokio::test]
async fn 已經用過_重讀存檔有新憑證就改用新的_不登出() {
    let a = signed_in_with("OLD");
    // 第一個請求慢慢回「已用過」；等它的時候，別條路已經把新憑證存進檔案
    let (p, h) = fake_seq(vec![(200, "400 Bad Request", r#"{"error_code":"refresh_token_already_used"}"#), (0, "200 OK", RENEWED)]);
    give_up_early(&a, p).await;
    a.store.save(&StoredLogin { refresh_token: "NEW".into(), email: None }).unwrap();
    let t = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap();
    let seen = h.join().unwrap();
    assert_eq!(t, "AT2");
    assert!(seen[1].contains("\"refresh_token\":\"NEW\""), "第二次用新的那把換：{}", seen[1]);
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2");
    assert!(a.status().signed_in);
}

#[tokio::test]
async fn 已經用過_重讀後還是同一把_才當登入失效() {
    let mut a = signed_in_with("RT");
    let gone = Arc::new(Mutex::new(Vec::<String>::new()));
    let g2 = gone.clone();
    a.on_signout = Some(Box::new(move |d| g2.lock().unwrap().push(d.to_string())));
    let (p, h) = fake_seq(vec![(0, "400 Bad Request", r#"{"error_code":"refresh_token_already_used"}"#)]);
    let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
    let _ = h.join();
    assert_eq!(e, ERR_LOGIN_EXPIRED);
    assert!(!a.status().signed_in);
    assert_eq!(gone.lock().unwrap().as_slice(), ["status=400 error_code=refresh_token_already_used"]);
}

#[tokio::test]
async fn 存檔失敗_新憑證留在記憶體_不再用舊憑證重換() {
    let (mut a, inner) = flaky_with("RT1", -1);
    let log = noted(&mut a);
    // 第二個回應若被用到（舊程式會再換一次）就是「已經用過」
    let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED), (0, "400 Bad Request", r#"{"error_code":"refresh_token_already_used"}"#)]);
    let c = reqwest::Client::new();
    let t = a.access_token(&c, &base(p), "A").await.expect("存檔失敗也要拿到新憑證");
    assert_eq!(t, "AT2");
    assert!(a.status().signed_in, "不能因為存檔失敗就登出");
    assert_eq!(rt_in(&inner), "RT1", "存檔沒成功：檔案裡還是舊的");
    assert_eq!(a.pending().unwrap().refresh_token, "RT2", "新的留在記憶體等著再存");
    let l = log.lock().unwrap().join("|");
    assert!(l.contains("存檔失敗") && !l.contains("RT2"), "{l}");
    // 記憶體裡的憑證還新：不連網
    assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT2");
    drop(h); // 第二個請求沒有人送，伺服器執行緒留著無妨
}

#[tokio::test]
async fn 存檔失敗後下次換憑證用記憶體裡的新那把_檔案恢復後補存() {
    let (a, inner) = flaky_with("RT1", -1);
    let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED), (0, "200 OK", RENEWED3)]);
    let c = reqwest::Client::new();
    assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
    // 存取憑證過期了
    if let Ok(mut g) = a.mem.lock() {
        if let Some(s) = g.as_mut() {
            s.expires_at_ms = 0;
        }
    }
    assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT3");
    let seen = h.join().unwrap();
    assert!(seen[1].contains("\"refresh_token\":\"RT2\"") && !seen[1].contains("RT1"), "要用新的 RT2，不是存檔裡作廢的 RT1：{}", seen[1]);
    assert_eq!(a.pending().unwrap().refresh_token, "RT3");
    // 磁碟恢復：下次取憑證時補存
    inner.fail.store(0, Ordering::SeqCst);
    assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT3");
    assert_eq!(rt_in(&inner), "RT3");
    assert!(a.pending().is_none());
}

#[tokio::test]
async fn 存檔失敗後重試成功_登入檔是新的_有記錄() {
    let (mut a, inner) = flaky_with("RT1", 2); // 前兩次存檔失敗，第三次成功
    let log = noted(&mut a);
    let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED)]);
    assert_eq!(a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap(), "AT2");
    let _ = h.join();
    assert_eq!(rt_in(&inner), "RT2", "重試後存好了");
    assert!(a.pending().is_none());
    assert!(log.lock().unwrap().join("|").contains("重試後成功"));
}

#[tokio::test]
async fn 換憑證存檔失敗_狀態帶旗標_存好或登出就清掉() {
    let (a, inner) = flaky_with("RT1", -1);
    assert!(!a.status().login_not_saved, "還沒換憑證：沒有旗標");
    let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED)]);
    let c = reqwest::Client::new();
    assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
    let _ = h.join();
    let s = a.status();
    assert!(s.signed_in && s.login_not_saved, "存檔失敗：還是登入中，但要提示這次沒存下來");
    // 磁碟恢復：下次取憑證時補存，旗標清掉
    inner.fail.store(0, Ordering::SeqCst);
    assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT2");
    assert!(!a.status().login_not_saved, "存好了：旗標清掉");
    // 登出也清掉
    a.set_pending(Some(StoredLogin { refresh_token: "RT9".into(), email: None }));
    assert!(a.status().login_not_saved);
    a.sign_out().unwrap();
    assert!(!a.status().login_not_saved, "登出後沒有東西要提示");
}

/// 手機的登入存檔（加密壞掉時）：和電腦版一樣，新憑證留在記憶體（pending）、資料夾裡不多出任何檔
#[tokio::test]
async fn 手機登入存檔_加密失敗_新憑證留在記憶體_不寫檔() {
    use crate::android_keywrap::Aead;
    struct Xor(Arc<AtomicBool>);
    impl Aead for Xor {
        fn seal(&self, _aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
            if self.0.load(Ordering::SeqCst) {
                return Err("加密".into());
            }
            Ok(plain.iter().map(|b| b ^ 0x5a).collect())
        }
        fn open(&self, _aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
            Ok(sealed.iter().map(|b| b ^ 0x5a).collect())
        }
    }
    let d = tempfile::tempdir().unwrap();
    let broken = Arc::new(AtomicBool::new(false));
    let store = crate::secret_file::SealedLoginStore { path: d.path().join("login.bin"), aead: Box::new(Xor(broken.clone())) };
    store.save(&StoredLogin { refresh_token: "RT1".into(), email: None }).unwrap();
    let before = std::fs::read(d.path().join("login.bin")).unwrap();
    broken.store(true, Ordering::SeqCst);
    let a = AuthState::new(Box::new(store));
    let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED)]);
    assert_eq!(a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap(), "AT2", "存檔失敗也要拿到新憑證");
    let _ = h.join();
    assert_eq!(a.pending().unwrap().refresh_token, "RT2", "新的留在記憶體，和電腦版一樣");
    assert!(a.status().login_not_saved, "畫面要提示這次沒存下來");
    assert_eq!(std::fs::read(d.path().join("login.bin")).unwrap(), before, "沒有寫檔：原本的檔原封不動");
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "資料夾裡沒有多出任何檔案");
}

#[test]
fn 新規則的記錄不含憑證() {
    let src = crate::settings::src_scan::module_source("accounts/auth.rs");
    let at = src.find("Err(AuthFail::Doubtful(m, detail)) =>").unwrap();
    let end = src[at..].find("Err(AuthFail::Transient").unwrap();
    let body = &src[at..at + end];
    assert!(!body.contains("refresh_token") && !body.contains("access_token"), "不確定錯誤的記錄只能有狀態碼與錯誤代碼");
}

#[tokio::test]
async fn 帳號停用或刪除的四開頭_即使是四零三與四零四也清掉登入() {
    for (status, body) in [("403 Forbidden", r#"{"error_code":"user_banned","msg":"User is banned"}"#), ("404 Not Found", r#"{"error_code":"user_not_found"}"#)] {
        let a = signed_in_with("RT");
        let (p, h) = fake_seq(vec![(0, status, body)]);
        let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
        let _ = h.join();
        assert_eq!(e, ERR_LOGIN_EXPIRED, "{status}");
        assert!(!a.status().signed_in, "{status}：帳號已停用或刪除，登入不可能恢復");
    }
}

#[tokio::test]
async fn 存檔曾失敗_換憑證進行中重新登入_舊的換完不能蓋掉新登入() {
    let (a, inner) = flaky_with("RT1", -1);
    // 第一次換成功但存檔失敗：RT2 留在記憶體；第二次（慢慢回）是用 RT2 換 RT3
    let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED), (250, "200 OK", RENEWED3)]);
    let c = reqwest::Client::new();
    assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
    assert_eq!(a.pending().unwrap().refresh_token, "RT2");
    if let Ok(mut g) = a.mem.lock() {
        if let Some(s) = g.as_mut() {
            s.expires_at_ms = 0;
        }
    }
    inner.fail.store(0, Ordering::SeqCst); // 磁碟恢復
    give_up_early(&a, p).await; // 換憑證開始（用的是 pending 的 RT2），伺服器還沒回
    a.set_session(sess("NEWLOGIN", now_ms() + 3_600_000)).unwrap(); // 這時使用者重新登入
    h.join().unwrap();
    // 背景工作換完、準備寫檔
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(rt_in(&inner), "NEWLOGIN", "舊登入換出來的 RT3 不能蓋掉剛登入的");
    assert!(a.pending().is_none(), "舊的 pending 也要作廢");
    assert!(a.status().signed_in);
}

struct Lockable(Arc<AtomicBool>);
impl Protector for Lockable {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        self.unprotect(plain)
    }
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        if self.locked() { Err(crate::keystore::LOCKED.into()) } else { Ok(sealed.to_vec()) }
    }
    fn try_later(&self, err: &str) -> bool {
        err == crate::keystore::LOCKED
    }
    fn locked(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
    fn unlock(&self) -> Result<(), String> {
        self.0.store(false, Ordering::SeqCst);
        Ok(())
    }
}

fn lockable_with(dir: &Path, rt: &str) -> (AuthState, Arc<AtomicBool>) {
    let locked = Arc::new(AtomicBool::new(false));
    let a = AuthState::new(Box::new(FileStore { path: dir.join("login.bin"), prot: Lockable(locked.clone()) }));
    a.store.save(&StoredLogin { refresh_token: rt.into(), email: Some("a@b.c".into()) }).unwrap();
    (a, locked)
}

#[tokio::test]
async fn 金鑰庫鎖著時讀登入回錯_解鎖後登入還在() {
    let d = tempfile::tempdir().unwrap();
    let (a, locked) = lockable_with(d.path(), "RT1");
    assert!(!a.store.locked());
    locked.store(true, Ordering::SeqCst);
    assert!(a.store.locked());
    assert_eq!(a.store.load().err().as_deref(), Some(crate::keystore::LOCKED));
    let e = a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "A").await.unwrap_err();
    assert_eq!(e, crate::keystore::LOCKED);
    a.store.unlock().unwrap();
    assert!(a.status().signed_in);
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT1");
}

#[tokio::test]
async fn 換憑證途中金鑰庫鎖上_新憑證留著_解鎖後補存() {
    let d = tempfile::tempdir().unwrap();
    let (a, locked) = lockable_with(d.path(), "RT1");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    give_up_early(&a, p).await;
    locked.store(true, Ordering::SeqCst);
    h.join().unwrap();
    let c = reqwest::Client::new();
    assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT2");
    assert_eq!(a.pending().unwrap().refresh_token, "RT2");
    locked.store(false, Ordering::SeqCst);
    assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT2");
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2");
    assert!(a.pending().is_none());
}

#[tokio::test]
async fn 換憑證途中鎖上又登出_不會復活() {
    let d = tempfile::tempdir().unwrap();
    let (a, locked) = lockable_with(d.path(), "RT1");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    give_up_early(&a, p).await;
    locked.store(true, Ordering::SeqCst);
    a.sign_out().unwrap();
    h.join().unwrap();
    assert!(a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "A").await.is_err());
    assert!(!a.status().signed_in && a.pending().is_none());
}
