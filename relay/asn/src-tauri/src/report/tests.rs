use super::*;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};

const SECRET_TEXT: &str = "聯絡 someone@example.com 與 0123456789abcdef0123456789abcdef0123";

#[derive(Default)]
struct Fake {
    sent: Mutex<Vec<(String, Value)>>,
    script: Mutex<VecDeque<Result<bool, SendErr>>>,
    gets: Mutex<Vec<(String, Vec<String>)>>,
    /// 設了就讓 send 等它（測試在途情境）
    gate: Mutex<Option<Arc<tokio::sync::Notify>>>,
}
impl Backend for Arc<Fake> {
    fn send<'a>(&'a self, kind: &'a str, payload: &'a Value) -> BoxFut<'a, Result<bool, SendErr>> {
        Box::pin(async move {
            self.sent.lock().unwrap().push((kind.to_string(), payload.clone()));
            let gate = self.gate.lock().unwrap().clone();
            if let Some(g) = gate {
                g.notified().await;
            }
            self.script.lock().unwrap().pop_front().unwrap_or(Ok(true))
        })
    }
    fn get<'a>(&'a self, kind: &'a str, nodes: &'a [String]) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            self.gets.lock().unwrap().push((kind.to_string(), nodes.to_vec()));
            Ok(json!({"ok": true, "reports": []}))
        })
    }
}
struct Rig {
    r: Reporter,
    fake: Arc<Fake>,
    now: Arc<AtomicU64>,
    logs: Arc<Mutex<Vec<String>>>,
}
fn rig() -> Rig {
    let fake = Arc::new(Fake::default());
    let now = Arc::new(AtomicU64::new(1_000_000));
    let logs = Arc::new(Mutex::new(vec![]));
    let (n2, l2) = (now.clone(), logs.clone());
    let r = Reporter::new(Arc::new(fake.clone()), Arc::new(move || n2.load(Ordering::SeqCst)), Arc::new(move |s| l2.lock().unwrap().push(s.to_string())));
    Rig { r, fake, now, logs }
}
impl Rig {
    fn advance(&self, ms: u64) {
        self.now.fetch_add(ms, Ordering::SeqCst);
    }
    fn texts(&self) -> Vec<String> {
        self.fake.sent.lock().unwrap().iter().map(|(_, p)| p["text"].as_str().unwrap_or("").to_string()).collect()
    }
    async fn say(&self, t: &str) {
        self.r.report("echo", json!({ "text": t })).await.unwrap();
    }
}

