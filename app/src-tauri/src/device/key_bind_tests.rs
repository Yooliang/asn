use super::*;
use crate::auth::PlainFile;
use crate::device_id;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub(crate) struct Seen {
    pub action: String,
    pub body: Value,
    pub head: String,
}

#[derive(Clone)]
pub(crate) struct FakeApi {
    pub url: String,
    script: Arc<Mutex<HashMap<String, VecDeque<(u16, String)>>>>,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl FakeApi {
    pub fn start() -> FakeApi {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
        let script: Arc<Mutex<HashMap<String, VecDeque<(u16, String)>>>> = Arc::default();
        let seen: Arc<Mutex<Vec<Seen>>> = Arc::default();
        let (sc, se) = (script.clone(), seen.clone());
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let mut buf = Vec::new();
                let mut chunk = [0u8; 8192];
                loop {
                    let n = c.read(&mut chunk).unwrap_or(0);
                    buf.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    let Some(h) = text.find("\r\n\r\n") else {
                        if n == 0 {
                            break;
                        }
                        continue;
                    };
                    let want = text[..h].to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.split_whitespace().next().and_then(|x| x.parse::<usize>().ok())).unwrap_or(0);
                    if buf.len() >= h + 4 + want || n == 0 {
                        break;
                    }
                }
                let text = String::from_utf8_lossy(&buf).to_string();
                let action = text.split("action=").nth(1).and_then(|r| r.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).next()).unwrap_or("").to_string();
                let body = serde_json::from_str(text.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap_or(Value::Null);
                let head = text.split("\r\n\r\n").next().unwrap_or("").to_ascii_lowercase();
                se.lock().unwrap().push(Seen { action: action.clone(), body, head });
                let (status, reply) = {
                    let mut m = sc.lock().unwrap();
                    match m.get_mut(&action) {
                        Some(q) if q.len() > 1 => q.pop_front().unwrap(),
                        Some(q) if q.len() == 1 => q[0].clone(),
                        _ => (404, r#"{"error":"not_found"}"#.to_string()),
                    }
                };
                let _ = write!(c, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}", reply.len());
            }
        });
        FakeApi { url, script, seen }
    }

    pub fn on(&self, action: &str, status: u16, body: &str) -> &FakeApi {
        self.script.lock().unwrap().entry(action.to_string()).or_default().push_back((status, body.to_string()));
        self
    }

    pub fn set(&self, action: &str, status: u16, body: &str) {
        self.script.lock().unwrap().insert(action.to_string(), VecDeque::from([(status, body.to_string())]));
    }

    pub fn count(&self, action: &str) -> usize {
        self.seen.lock().unwrap().iter().filter(|s| s.action == action).count()
    }

    pub fn bodies(&self, action: &str) -> Vec<Value> {
        self.seen.lock().unwrap().iter().filter(|s| s.action == action).map(|s| s.body.clone()).collect()
    }

    pub fn heads(&self, action: &str) -> Vec<String> {
        self.seen.lock().unwrap().iter().filter(|s| s.action == action).map(|s| s.head.clone()).collect()
    }
}

pub(crate) fn plain_loader() -> device_id::live::KeyLoader {
    Arc::new(|d: &Path| device_id::load_or_create(d, &PlainFile))
}

pub(crate) fn plain_keys() -> crate::device_login::Keys {
    crate::device_login::Keys { load: plain_loader(), protect: |_| Box::new(PlainFile) }
}

pub(crate) fn relay_of(api: &FakeApi) -> Relay {
    Relay::new(api.url.clone(), "node-key-secret".into(), "t1-box".into(), "w".into())
}

pub(crate) fn lines() -> (Arc<Mutex<Vec<String>>>, impl Fn(&str) + Clone) {
    let v: Arc<Mutex<Vec<String>>> = Arc::default();
    let v2 = v.clone();
    (v, move |l: &str| v2.lock().unwrap().push(l.to_string()))
}