#[tokio::test]
async fn 未登記的_kind_拒絕_不送() {
    let g = rig();
    let e = g.r.report("nope", json!({"text": "x"})).await.unwrap_err();
    assert_eq!(e, "[report:unknown_kind] 不認得這種回報");
    assert!(g.fake.sent.lock().unwrap().is_empty());
    assert!(g.r.report("echo", json!("不是物件")).await.is_err());
    assert!(g.fake.sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn 內容沒變不送_到保活間隔才再送() {
    let g = rig();
    g.say("a").await;
    assert_eq!(g.texts(), ["a"]);
    g.advance(10_000);
    g.say("a").await;
    g.advance(49_000);
    g.say("a").await;
    assert_eq!(g.texts(), ["a"], "沒變、未到 60 秒保活");
    g.advance(2_000);
    g.say("a").await;
    assert_eq!(g.texts(), ["a", "a"], "超過保活間隔再送");
}

#[tokio::test]
async fn 節流_期間只留最新值_間隔到了送一次() {
    let g = rig();
    g.say("v1").await;
    g.advance(1_000);
    g.say("v2").await;
    g.advance(1_000);
    g.say("v3").await;
    assert_eq!(g.texts(), ["v1"], "5 秒內不再送");
    g.advance(2_000);
    g.r.tick().await;
    assert_eq!(g.texts(), ["v1"], "還差 1 秒");
    g.advance(1_000);
    g.r.tick().await;
    assert_eq!(g.texts(), ["v1", "v3"], "只送最新值，v2 被蓋掉、v3 不丟");
    g.advance(10_000);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 2, "沒有待送值就不再送");
}

#[tokio::test]
async fn 節流中改回已送出的值_待送作廢() {
    let g = rig();
    g.say("a").await;
    g.advance(1_000);
    g.say("b").await;
    g.advance(1_000);
    g.say("a").await;
    g.advance(10_000);
    g.r.tick().await;
    assert_eq!(g.texts(), ["a"], "最新值就是已送出的 a，b 不必送");
}

#[tokio::test]
async fn 背景停止送_回到前景補送最新值() {
    let g = rig();
    g.say("a").await;
    g.r.set_active(false).await;
    g.advance(10_000);
    g.say("b").await;
    g.advance(10_000);
    g.say("c").await;
    g.r.tick().await;
    assert_eq!(g.texts(), ["a"], "背景不送");
    g.r.set_active(true).await;
    assert_eq!(g.texts(), ["a", "c"], "回前景只補送最新值");
}

#[tokio::test]
async fn 失敗_退避_1_2_4_秒_上限_5_分鐘_恢復後歸零() {
    assert_eq!([backoff_ms(1), backoff_ms(2), backoff_ms(3), backoff_ms(4)], [1_000, 2_000, 4_000, 8_000]);
    assert_eq!(backoff_ms(30), 300_000);
    let g = rig();
    g.fake.script.lock().unwrap().extend([Err(SendErr::Network), Err(SendErr::Network), Ok(true)]);
    g.say("a").await;
    assert_eq!(g.texts().len(), 1);
    g.advance(4_999);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 1, "最小間隔 5 秒還沒到");
    g.advance(1);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 2, "第一次重試（退避 1 秒 < 最小間隔 5 秒，以 5 秒為準）");
    g.advance(4_999);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 2, "第二次失敗退避 2 秒、最小間隔 5 秒：還差 1 毫秒");
    g.advance(1);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 3);
    g.advance(100_000);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 3, "成功後沒有待送值");
    let logs = g.logs.lock().unwrap().clone();
    assert!(logs.iter().any(|l| l.contains("失敗第 1 次") && l.contains("network")), "{logs:?}");
    assert!(logs.iter().any(|l| l.contains("失敗第 2 次")), "{logs:?}");
    assert!(logs.iter().any(|l| l.contains("已恢復")), "{logs:?}");
}

#[tokio::test]
async fn 退避超過最小間隔時以退避為準() {
    let g = rig();
    g.fake.script.lock().unwrap().extend((0..4).map(|_| Err(SendErr::Server(503))));
    g.say("a").await;
    // 第 1、2、3 次失敗後退避 1、2、4 秒都小於 5 秒最小間隔；第 4 次失敗後退避 8 秒才大於它
    for _ in 0..3 {
        g.advance(5_000);
        g.r.tick().await;
    }
    assert_eq!(g.texts().len(), 4);
    g.advance(5_000);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 4, "退避 8 秒，5 秒不夠");
    g.advance(3_000);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 5);
}

#[tokio::test]
async fn 收到_429_以_retry_after_為準() {
    let g = rig();
    g.fake.script.lock().unwrap().push_back(Err(SendErr::Rate { retry_after_ms: 30_000, node: false }));
    g.say("a").await;
    g.advance(29_000);
    g.r.tick().await;
    assert_eq!(g.texts().len(), 1);
    g.advance(1_000);
    g.r.tick().await;
    assert_eq!(g.texts(), ["a", "a"], "retry_after 到了重送同一份");
    assert!(g.logs.lock().unwrap().iter().any(|l| l.contains("類別=rate")));
}

#[tokio::test]
async fn 在途時回報已送出的舊值_在途完成後補送() {
    // A 送出 → B 在途 → report(A) → B 成功 → A 被補送（同上一個測試的情境，這裡特別斷言「後台最後留下的是 A」）
    let g = rig();
    g.say("a").await;
    g.advance(10_000);
    let gate = Arc::new(tokio::sync::Notify::new());
    *g.fake.gate.lock().unwrap() = Some(gate.clone());
    let (r, fake) = (&g.r, g.fake.clone());
    tokio::join!(r.report("echo", json!({"text": "b"})), async {
        while fake.sent.lock().unwrap().len() < 2 {
            tokio::task::yield_now().await;
        }
        r.report("echo", json!({"text": "a"})).await.unwrap();
        gate.notify_one();
    });
    *g.fake.gate.lock().unwrap() = None;
    g.advance(5_000);
    g.r.tick().await;
    assert_eq!(g.texts().last().map(String::as_str), Some("a"));
}

#[tokio::test]
async fn rate_node_所有_kind_一起等_一般_rate_只影響該_kind() {
    const S: &[KindSpec] = &[
        KindSpec { kind: "k1", min_interval_ms: 0, keepalive_ms: 60_000, fields: &["text"], redact: &[], allow_email: &[], allow_secret: &[] },
        KindSpec { kind: "k2", min_interval_ms: 0, keepalive_ms: 60_000, fields: &["text"], redact: &[], allow_email: &[], allow_secret: &[] },
    ];
    let mk = |first: SendErr| {
        let fake = Arc::new(Fake::default());
        fake.script.lock().unwrap().push_back(Err(first));
        let now = Arc::new(AtomicU64::new(1_000));
        let n2 = now.clone();
        (Reporter::with_specs(Arc::new(fake.clone()), S, Arc::new(move || n2.load(Ordering::SeqCst)), Arc::new(|_| {})), fake, now)
    };
    // rate_node：k1 被擋，k2 也要等到 retry_after
    let (r, fake, now) = mk(SendErr::Rate { retry_after_ms: 30_000, node: true });
    r.report("k1", json!({"text": "x"})).await.unwrap();
    r.report("k2", json!({"text": "y"})).await.unwrap();
    assert_eq!(fake.sent.lock().unwrap().len(), 1, "k2 不送");
    now.fetch_add(29_000, Ordering::SeqCst);
    r.tick().await;
    assert_eq!(fake.sent.lock().unwrap().len(), 1, "retry_after 前兩個都不送");
    now.fetch_add(1_000, Ordering::SeqCst);
    r.tick().await;
    assert_eq!(fake.sent.lock().unwrap().len(), 3, "到了 k1 重送、k2 送出");
    // 一般 rate：k2 不受影響
    let (r, fake, _) = mk(SendErr::Rate { retry_after_ms: 30_000, node: false });
    r.report("k1", json!({"text": "x"})).await.unwrap();
    r.report("k2", json!({"text": "y"})).await.unwrap();
    assert_eq!(fake.sent.lock().unwrap().len(), 2, "k2 照送");
}

#[tokio::test]
async fn 連續_429_不累加退避_之後第一次網路失敗仍從_1_秒起() {
    let g = rig();
    g.fake.script.lock().unwrap().extend([Err(SendErr::Rate { retry_after_ms: 6_000, node: false }), Err(SendErr::Rate { retry_after_ms: 6_000, node: false }), Err(SendErr::Rate { retry_after_ms: 6_000, node: false }), Err(SendErr::Rejected("x".into())), Err(SendErr::Network)]);
    g.say("a").await;
    for _ in 0..3 {
        g.advance(6_000);
        g.r.tick().await;
    }
    assert_eq!(g.texts().len(), 4);
    g.say("b").await; // 被後台拒絕那份之後的新值
    g.advance(6_000);
    g.r.tick().await;
    let n = g.texts().len();
    let ks_fails = g.r.lock().kinds["echo"].fails;
    assert_eq!(ks_fails, 1, "只有網路失敗才累加（第 {n} 次送出）：429 與拒絕不算");
    assert_eq!(g.r.lock().kinds["echo"].retry_at - (g.now.load(Ordering::SeqCst)), 1_000, "退避仍從 1 秒起");
}