const SIGNED: &str = r#"{"ok":true,"signed":true}"#;
const UNSIGNED: &str = r#"{"ok":true,"signed":false}"#;
const SIGN_REQUIRED: &str = r#"{"error":"sign_required"}"#;
const BIND_OK: &str = r#"{"user_code":"ABCD-2345","expires_in":600,"verify_url":"https://asnmessenger.web.app/link/"}"#;
const FAST: Retry = Retry { base: Duration::from_millis(30), cap: Duration::from_millis(120) };
const POLL: Duration = Duration::from_millis(20);

fn key_bytes(dir: &Path) -> (Vec<u8>, std::time::SystemTime) {
    let p = dir.join(device_id::KEY_FILE);
    (std::fs::read(&p).unwrap(), std::fs::metadata(&p).unwrap().modified().unwrap())
}

#[test]
fn 回應的_signed_三種情形() {
    assert_eq!(state_of_reply(&json!({"ok":true,"signed":true})), KeyState::Signed);
    assert_eq!(state_of_reply(&json!({"ok":true,"signed":false})), KeyState::Unsigned);
    assert_eq!(state_of_reply(&json!({"ok":true})), KeyState::Unknown, "舊後台沒有這欄");
    assert_eq!(state_of_reply(&json!({"ok":true,"signed":"yes"})), KeyState::Unknown);
}

#[test]
fn 退避_每次加倍_到上限為止() {
    let cap = Duration::from_secs(3600);
    let mut w = RETRY_BASE;
    let mut seen = vec![w];
    for _ in 0..6 {
        w = next_wait(w, cap);
        seen.push(w);
    }
    assert_eq!(seen.iter().map(|d| d.as_secs()).collect::<Vec<_>>(), vec![600, 1200, 2400, 3600, 3600, 3600, 3600]);
    assert_eq!(RETRY_CAP, cap, "上限是 1 小時");
}

#[tokio::test]
async fn 上傳後_signed_為假_bridge_log_有白話提示_status_有一行_不自動要短碼() {
    let api = FakeApi::start();
    api.on("device_key_publish", 200, UNSIGNED);
    let d = tempfile::tempdir().unwrap();
    let (got, say) = lines();
    let st = publish_until_known(&relay_of(&api), d.path(), plain_loader(), &say, FAST).await;
    assert_eq!(st, KeyState::Unsigned);
    let text = got.lock().unwrap().join("\n");
    assert!(text.contains("還沒有登記為你本人") && text.contains("asn-bridge remote bind"), "{text}");
    assert_eq!(read_state(d.path()), Some(KeyState::Unsigned));
    let line = status_line(read_state(d.path()));
    assert!(line.contains("還沒登記為你本人") && line.contains("asn-bridge remote bind"), "{line}");
    assert_eq!(api.count("device_key_bind_start"), 0, "服務不自動要短碼");
    assert_eq!(api.count("device_key_publish"), 1, "成功就停");
}

#[tokio::test]
async fn 上傳後_signed_為真_記為已登記_沒有提示要補核准() {
    let api = FakeApi::start();
    api.on("device_key_publish", 200, SIGNED);
    let d = tempfile::tempdir().unwrap();
    let (got, say) = lines();
    assert_eq!(publish_until_known(&relay_of(&api), d.path(), plain_loader(), &say, FAST).await, KeyState::Signed);
    assert_eq!(read_state(d.path()), Some(KeyState::Signed));
    assert!(!got.lock().unwrap().join("\n").contains("remote bind"));
    assert!(status_line(Some(KeyState::Signed)).contains("已登記為你本人"));
}