#[tokio::test]
async fn 後台拒絕內容_丟掉不重試_新內容照常送() {
    let g = rig();
    g.fake.script.lock().unwrap().push_back(Err(SendErr::Rejected("too_long".into())));
    g.say("a").await;
    g.advance(60_000);
    g.r.tick().await;
    assert_eq!(g.texts(), ["a"], "不重試");
    g.say("b").await;
    assert_eq!(g.texts(), ["a", "b"]);
    assert!(g.logs.lock().unwrap().iter().any(|l| l.contains("rejected:too_long")));
}

#[tokio::test]
async fn 遮罩_email_與金鑰類欄位不出現在送出的內容_記錄也不含內容() {
    const S: &[KindSpec] = &[KindSpec { kind: "t", min_interval_ms: 0, keepalive_ms: 60_000, fields: &["text", "api_key", "who", "n"], redact: &["who"], allow_email: &[], allow_secret: &[] }];
    let fake = Arc::new(Fake::default());
    fake.script.lock().unwrap().push_back(Err(SendErr::Network));
    let logs = Arc::new(Mutex::new(vec![]));
    let l2 = logs.clone();
    let r = Reporter::with_specs(Arc::new(fake.clone()), S, Arc::new(|| 1), Arc::new(move |s| l2.lock().unwrap().push(s.to_string())));
    r.report("t", json!({"text": SECRET_TEXT, "api_key": "sk-abc", "who": "a@b.co", "n": {"token": "t", "mail": "x@y.com", "ok": 3}, "extra": "不在登記"})).await.unwrap();
    let sent = fake.sent.lock().unwrap().clone();
    let body = sent[0].1.to_string();
    for bad in ["someone@example.com", "0123456789abcdef", "sk-abc", "a@b.co", "x@y.com", "extra", "api_key", "\"token\""] {
        assert!(!body.contains(bad), "{bad} 不該出現：{body}");
    }
    assert!(body.contains("[email]") && body.contains("[已遮罩]") && body.contains("\"ok\":3"), "{body}");
    let all = logs.lock().unwrap().join("\n");
    assert!(!all.is_empty() && !all.contains("example.com") && !all.contains("0123456789") && !all.contains("聯絡"), "記錄不含內容：{all}");
}

const T: KindSpec = KindSpec {
    kind: "t",
    min_interval_ms: 0,
    keepalive_ms: 60_000,
    fields: &["a", "b", "c", "hotkey", "keyboard", "tokens_used", "api_key", "access_token", "secret_value", "pubkey", "apiKey"],
    redact: &[],
    allow_email: &["c"],
    allow_secret: &["pubkey"],
};
fn one(field: &str, v: Value) -> Value {
    sanitize(&T, &json!({ field: v })).unwrap()
}

#[test]
fn 遮罩_uuid_hex32_hex40_原樣保留_和後台第二道防線一致() {
    let uuid = "123e4567-e89b-12d3-a456-426614174000";
    let h32 = "0123456789abcdef0123456789ABCDEF";
    let h40 = "0123456789abcdef0123456789abcdef01234567";
    for s in [uuid, h32, h40] {
        assert_eq!(one("a", json!(s)), json!({ "a": s }), "{s}");
    }
    // 夾在文字裡就不是「整串」：後台也會擋，這裡遮掉
    assert_eq!(one("a", json!(format!("id {h32}"))), json!({ "a": "id [已遮罩]" }));
}

#[test]
fn 遮罩_hex64_與_base64_44_沒_allow_secret_被遮_有才保留_jwt_與_sk_也遮() {
    let h64 = "ab".repeat(32);
    let b64 = format!("{}=", "A".repeat(43));
    for s in [&h64, &b64] {
        assert_eq!(one("a", json!(s)), json!({ "a": "[已遮罩]" }), "{s}");
        assert_eq!(one("pubkey", json!(s)), json!({ "pubkey": s }), "allow_secret 的欄位保留：{s}");
    }
    assert_eq!(one("a", json!("eyJhbGciOi.eyJzdWIiOi.sig")), json!({ "a": "[已遮罩]" }));
    assert_eq!(one("a", json!("sk-abcdefgh1234")), json!({ "a": "[已遮罩]" }));
}

#[test]
fn 遮罩_含斜線的長路徑不被遮() {
    let p = "/usr/local/share/very-long-directory/another/segment/file_name.txt";
    assert!(p.len() > 40);
    assert_eq!(one("a", json!(p)), json!({ "a": p }));
}

#[test]
fn 遮罩_allow_email_只放行_email_不放行金鑰() {
    assert_eq!(one("c", json!("a@b.co")), json!({ "c": "a@b.co" }));
    assert_eq!(one("a", json!("a@b.co")), json!({ "a": "[email]" }), "沒有 allow_email 的欄位照遮");
    assert_eq!(one("c", json!("sk-abcdefgh1234 a@b.co")), json!({ "c": "[已遮罩]" }), "金鑰照遮");
    assert_eq!(one("c", json!(format!("a@b.co {}", "ab".repeat(32)))), json!({ "c": "a@b.co [已遮罩]" }));
}

#[test]
fn 遮罩_不動_json_的_key_兩個不同_key_不會互相蓋掉() {
    let v = one("b", json!({ "a@b.co": 1, "c@d.co": 2, "x".repeat(40): 3 }));
    assert_eq!(v["b"].as_object().unwrap().len(), 3, "{v}");
    assert_eq!(v["b"]["a@b.co"], 1);
    assert_eq!(v["b"]["c@d.co"], 2);
}

#[test]
fn 金鑰類欄位名_整詞比對_hotkey_keyboard_tokens_used_保留_api_key_等被刪() {
    let all = json!({ "hotkey": "1", "keyboard": "2", "tokens_used": 3, "api_key": "x", "access_token": "x", "secret_value": "x", "apiKey": "x", "pubkey": "p", "a": "ok" });
    let out = sanitize(&T, &all).unwrap();
    let mut keys: Vec<&String> = out.as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["a", "hotkey", "keyboard", "pubkey", "tokens_used"], "{out}");
    for (n, want) in [("hotkey", false), ("keyboard", false), ("tokens_used", false), ("api_key", true), ("access_token", true), ("secret_value", true), ("apiKey", true), ("my-password", true), ("key", true), ("monkey", false)] {
        assert_eq!(secret_field(n), want, "{n}");
    }
}

#[tokio::test]
async fn 在途時回報已送出的舊值_待送不能被清掉() {
    let g = rig();
    g.say("a").await;
    g.advance(10_000);
    let gate = Arc::new(tokio::sync::Notify::new());
    *g.fake.gate.lock().unwrap() = Some(gate.clone());
    let r = &g.r;
    let fake = g.fake.clone();
    let (_, _) = tokio::join!(r.report("echo", json!({"text": "b"})), async {
        while fake.sent.lock().unwrap().len() < 2 {
            tokio::task::yield_now().await;
        }
        // b 還在途；這時回報 a（等於最後一次成功送出的那份）：不能把待送清掉，因為 b 送完後最新值是 a
        r.report("echo", json!({"text": "a"})).await.unwrap();
        gate.notify_one();
    });
    *g.fake.gate.lock().unwrap() = None;
    g.advance(5_000);
    g.r.tick().await;
    assert_eq!(g.texts(), ["a", "b", "a"], "最終狀態要回到 a");
}