#[tokio::test]
async fn 舊後台沒有_signed_欄_不提示也不要短碼_status_講白話() {
    let api = FakeApi::start();
    api.on("device_key_publish", 200, r#"{"ok":true}"#);
    let d = tempfile::tempdir().unwrap();
    let (got, say) = lines();
    assert_eq!(publish_until_known(&relay_of(&api), d.path(), plain_loader(), &say, FAST).await, KeyState::Unknown);
    assert!(got.lock().unwrap().is_empty());
    assert!(status_line(read_state(d.path())).contains("沒有回報"));
}

#[tokio::test]
async fn 新鑰匙被_409_擋下_是待核准不是失敗_退避重試_補核准後恢復() {
    let api = FakeApi::start();
    api.on("device_key_publish", 409, SIGN_REQUIRED);
    let d = tempfile::tempdir().unwrap();
    let said: Arc<Mutex<Vec<(Instant, String)>>> = Arc::default();
    let heard = said.clone();
    let say = move |l: &str| heard.lock().unwrap().push((Instant::now(), l.to_string()));
    let (relay, dir) = (relay_of(&api), d.path().to_path_buf());
    let task = tokio::spawn(async move { publish_until_known(&relay, &dir, plain_loader(), &say, FAST).await });
    let deadline = Instant::now() + Duration::from_secs(20);
    while said.lock().unwrap().len() < 6 {
        assert!(Instant::now() < deadline, "被擋下還是要一直重試：{:?}", said.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (said, tried) = (said.lock().unwrap().clone(), api.count("device_key_publish"));
    assert!((said.len()..=said.len() + 1).contains(&tried), "每次嘗試一行原因：試了 {tried} 次，{} 行", said.len());
    let gaps: Vec<u128> = said.windows(2).map(|w| w[1].0.duration_since(w[0].0).as_millis()).collect();
    assert!(gaps.iter().zip([30, 60, 120, 120, 120]).all(|(got, least)| *got >= least), "不該洪水般重試，間隔要拉到上限：{gaps:?}");
    assert_eq!(read_state(d.path()), Some(KeyState::NeedsBind));
    let text = said.iter().map(|(_, l)| l.as_str()).collect::<Vec<_>>().join("\n");
    assert!(text.contains("換過了") && text.contains("asn-bridge remote bind") && text.contains("HTTP 409 sign_required"), "白話在前、後台原文跟著：{text}");
    assert!(status_line(Some(KeyState::NeedsBind)).contains("還沒被你的帳號核准") && status_line(Some(KeyState::NeedsBind)).contains("asn-bridge remote bind"));
    assert!(!task.is_finished());
    api.set("device_key_publish", 200, SIGNED);
    tokio::time::timeout(Duration::from_secs(20), task).await.expect("補核准後要恢復").unwrap();
    assert_eq!(read_state(d.path()), Some(KeyState::Signed));
    let after = api.count("device_key_publish");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(api.count("device_key_publish"), after, "signed 為真後停止");
}

#[tokio::test]
async fn 其他失敗照舊固定間隔重試_不當成待核准() {
    let api = FakeApi::start();
    api.on("device_key_publish", 500, r#"{"error":"internal"}"#);
    let d = tempfile::tempdir().unwrap();
    let (got, say) = lines();
    let (relay, dir) = (relay_of(&api), d.path().to_path_buf());
    let steady = Retry { base: Duration::from_millis(5), cap: Duration::from_secs(10) };
    let task = tokio::spawn(async move { publish_until_known(&relay, &dir, plain_loader(), &say, steady).await });
    let want = 12;
    let deadline = Instant::now() + Duration::from_secs(5);
    while api.count("device_key_publish") < want && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    task.abort();
    let n = api.count("device_key_publish");
    assert!(n >= want, "固定短間隔：5 秒內只試了 {n} 次；照退避加倍要 10 秒以上才到 {want} 次");
    assert!(got.lock().unwrap().iter().all(|l| l.contains("上傳設備公鑰失敗") && !l.contains("remote bind")));
    assert_eq!(read_state(d.path()), None);
}

#[tokio::test]
async fn 補核准_只印短碼不印網址_signed_為真才完成() {
    let api = FakeApi::start();
    api.on("device_key_publish", 409, SIGN_REQUIRED).on("device_key_publish", 409, SIGN_REQUIRED).on("device_key_publish", 200, UNSIGNED).on("device_key_publish", 200, SIGNED);
    api.on("device_key_bind_start", 200, BIND_OK);
    let d = tempfile::tempdir().unwrap();
    let (said, say) = lines();
    let (logged, log) = lines();
    let end = bind(&relay_of(&api), d.path(), plain_loader(), &say, &log, POLL).await.unwrap();
    assert_eq!(end, BindEnd::Done);
    let out = said.lock().unwrap().clone();
    let text = out.join("\n");
    assert!(!text.contains("://") && !text.contains("myasn.app") && !text.contains("網頁"), "只能在已登入的 ASN 核准，不印網址：{text}");
    assert!(out.iter().any(|l| l.trim() == "短碼：ABCD-2345"), "短碼另行顯示：{text}");
    assert!(text.contains(crate::device_login::ENTER_CODE_TEXT) && text.contains(crate::device_login::ENTER_CODE_WHERE) && text.contains("10 分鐘"), "白話說明：到哪、輸入什麼、幾分鐘有效：{text}");
    assert!(!logged.lock().unwrap().join("\n").contains("ABCD") && !logged.lock().unwrap().join("\n").contains("2345"), "短碼不進 log");
    assert_eq!(api.count("device_key_bind_start"), 1);
    assert_eq!(api.count("device_key_publish"), 4, "先查一次、輪詢三次，signed 為真就停");
    let pub_now = device_id::load_or_create(d.path(), &PlainFile).unwrap().public_b64();
    assert_eq!(api.bodies("device_key_bind_start")[0]["sign_pub"], pub_now, "替本機現在這把公鑰要短碼");
    assert!(api.heads("device_key_bind_start")[0].contains("x-relay-key: node-key-secret"), "用節點金鑰");
    assert!(!api.heads("device_key_bind_start")[0].contains("x-asn-user"), "不帶任何登入憑證");
    assert!(api.bodies("device_key_publish").iter().all(|b| b["sign_pub"] == pub_now), "輪詢重傳同一把公鑰");
    assert_eq!(read_state(d.path()), Some(KeyState::Signed));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(api.count("device_key_publish"), 4, "完成後不再輪詢");
}

#[tokio::test]
async fn 補核准_舊後台還給網址時_不管內容是什麼都不印_4161() {
    for verify in ["https://asnmessenger.web.app/link/?code=ABCD-2345", "https://evil.example/phish", "javascript:alert(1)", "http://asnmessenger.web.app/link/", ""] {
        let api = FakeApi::start();
        api.on("device_key_publish", 200, UNSIGNED).on("device_key_publish", 200, SIGNED);
        api.on("device_key_bind_start", 200, &format!(r#"{{"user_code":"ABCD-2345","expires_in":600,"verify_url":"{verify}"}}"#));
        let d = tempfile::tempdir().unwrap();
        let (said, say) = lines();
        bind(&relay_of(&api), d.path(), plain_loader(), &say, &|_| {}, POLL).await.unwrap();
        let out = said.lock().unwrap().clone();
        assert!(out.iter().any(|l| l == "短碼：ABCD-2345"), "{verify}：{out:?}");
        assert!(out.iter().all(|l| !l.contains("://") && !l.contains("evil") && !l.contains("javascript")), "{verify}：{out:?}");
    }
}

#[tokio::test]
async fn _8211_帳號停用時補核准說停用_上傳與要短碼兩步都一樣() {
    let paused = r#"{"error":"unauthorized","reason":"unknown","code":"tenant_inactive"}"#;
    for first in [paused, r#"{"error":"sign_required"}"#] {
        let api = FakeApi::start();
        api.on("device_key_publish", if first == paused { 401 } else { 409 }, first);
        api.on("device_key_bind_start", 401, paused);
        let d = tempfile::tempdir().unwrap();
        let e = bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &|_| {}, POLL).await.unwrap_err();
        assert_eq!(e, crate::relay::TENANT_INACTIVE_TEXT, "{first}");
        assert_eq!(api.count("device_key_bind_start"), usize::from(first != paused));
    }
}

#[tokio::test]
async fn 補核准_第一次上傳被後台回_401_說節點金鑰不被接受_其他失敗維持原句() {
    for (status, body) in [(401u16, r#"{"error":"unauthorized"}"#), (401, "")] {
        let api = FakeApi::start();
        api.on("device_key_publish", status, body);
        let d = tempfile::tempdir().unwrap();
        let (logged, log) = lines();
        let e = bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &log, POLL).await.unwrap_err();
        assert_eq!(e, REVOKED_TEXT);
        assert!(e.contains("不被後台接受") && e.contains("撤銷") && e.contains("重新加入") && !e.contains("連不上"), "{e}");
        assert!(logged.lock().unwrap().iter().any(|l| l.contains("HTTP 401")), "原文進 log");
        assert_eq!(api.count("device_key_bind_start"), 0);
    }
    for status in [500u16, 502, 403] {
        let api = FakeApi::start();
        api.on("device_key_publish", status, r#"{"error":"x"}"#);
        let d = tempfile::tempdir().unwrap();
        let e = bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &|_| {}, POLL).await.unwrap_err();
        assert!(e.contains("連不上後台或後台暫時有問題") && !e.contains("撤銷"), "{status}：{e}");
    }
}

#[tokio::test]
async fn 補核准_已經是本人的就不要短碼() {
    let api = FakeApi::start();
    api.on("device_key_publish", 200, SIGNED);
    let d = tempfile::tempdir().unwrap();
    let end = bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &|_| {}, POLL).await.unwrap();
    assert_eq!(end, BindEnd::AlreadySigned);
    assert_eq!(api.count("device_key_bind_start"), 0);
    assert_eq!(read_state(d.path()), Some(KeyState::Signed));
}

#[tokio::test]
async fn 補核准_短碼過期_白話說明_可以重跑_signed_為假不算完成() {
    let api = FakeApi::start();
    api.on("device_key_publish", 200, UNSIGNED);
    api.on("device_key_bind_start", 200, r#"{"user_code":"ABCD-2345","expires_in":1,"verify_url":"https://asnmessenger.web.app/link/"}"#);
    let d = tempfile::tempdir().unwrap();
    let (logged, log) = lines();
    let e = bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &log, POLL).await.unwrap_err();
    assert_eq!(e, EXPIRED_TEXT);
    assert!(e.contains("過期") && e.contains("asn-bridge remote bind"));
    assert_eq!(read_state(d.path()), Some(KeyState::Unsigned), "沒有核准就維持還沒登記");
    assert!(api.count("device_key_publish") >= 10, "過期前一直在輪詢");
    assert!(logged.lock().unwrap().iter().any(|l| l.contains("過期")));
    let e2 = bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &|_| {}, POLL).await.unwrap_err();
    assert_eq!(e2, EXPIRED_TEXT, "重跑會再要一組");
    assert_eq!(api.count("device_key_bind_start"), 2);
}

#[tokio::test]
async fn 補核准_後台拒絕或還不支援_講白話_原文進_log() {
    for (status, body, want) in [(404, r#"{"error":"not_found"}"#, UNSUPPORTED_TEXT), (403, r#"{"error":"not_allowed"}"#, "不能使用綁定短碼"), (429, r#"{"error":"rate_limited"}"#, "太頻繁")] {
        let api = FakeApi::start();
        api.on("device_key_publish", 409, SIGN_REQUIRED).on("device_key_bind_start", status, body);
        let d = tempfile::tempdir().unwrap();
        let (logged, log) = lines();
        let (said, say) = lines();
        let e = bind(&relay_of(&api), d.path(), plain_loader(), &say, &log, POLL).await.unwrap_err();
        assert!(e.contains(want), "{status}：{e}");
        assert!(said.lock().unwrap().is_empty(), "沒要到短碼就不印說明");
        assert_eq!(read_state(d.path()), Some(KeyState::NeedsBind), "被擋下的新鑰匙要記成還沒被核准");
        assert!(logged.lock().unwrap().iter().any(|l| l.contains(&format!("HTTP {status}"))), "原文進 log：{:?}", logged.lock().unwrap());
    }
}

#[tokio::test]
async fn 補核准與上傳都不改寫設備金鑰檔() {
    let api = FakeApi::start();
    api.on("device_key_publish", 409, SIGN_REQUIRED).on("device_key_publish", 200, SIGNED).on("device_key_bind_start", 200, BIND_OK);
    let d = tempfile::tempdir().unwrap();
    device_id::load_or_create(d.path(), &PlainFile).unwrap();
    let before = key_bytes(d.path());
    tokio::time::sleep(Duration::from_millis(20)).await;
    bind(&relay_of(&api), d.path(), plain_loader(), &|_| {}, &|_| {}, POLL).await.unwrap();
    api.set("device_key_publish", 409, SIGN_REQUIRED);
    let (relay, dir) = (relay_of(&api), d.path().to_path_buf());
    let task = tokio::spawn(async move { publish_until_known(&relay, &dir, plain_loader(), &|_| {}, FAST).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    task.abort();
    assert_eq!(key_bytes(d.path()), before, "金鑰檔的內容與修改時間都不變");
    let mut names: Vec<String> = std::fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    names.sort();
    let mut want = vec![device_id::KEY_FILE.to_string(), KEY_STATE_FILE.to_string()];
    want.sort();
    assert_eq!(names, want);
}

#[tokio::test]
async fn 收件匣與自動回信模式也會上傳公鑰_狀態查得到答案() {
    let api = FakeApi::start();
    api.on("device_key_publish", 200, SIGNED);
    let d = tempfile::tempdir().unwrap();
    let relay = std::sync::Arc::new(relay_of(&api));
    tokio::time::timeout(Duration::from_secs(20), spawn_publish(&relay, d.path())).await.expect("後台有回就結束").unwrap();
    assert_eq!(read_state(d.path()), Some(KeyState::Signed));
    assert!(log_is_bind_only(&d.path().join("bridge.log")));
    let run = crate::settings::src_scan::prod_source(include_str!("../headless.rs"));
    let (normal, inbox) = run.split_once("fn run_inbox(").unwrap();
    assert!(normal.contains("view.is_none().then(|| crate::key_bind::spawn_publish(&relay, &work_dir))"), "看畫面那一條自己會上傳，沒有它才在這裡上傳");
    assert!(inbox.contains("let key = crate::key_bind::spawn_publish(&relay, &work_dir);") && inbox.contains("key.abort();"));
}

#[test]
fn 狀態檔_來回與壞檔() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read_state(d.path()), None);
    for s in [KeyState::Signed, KeyState::Unsigned, KeyState::NeedsBind, KeyState::Unknown] {
        write_state(d.path(), s).unwrap();
        assert_eq!(read_state(d.path()), Some(s));
    }
    std::fs::write(d.path().join(KEY_STATE_FILE), "{壞").unwrap();
    assert_eq!(read_state(d.path()), None);
    assert!(status_line(None).contains("還不知道"));
}

#[test]
fn 守門_橋端的補核准不寫金鑰檔() {
    let prod = crate::settings::src_scan::prod_source_of("key_bind.rs", include_str!("key_bind.rs"));
    for banned in ["write_private", "create_new", "load_or_create", "elog!", "println!"] {
        assert!(!prod.contains(banned), "key_bind.rs 不該出現 {banned}");
    }
}