#[test]
fn 雜湊與鍵順序無關() {
    assert_eq!(hash_of(&json!({"a": 1, "b": {"x": 1, "y": 2}})), hash_of(&json!({"b": {"y": 2, "x": 1}, "a": 1})));
    assert_ne!(hash_of(&json!({"a": 1})), hash_of(&json!({"a": 2})));
}

#[tokio::test]
async fn report_get_預檢() {
    let g = rig();
    let ok = g.r.get("echo", &["N-1".into(), "N-2".into(), "N-1".into()]).await.unwrap();
    assert_eq!(ok["ok"], true);
    assert_eq!(g.fake.gets.lock().unwrap()[0], ("echo".to_string(), vec!["N-1".to_string(), "N-2".to_string()]), "去重並保留順序");
    let many: Vec<String> = (0..51).map(|i| format!("n{i}")).collect();
    for (k, n) in [("Echo", vec!["a".to_string()]), ("echo", vec![]), ("echo", many.clone()), ("echo", vec!["a b".into()]), ("echo", vec!["".into()])] {
        assert!(g.r.get(k, &n).await.is_err(), "{k} {n:?}");
    }
    assert_eq!(precheck_get("echo", &many[..50]).unwrap().len(), 50);
    let dup: Vec<String> = (0..60).map(|i| format!("n{}", i % 3)).collect();
    assert_eq!(precheck_get("echo", &dup).unwrap().len(), 3, "去重後才算數量");
    assert_eq!(g.fake.gets.lock().unwrap().len(), 1, "預檢失敗的不打後台");
}

#[test]
fn 回應對照() {
    assert_eq!(map_send_response(200, &json!({"ok": true, "changed": true})), Ok(true));
    assert_eq!(map_send_response(200, &json!({"ok": true, "changed": false})), Ok(false));
    assert_eq!(map_send_response(429, &json!({"ok": false, "rejected_reason": "rate", "retry_after_seconds": 7})), Err(SendErr::Rate { retry_after_ms: 7_000, node: false }));
    assert_eq!(map_send_response(429, &json!({"error": "rate_node", "retry_after_seconds": 2.2})), Err(SendErr::Rate { retry_after_ms: 3_000, node: true }));
    assert_eq!(map_send_response(429, &json!({})), Err(SendErr::Rate { retry_after_ms: 1_000, node: false }));
    assert_eq!(map_send_response(422, &json!({"rejected_reason": "unknown_kind"})), Err(SendErr::Rejected("unknown_kind".into())));
    assert_eq!(map_send_response(413, &json!({"error": "too_large"})), Err(SendErr::Rejected("too_large".into())));
    assert_eq!(map_send_response(400, &Value::Null), Err(SendErr::Rejected("400".into())));
    assert_eq!(map_send_response(502, &Value::Null), Err(SendErr::Server(502)));
}

/// 本機假後端（HTTP）：依序回腳本裡的（狀態碼, 內容），記下每個完整請求
fn http_server(script: Vec<(u16, &'static str)>) -> (String, Arc<Mutex<Vec<String>>>) {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let seen = Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        let mut script = script.into_iter();
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = c.read(&mut chunk).unwrap_or(0);
                buf.extend_from_slice(&chunk[..n]);
                let t = String::from_utf8_lossy(&buf).to_string();
                if n == 0 {
                    break;
                }
                if let Some(i) = t.find("\r\n\r\n") {
                    let len = t[..i].to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.split("\r\n").next()).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
                    if buf.len() >= i + 4 + len {
                        break;
                    }
                }
            }
            s2.lock().unwrap().push(String::from_utf8_lossy(&buf).to_string());
            let (code, body) = script.next().unwrap_or((200, r#"{"ok":true,"changed":true}"#));
            let _ = write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    (url, seen)
}

#[tokio::test]
async fn 端到端_假_http_後台_送出的請求內容與_429_退避() {
    let (url, seen) = http_server(vec![(429, r#"{"error":"rate","message":"x","retry_after_seconds":20}"#), (200, r#"{"ok":true,"changed":true}"#)]);
    let relay = Arc::new(Relay::new(url, "fake-key".into(), "N-1".into(), "N-1-ASN".into()));
    let now = Arc::new(AtomicU64::new(5_000_000));
    let n2 = now.clone();
    let logs = Arc::new(Mutex::new(vec![]));
    let l2 = logs.clone();
    let r = Reporter::new(Arc::new(RelayBackend(relay)), Arc::new(move || n2.load(Ordering::SeqCst)), Arc::new(move |s| l2.lock().unwrap().push(s.to_string())));
    r.report("echo", json!({"text": SECRET_TEXT, "api_key": "sk-zzz"})).await.unwrap();
    now.fetch_add(19_000, Ordering::SeqCst);
    r.tick().await;
    assert_eq!(seen.lock().unwrap().len(), 1, "429 retry_after 20 秒未到");
    now.fetch_add(1_000, Ordering::SeqCst);
    r.tick().await;
    let reqs = seen.lock().unwrap().clone();
    assert_eq!(reqs.len(), 2);
    for q in &reqs {
        assert!(q.starts_with("POST /relay?action=report "), "{q}");
        assert!(q.to_ascii_lowercase().contains("x-relay-key: fake-key"));
        let body = &q[q.find("\r\n\r\n").unwrap() + 4..];
        let v: Value = serde_json::from_str(body).unwrap();
        assert_eq!(v["kind"], "echo");
        assert_eq!(v["payload"].as_object().unwrap().keys().collect::<Vec<_>>(), ["text"], "只有登記欄位");
        for bad in ["someone@example.com", "0123456789abcdef", "sk-zzz"] {
            assert!(!body.contains(bad), "{bad}");
        }
    }
    let all = logs.lock().unwrap().join("\n");
    assert!(all.contains("類別=rate") && !all.contains("example.com"), "{all}");
}

fn assert_coded(e: &str, code: &str) {
    assert!(e.starts_with(&format!("{code} ")) && e.len() > code.len() + 1, "{e}");
    for bad in ["os error", "127.0.0.1", "Connection", "refused", "payload", "someone@example.com", "0123456789abcdef"] {
        assert!(!e.contains(bad), "{bad} 不該出現在 {e}");
    }
}

#[tokio::test]
async fn 錯誤代號_每一種都觸發一次_前綴與固定白話_不含系統原文() {
    // unknown_kind／bad_request：本機判斷
    let g = rig();
    assert_coded(&g.r.report("nope", json!({"text": SECRET_TEXT})).await.unwrap_err(), CODE_UNKNOWN_KIND);
    assert_coded(&g.r.report("echo", json!(SECRET_TEXT)).await.unwrap_err(), CODE_BAD_REQUEST);
    assert_coded(&g.r.report("echo", json!({"text": "a ".repeat(40_000)})).await.unwrap_err(), CODE_BAD_REQUEST);
    let many: Vec<String> = (0..51).map(|i| format!("n{i}")).collect();
    for (k, n) in [("Echo", vec!["a".to_string()]), ("echo", vec![]), ("echo", many), ("echo", vec!["a b".to_string()])] {
        assert_coded(&g.r.get(k, &n).await.unwrap_err(), CODE_BAD_REQUEST);
    }
    // 後台各種狀態碼（report_get）：404／429／400／413／422／500／502
    let (url, _) = http_server(vec![(404, "{}"), (429, "{}"), (400, "{}"), (413, "{}"), (422, "{}"), (500, "{}"), (502, "{}")]);
    let b = RelayBackend(Arc::new(Relay::new(url, "fake-key".into(), "N-1".into(), "N-1-ASN".into())));
    let nodes = ["N-2".to_string()];
    let want = [CODE_UNKNOWN_KIND, CODE_RATE, CODE_BAD_REQUEST, CODE_BAD_REQUEST, CODE_BAD_REQUEST, CODE_SERVER, CODE_SERVER];
    for code in want {
        assert_coded(&b.get("echo", &nodes).await.unwrap_err(), code);
    }
    // network：連不上
    let dead = RelayBackend(Arc::new(Relay::new("http://127.0.0.1:9/relay".into(), "fake-key".into(), "N-1".into(), "N-1-ASN".into())));
    assert_coded(&dead.get("echo", &nodes).await.unwrap_err(), CODE_NETWORK);
    // not_ready
    assert_coded(&not_ready(), CODE_NOT_READY);
    // 代號集合固定
    let all = [CODE_UNKNOWN_KIND, CODE_BAD_REQUEST, CODE_RATE, CODE_NETWORK, CODE_SERVER, CODE_NOT_READY];
    let names: Vec<&str> = all.iter().map(|c| c.trim_start_matches("[report:").trim_end_matches(']')).collect();
    assert_eq!(names, ["unknown_kind", "bad_request", "rate", "network", "server", "not_ready"]);
}

fn prod_src() -> String {
    let src = include_str!("../report.rs").replace("\r\n", "\n");

    crate::settings::src_scan::prod_source(&src)
}

#[test]
fn 守門_給前端的錯誤只能用代號常數建構_report_rs_與_lib_rs_的兩個指令() {
    let prod = prod_src();
    let bare = regex::Regex::new(r#"Err\(\s*(?:"|format!|String::from)|Err\([^\n]*\.into\(\)\)|ok_or(?:_else)?\(\s*(?:\|\|\s*)?"|map_err\(\|[a-z_]+\|\s*(?:e\b|"|format!)"#).unwrap();
    for (i, l) in prod.lines().enumerate() {
        if l.trim_start().starts_with("//") {
            continue;
        }
        assert!(!bare.is_match(l), "report.rs 第 {} 行用裸字串建構錯誤，要走 coded／bad_request／unknown_kind／not_ready：{l}", i + 1);
    }
    // 每個代號常數在正式碼裡除了定義之外至少還被用過一次
    for c in ["CODE_UNKNOWN_KIND", "CODE_BAD_REQUEST", "CODE_RATE", "CODE_NETWORK", "CODE_SERVER", "CODE_NOT_READY"] {
        assert!(prod.matches(c).count() >= 2, "{c} 定義了卻沒人用");
    }
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    for name in ["report_send", "report_get"] {
        let body = lib.split(&format!("async fn {name}(")).nth(1).unwrap_or_else(|| panic!("找不到 {name}")).split("\n}\n").next().unwrap();
        assert!(body.contains("relay_of(&app).map_err(|_| report::not_ready())?"), "{name}：relay 還沒準備好要回 not_ready，不可回系統原文");
        assert!(!body.contains("relay_of(&app)?"), "{name}");
        assert!(!bare.is_match(body), "{name} 不可裸寫字串錯誤");
    }
}

#[tokio::test]
async fn 端到端_report_get_對照後台狀態碼() {
    let (url, seen) = http_server(vec![(200, r#"{"ok":true,"reports":[{"node":"N-2","kind":"echo","payload":{"text":"hi"}}]}"#), (404, r#"{"error":"unknown_kind"}"#)]);
    let relay = Arc::new(Relay::new(url, "fake-key".into(), "N-1".into(), "N-1-ASN".into()));
    let b = RelayBackend(relay);
    let ok = b.get("echo", &["N-2".to_string()]).await.unwrap();
    assert_eq!(ok["reports"][0]["payload"]["text"], "hi");
    assert_eq!(b.get("zzz", &["N-2".to_string()]).await.unwrap_err(), "[report:unknown_kind] 不認得這種回報");
    let q = seen.lock().unwrap()[0].clone();
    assert!(q.starts_with("POST /relay?action=report_get "));
    assert!(q.contains(r#""nodes":["N-2"]"#));
}
