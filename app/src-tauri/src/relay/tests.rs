#[test]
fn 設備改名的錯誤_換成給人看的話_不含名字與金鑰() {
    assert!(device_rename_error("device_rename HTTP 400 bad_request").contains("系統保留的名字"));
    assert!(device_rename_error("device_rename HTTP 401 unauthorized").contains("重新登入"));
    assert_eq!(device_rename_error("device_rename HTTP 404 not_found"), "[rename:unsupported] 目前不能改名，請稍後再試，或把各台 ASN 更新到最新版");
    assert!(device_rename_error("device_rename HTTP 429 rate_limited").contains("一分鐘"));
    assert_eq!(device_rename_error("device_rename 連線失敗：逾時"), "[rename:failed] 改名沒成功，請稍後再試");
    for e in ["HTTP 400", "HTTP 404", "HTTP 429", "x"] {
        let t = device_rename_error(e);
        let shown = t.split_once("] ").map(|(_, s)| s).unwrap_or(&t);
        assert!(!shown.contains("後台") && !shown.contains("HTTP"), "{t}");
    }
}

#[test]
fn 設備改名的錯誤_每一類都帶固定代號_前端靠代號分類() {
    let cases: [(&str, &str); 6] = [
        ("device_rename HTTP 400 bad_request", "invalid_name"),
        ("device_rename HTTP 401 unauthorized", "login_expired"),
        ("device_rename HTTP 404 not_found", "unsupported"),
        ("device_rename HTTP 429 rate_limited", "rate_limited"),
        ("device_rename 連線失敗：逾時", "failed"),
        ("device_rename HTTP 500 internal", "failed"),
    ];
    for (raw, code) in cases {
        let t = device_rename_error(raw);
        assert!(t.starts_with(&format!("[rename:{code}] ")), "{raw} → {t}");
    }
    assert!(DEVICE_RENAME_LOGIN.starts_with("[rename:unsigned] "), "沒簽章（沒登入）要帶 unsigned");
    assert!(DEVICE_RENAME_LOGIN.starts_with(CODE_RENAME_UNSIGNED));
    let all = [CODE_RENAME_UNSIGNED, CODE_RENAME_INVALID_NAME, CODE_RENAME_LOGIN_EXPIRED, CODE_RENAME_UNSUPPORTED, CODE_RENAME_RATE_LIMITED, CODE_RENAME_FAILED];
    let mut seen = std::collections::HashSet::new();
    assert!(all.iter().all(|c| seen.insert(*c)), "代號不能重複");
}

#[test]
fn 設備取代的錯誤_換成給人看的話_不含代號() {
    assert!(device_replace_error("device_replace HTTP 409 not_candidate").contains("不能被取代"));
    assert!(device_replace_error("device_replace HTTP 409 answered").contains("已經處理過"));
    assert!(device_replace_error("device_replace HTTP 409 removed_full").contains("已達上限"));
    assert!(device_replace_error("device_replace HTTP 401 unauthorized").contains("重新登入"));
    assert!(device_replace_error("device_replace HTTP 404 not_found").contains("找不到"));
    assert_eq!(device_replace_error("device_replace HTTP 400 bad_request"), "請求內容不正確。");
    assert_eq!(device_replace_error("device_replace 連線失敗：逾時"), "沒有成功，請稍後再試");
    for e in ["HTTP 409 not_candidate", "HTTP 404 not_found", "HTTP 400 bad_request","HTTP 500 internal", "x"] {
        let t = device_replace_error(e);
        assert!(!t.contains("HTTP") && !t.contains("not_") && !t.contains("後台"), "{t}");
    }
}

use super::*;

fn late_server(delay_ms: u64, status: u16) -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let port = super::closed_port_3031_tests::closed_port();
    let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let h2 = hits.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        let mut l = None;
        for _ in 0..100 { match tokio::net::TcpListener::bind(("127.0.0.1", port)).await { Ok(v) => { l = Some(v); break; } Err(_) => tokio::time::sleep(Duration::from_millis(20)).await } }
        let l = l.expect("late_server 綁不到埠");
        while let Ok((mut c, _)) = l.accept().await {
            h2.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 4096];
            let _ = c.read(&mut buf).await;
            let _ = c.write_all(format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}").as_bytes()).await;
        }
    });
    (port, hits)
}

#[tokio::test]
async fn 連線階段失敗_退避後重試_後台起來了就送成功() {
    let (port, hits) = late_server(300, 200);
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&CONNECT_RETRY_MS);
    assert_eq!(r.api("inbox", None).await, Ok(json!({})));
    assert_eq!(hits.load(Ordering::SeqCst), 1, "請求只真的送到一次");
}

#[tokio::test]
async fn 送到後台才失敗的不在這裡重試_只送一次() {
    let (port, hits) = late_server(0, 500);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&CONNECT_RETRY_MS);
    let e = r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await.unwrap_err();
    assert!(e.contains("HTTP 500"), "{e}");
    assert_eq!(hits.load(Ordering::SeqCst), 1);
}

/// 假後端：第一個連線收完請求就掐斷（請求已送達、回應讀失敗），之後的連線回 200 {"id":"m1"}；回傳每個連線收到的請求原文
fn flaky_server(first_status: Option<u16>) -> (u16, std::sync::Arc<Mutex<Vec<String>>>) {
    let seen = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
    let s2 = seen.clone();
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = [0u8; 8192];
            let n = std::io::Read::read(&mut c, &mut buf).unwrap_or(0);
            let n_seen = { let mut g = s2.lock().unwrap(); g.push(String::from_utf8_lossy(&buf[..n]).to_string()); g.len() };
            if n_seen == 1 {
                if let Some(st) = first_status {
                    let _ = std::io::Write::write_all(&mut c, format!("HTTP/1.1 {st} X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes());
                }
                continue; // 沒回應就掐斷
            }
            let _ = std::io::Write::write_all(&mut c, b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"id\":\"m1\"}");
        }
    });
    (port, seen)
}
fn client_id_of(req: &str) -> Option<String> {
    let i = req.find("\"client_id\":\"")? + 13;
    Some(req[i..i + 36].to_string())
}
static FAST_RETRY: [u64; 3] = [10, 10, 10];

#[tokio::test]
async fn 寄信_回應讀失敗_沿用同一個client_id重試_收到第一次的結果() {
    let (port, seen) = flaky_server(None);
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    assert_eq!(r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await, Ok(json!({"id": "m1"})));
    let g = seen.lock().unwrap();
    assert_eq!(g.len(), 2, "第一次被掐斷、第二次重送");
    let (a, b) = (client_id_of(&g[0]).expect("第一次就帶 client_id"), client_id_of(&g[1]).expect("重試也帶"));
    assert_eq!(a, b, "同一次寄信的重試沿用同一個 client_id");
    assert_eq!(a.len(), 36);
    assert_eq!(a.as_bytes()[14], b'4', "第 4 版 UUID");
}

#[tokio::test]
async fn 兩人對話帶了編號_回應讀失敗或閘道503_同一個編號再送一次_沒帶就只送一次() {
    let mine = "11111111-2222-4333-8444-555555555555";
    for first in [None, Some(503)] {
        let (port, seen) = flaky_server(first);
        let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
        assert_eq!(r.api("room_post", Some(json!({"room": "x", "body": "y", "client_id": mine}))).await, Ok(json!({"id": "m1"})));
        let g = seen.lock().unwrap();
        assert_eq!(g.iter().map(|q| client_id_of(q)).collect::<Vec<_>>(), vec![Some(mine.to_string()); 2]);
    }
    let (port, seen) = flaky_server(None);
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    assert!(r.api("room_post", Some(json!({"room": "x", "body": "y"}))).await.is_err());
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn 寄信_閘道503_沿用同一個client_id重試() {
    let (port, seen) = flaky_server(Some(503));
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    assert_eq!(r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await, Ok(json!({"id": "m1"})));
    let g = seen.lock().unwrap();
    assert_eq!(g.len(), 2);
    assert_eq!(client_id_of(&g[0]), client_id_of(&g[1]));
}

#[tokio::test]
async fn 呼叫端自己帶了client_id就沿用_不同次寄信用不同的id() {
    let (port, seen) = flaky_server(None);
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    let mine = "11111111-2222-4333-8444-555555555555";
    r.api("send", Some(json!({"to_node": "x", "body": "y", "client_id": mine}))).await.unwrap();
    assert!(seen.lock().unwrap().iter().all(|q| client_id_of(q).as_deref() == Some(mine)));
    let (b1, _) = with_client_id("send", Some(json!({"body": "y"})), false);
    let (b2, _) = with_client_id("send", Some(json!({"body": "y"})), false);
    assert_ne!(b1.unwrap()["client_id"], b2.unwrap()["client_id"]);
}

/// 假後端：每個連線都宣告 content-length 11 卻只送 4 個位元組就斷線（回應讀到一半斷了），記下連線數
fn truncating_server() -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let h2 = hits.clone();
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            h2.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 8192];
            let _ = std::io::Read::read(&mut c, &mut buf);
            let _ = std::io::Write::write_all(&mut c, b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\nconnection: close\r\n\r\n{\"id");
        }
    });
    (port, hits)
}

#[tokio::test]
async fn 寄信_回應一直讀不完_重試用盡回暫時性錯誤_不當成功() {
    let (port, hits) = truncating_server();
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    let e = r.api("send", Some(json!({"to_node": "x", "body": "y"}))).await.unwrap_err();
    assert!(is_transient_api_err(&e), "{e}");
    assert_eq!(hits.load(Ordering::SeqCst), 4, "第一次加三次重試");
}

#[tokio::test]
async fn 其他動作_回應一直讀不完_維持原行為回_Ok_Null() {
    let (port, hits) = truncating_server();
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    assert_eq!(r.api("ack", Some(json!({"ids": []}))).await, Ok(Value::Null));
    assert_eq!(hits.load(Ordering::SeqCst), 1);
}

#[test]
fn 假後端的埠從頭占到尾_別的程式搶不走() {
    let (p1, _seen) = flaky_server(None);
    let (p2, _hits) = truncating_server();
    let (p3, _hits) = plan_server(vec![(200, "{}".into())]);
    for port in [p1, p2, p3] {
        assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err(), "埠 {port} 要一直占著");
    }
}

#[test]
fn 暫時性錯誤_含_408_429_500() {
    for e in ["send HTTP 408", "send HTTP 429 rate_limited", "send HTTP 500 internal", "send HTTP 502", "send 連線失敗：讀回應中斷"] {
        assert!(is_transient_api_err(e), "{e}");
    }
    for e in ["send HTTP 400 bad_attachment", "send HTTP 422 x", "send HTTP 501"] {
        assert!(!is_transient_api_err(e), "{e}");
    }
}

#[tokio::test]
async fn 其他動作_回應讀失敗不重試_也不帶client_id() {
    let (port, seen) = flaky_server(None);
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_connect_retry(&FAST_RETRY);
    assert!(r.api("ack", Some(json!({"ids": []}))).await.is_err());
    let g = seen.lock().unwrap();
    assert_eq!(g.len(), 1, "ack 不是寄信，維持原行為不重試");
    assert!(!g[0].contains("client_id"));
    assert_eq!(with_client_id("ack", Some(json!({"ids": []})), true), (Some(json!({"ids": []})), false));
    assert_eq!(with_client_id("send", None, false), (None, false));
}

#[tokio::test]
async fn 連線失敗的說明_帶種類與原因鏈_不帶網址() {
    let port = super::closed_port_3031_tests::closed_port();
    let e = reqwest::Client::new().get(format!("http://127.0.0.1:{port}/relay?action=inbox&key=SECRET")).send().await.unwrap_err();
    let t = net_err(e);
    assert!(t.contains("（連線階段："), "被拒是連線階段的錯，而且要帶底層原因：{t}");
    assert!(!t.contains("http://") && !t.contains("SECRET") && !t.contains("action=inbox"), "{t}");
}

#[test]
fn 推播權杖_格式只看長度與字元集() {
    assert!(push_token_ok(&("f".repeat(40) + ":APA91b_tok-1")));
    for bad in ["", "短", &"x".repeat(31), &"x".repeat(1025), &("a".repeat(40) + " b"), &("a".repeat(40) + "
"), &("a".repeat(40) + "中")] {
        assert!(!push_token_ok(bad), "{bad:?}");
    }
}

#[tokio::test]
async fn 推播註冊_要先有一次在線回報成功_格式不對不打後台() {
    let r = Relay::new("http://127.0.0.1:9".into(), "k".into(), "n".into(), "w".into());
    let tok = "f".repeat(40) + ":APA91b_tok-1";
    assert_eq!(r.push_register("短").await, Err("bad_token".into()));
    assert_eq!(r.push_register(&tok).await, Err("not_ready".into()), "還沒回報過在線：後台不知道這台是手機");
    assert!(!r.presence_reported());
    r.presence_ok.store(true, Ordering::Relaxed);
    // 回報過之後才會真的去打後台（這裡連不上，錯誤是固定字串，不帶權杖）
    let e = r.push_register(&tok).await.unwrap_err();
    assert_eq!(e, "push_register_failed");
    assert!(!e.contains(&tok));
}

#[test]
fn 遠端開視窗_請求只留放行的欄位_沒帶_pi_欄位時跟以前一樣_格式擋在前面() {
    let ok = json!({ "node": "H", "profile": "claude", "name": "小幫手-2", "cwd": "D:\\Github\\asn", "first_message": "  開始吧 ", "command": "calc.exe", "args": ["x"] });
    let b = build_launch_body(&ok).unwrap();
    assert_eq!(b, json!({ "node": "H", "profile": "claude", "name": "小幫手-2", "cwd": "D:\\Github\\asn", "first_message": "開始吧" }));
    assert_eq!(build_launch_body(&json!({ "node": "H", "profile": "p", "name": "a", "cwd": "c" })).unwrap()["first_message"], Value::Null);
    for bad in [json!({ "node": "H;x", "profile": "p", "name": "a", "cwd": "c" }), json!({ "node": "H", "profile": "", "name": "a", "cwd": "c" }), json!({ "node": "H", "profile": "p", "name": "-rf", "cwd": "c" }), json!({ "node": "H", "profile": "p", "name": "a b", "cwd": "c" }), json!({ "node": "H", "profile": "p", "name": "a", "cwd": "" }), json!({ "node": "H", "profile": "p", "name": "a", "cwd": "c", "first_message": 5 }), json!({ "node": "H", "profile": "p", "name": "a", "cwd": "c", "first_message": "字".repeat(4001) }), json!([1])] {
        assert!(build_launch_body(&bad).is_err(), "{bad}");
    }
    assert!(valid_launch_name("英雄-2") && valid_launch_name(&"X".repeat(60)) && !valid_launch_name(&"X".repeat(61)) && !valid_launch_name("") && !valid_launch_name("a/b"));
    // #2479 T05：中文照字元數算（60 個中文字是 180 位元組）
    assert!(valid_launch_name(&"長".repeat(60)) && !valid_launch_name(&"長".repeat(61)));
}

fn pi_req(extra: Value) -> Value {
    let mut v = json!({ "node": "H", "profile": "pi", "name": "a", "cwd": "c" });
    for (k, x) in extra.as_object().unwrap() {
        v[k] = x.clone();
    }
    v
}

fn model_req(extra: Value) -> Value {
    let mut v = json!({ "node": "H", "profile": "claude", "name": "a", "cwd": "c" });
    for (k, x) in extra.as_object().unwrap() {
        v[k] = x.clone();
    }
    v
}

#[test]
fn 遠端開視窗_合格的_pi_兩欄會帶進_body() {
    let b = build_launch_body(&pi_req(json!({ "pi_provider": "openai-codex", "pi_model": "anthropic/claude-sonnet-5-5" }))).unwrap();
    assert_eq!(b["pi_provider"], "openai-codex");
    assert_eq!(b["pi_model"], "anthropic/claude-sonnet-5-5");
    assert_eq!(b["profile"], "pi");
}

#[test]
fn 遠端開視窗_pi_欄位是_null_當成沒帶_body_跟以前一樣() {
    let plain = build_launch_body(&json!({ "node": "H", "profile": "claude", "name": "a", "cwd": "c", "first_message": "hi" })).unwrap();
    let with_null = build_launch_body(&json!({ "node": "H", "profile": "claude", "name": "a", "cwd": "c", "first_message": "hi", "pi_provider": null, "pi_model": null })).unwrap();
    assert_eq!(plain, with_null);
    assert!(plain.get("pi_provider").is_none() && plain.get("pi_model").is_none());
    // 一欄 null、另一欄也沒帶，同樣算沒帶
    assert!(build_launch_body(&pi_req(json!({ "pi_provider": null }))).unwrap().get("pi_model").is_none());
}

#[test]
fn 遠端開視窗_pi_欄位只給一欄_或不合格_或型別不對_都回錯不丟掉() {
    let msg = "pi 的型號格式不對";
    let only_provider = build_launch_body(&pi_req(json!({ "pi_provider": "anthropic" }))).unwrap_err();
    let only_model = build_launch_body(&pi_req(json!({ "pi_model": "m" }))).unwrap_err();
    let one_null = build_launch_body(&pi_req(json!({ "pi_provider": "anthropic", "pi_model": null }))).unwrap_err();
    assert_eq!((only_provider.as_str(), only_model.as_str(), one_null.as_str()), (msg, msg, msg));
    for bad in [json!(5), json!({ "a": 1 }), json!(["x"]), json!(true)] {
        assert_eq!(build_launch_body(&pi_req(json!({ "pi_provider": "p", "pi_model": bad.clone() }))).unwrap_err(), msg, "{bad}");
        assert_eq!(build_launch_body(&pi_req(json!({ "pi_provider": bad.clone(), "pi_model": "m" }))).unwrap_err(), msg, "{bad}");
    }
    // 統一型號規則的向量：invalid 一律擋（model 欄與 provider 欄都擋）
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/model-id.json")).unwrap();
    let invalid = vectors["invalid"].as_array().unwrap();
    assert!(invalid.len() >= 10);
    for s in invalid {
        assert!(build_launch_body(&pi_req(json!({ "pi_provider": "p", "pi_model": s }))).is_err(), "model {s}");
        assert!(build_launch_body(&pi_req(json!({ "pi_provider": s, "pi_model": "m" }))).is_err(), "provider {s}");
    }
    for s in vectors["valid"].as_array().unwrap() {
        assert!(build_launch_body(&pi_req(json!({ "pi_provider": "p", "pi_model": s }))).is_ok(), "{s}");
    }
}

#[test]
fn 遠端開視窗_指定型號會帶進_body_沒帶或_null_跟以前一樣() {
    let b = build_launch_body(&model_req(json!({ "model": "claude-opus-5-5" }))).unwrap();
    assert_eq!(b["model"], "claude-opus-5-5");
    assert!(b.get("pi_provider").is_none() && b.get("pi_model").is_none());
    let plain = build_launch_body(&model_req(json!({}))).unwrap();
    let with_null = build_launch_body(&model_req(json!({ "model": null }))).unwrap();
    assert_eq!(plain, with_null);
    assert!(plain.get("model").is_none(), "沒指定型號就不帶這個鍵");
    // 統一規則放行的寫法（含 / : [ ]）都帶得過去
    for ok in ["opus[1m]", "anthropic/claude-sonnet-5-5", "a:b"] {
        assert_eq!(build_launch_body(&model_req(json!({ "model": ok }))).unwrap()["model"], ok);
    }
}

#[test]
fn 遠端開視窗_指定型號不合格或型別不對_都回錯不丟掉() {
    for bad in [json!(5), json!({ "a": 1 }), json!(["x"]), json!(true), json!("")] {
        assert_eq!(build_launch_body(&model_req(json!({ "model": bad.clone() }))).unwrap_err(), "型號格式不對", "{bad}");
    }
}

#[test]
fn 遠端開視窗_指定型號照統一型號規則的向量放行或擋下() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/model-id.json")).unwrap();
    let invalid = vectors["invalid"].as_array().unwrap();
    assert!(invalid.len() >= 10);
    for s in invalid {
        assert!(build_launch_body(&model_req(json!({ "model": s }))).is_err(), "{s}");
    }
    for s in vectors["valid"].as_array().unwrap() {
        assert!(build_launch_body(&model_req(json!({ "model": s }))).is_ok(), "{s}");
    }
}

#[test]
fn 遠端開視窗_手機畫面送出的請求經過_build_launch_body_仍帶_pi_欄位() {
    // 與前端 test/ui/mobile-launch-pi.test.mjs 讀同一份：前端的 buildLaunchRequest 輸出必須等於這份 request
    let sample: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/mobile-launch-pi-request.json")).unwrap();
    let b = build_launch_body(&sample["request"]).unwrap();
    assert_eq!(b, sample["request"], "手機送出的每個欄位（含 pi_provider、pi_model）都要原樣到後台");
}

#[test]
fn 遠端開視窗_指定型號與_pi_欄位不能一起送_pi_欄位也放行_斜線與冒號() {
    let both = build_launch_body(&model_req(json!({ "profile": "pi", "model": "m", "pi_provider": "openrouter", "pi_model": "meta/llama-3:free" }))).unwrap_err();
    assert!(both.contains("不能一起送"), "{both}");
    let pi = build_launch_body(&model_req(json!({ "profile": "pi", "pi_provider": "openrouter", "pi_model": "meta/llama-3:free" }))).unwrap();
    assert_eq!((pi["pi_provider"].as_str(), pi["pi_model"].as_str()), (Some("openrouter"), Some("meta/llama-3:free")));
    assert!(pi.get("model").is_none());
}

#[test]
fn 查詢進度的編號要是_uuid_最多_20_個() {
    let id = "11111111-1111-1111-1111-111111111111".to_string();
    assert_eq!(build_launchers_body(None).unwrap(), json!({}));
    assert_eq!(build_launchers_body(Some(&[id.clone()])).unwrap(), json!({ "ids": [id.clone()] }));
    assert!(build_launchers_body(Some(&["x".to_string()])).is_err());
    assert!(build_launchers_body(Some(&vec![id; 21])).is_err());
}

/// 從 ui/lib/partner/partner-ops.mjs 取出每一行 `export const XXX_OPS = [...]`（含 OPS）裡的操作名稱
fn ui_partner_ops() -> Vec<(String, Vec<String>)> {
    let src = include_str!("../../../ui/lib/partner/partner-ops.mjs");
    let mut out = Vec::new();
    for line in src.lines() {
        let Some(rest) = line.trim_start().strip_prefix("export const ") else { continue };
        let Some((ident, value)) = rest.split_once('=') else { continue };
        let ident = ident.trim();
        if !(ident == "OPS" || ident.ends_with("_OPS")) {
            continue;
        }
        let value = value.trim();
        let Some(inner) = value.strip_prefix('[').and_then(|v| v.split_once(']')).map(|(a, _)| a) else { continue };
        let ops: Vec<String> = inner.split(',').map(|s| s.trim().trim_matches('\'').trim_matches('"').to_string()).filter(|s| !s.is_empty()).collect();
        out.push((ident.to_string(), ops));
    }
    out
}

#[test]
fn 管理視窗_畫面上的每個操作送出前都認得() {
    let lists = ui_partner_ops();
    let all = lists.iter().find(|(n, _)| n == "OPS").map(|(_, o)| o.clone()).expect("partner-ops.mjs 要有 export const OPS");
    assert!(all.len() >= 8, "OPS 解析結果不對：{all:?}");
    let mut ui_set: Vec<&str> = all.iter().map(String::as_str).collect();
    ui_set.sort();
    let mut ours = PARTNER_OPS.to_vec();
    ours.sort();
    assert_eq!(ui_set, ours, "畫面 OPS 與 PARTNER_OPS 要同一份清單");
    for (list, ops) in &lists {
        for op in ops {
            assert!(PARTNER_OPS.contains(&op.as_str()), "{list} 的 {op} 不在 PARTNER_OPS");
            let r = build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": op }));
            if let Err(e) = &r {
                assert!(!e.contains("不認得這個操作"), "{list} 的 {op} 送出前被擋：{e}");
            }
        }
    }
}

#[test]
fn 管理視窗_請求只留該動作的欄位_格式擋在前面() {
    let base = |op: &str| json!({ "node": "H", "name": "小文", "op": op, "new_name": "新名-2", "model": "opus[1m]", "note": " 接著做 ", "command": "calc.exe" });
    assert_eq!(build_partner_op_body(&base("close")).unwrap(), json!({ "node": "H", "name": "小文", "op": "close" }));
    assert_eq!(build_partner_op_body(&base("info")).unwrap(), json!({ "node": "H", "name": "小文", "op": "info" }));
    assert_eq!(build_partner_op_body(&base("rename")).unwrap(), json!({ "node": "H", "name": "小文", "op": "rename", "new_name": "新名-2" }));
    assert_eq!(build_partner_op_body(&base("model")).unwrap(), json!({ "node": "H", "name": "小文", "op": "model", "model": "opus[1m]" }));
    assert_eq!(build_partner_op_body(&base("handover")).unwrap(), json!({ "node": "H", "name": "小文", "op": "handover", "note": "接著做" }));
    assert_eq!(build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": "resume", "session_id": "../x", "note": "n", "new_name": "x" })).unwrap(), json!({ "node": "H", "name": "小文", "op": "resume" }), "喚醒：session 由後台查，不收畫面傳的");
    assert_eq!(build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": "handover", "note": "  " })).unwrap(), json!({ "node": "H", "name": "小文", "op": "handover" }));
    assert_eq!(build_partner_op_body(&base("restart")).unwrap(), json!({ "node": "H", "name": "小文", "op": "restart" }), "重開：只帶 node／name／op");
    assert_eq!(build_partner_op_body(&base("remove")).unwrap(), json!({ "node": "H", "name": "小文", "op": "remove" }), "移除：只帶 node／name／op");
    let bad = [
        json!({ "node": "H;x", "name": "a", "op": "close" }), json!({ "node": "H", "name": "", "op": "close" }), json!({ "node": "H", "name": "a
b", "op": "close" }),
        json!({ "node": "H", "name": "a", "op": "kill" }), json!({ "node": "H", "name": "a", "op": "rename", "new_name": "-rf" }), json!({ "node": "H", "name": "a", "op": "rename" }),
        json!({ "node": "H", "name": "a", "op": "model", "model": "a b" }), json!({ "node": "H", "name": "a", "op": "model", "model": "x;y" }), json!({ "node": "H", "name": "a", "op": "model" }),
        json!({ "node": "H", "name": "a", "op": "model", "model": "m".repeat(61) }), json!({ "node": "H", "name": "a", "op": "handover", "note": "字".repeat(1001) }),
        json!({ "node": "H", "name": "a", "op": "handover", "note": 5 }), json!([1]),
    ];
    for b in bad {
        assert!(build_partner_op_body(&b).is_err(), "{b}");
    }
    assert!(valid_model_str("claude-opus-4-1[1m]") && valid_model_str(&"m".repeat(60)) && !valid_model_str("") && !valid_model_str("a b"));
    let id = "11111111-1111-1111-1111-111111111111".to_string();
    assert_eq!(build_partner_ops_body(&[id.clone()]).unwrap(), json!({ "ids": [id.clone()] }));
    assert!(build_partner_ops_body(&[]).is_err() && build_partner_ops_body(&["x".to_string()]).is_err() && build_partner_ops_body(&vec![id; 21]).is_err());
}

#[test]
fn 切換帳號_請求內容只有設備_廠商_email() {
    assert_eq!(build_acct_list_body("W-2_a").unwrap(), json!({ "node": "W-2_a" }));
    assert!(build_acct_list_body("").is_err() && build_acct_list_body("a b").is_err() && build_acct_list_body(&"x".repeat(33)).is_err());
    assert_eq!(build_acct_switch_body("W", " B@X.test ").unwrap(), json!({ "node": "W", "vendor": "claude", "email": "b@x.test" }));
    for bad in ["", "a", "a@", "@b", "a@b@c", "a b@c", "a/b@c", "../x@y", "a
@b"] {
        assert!(build_acct_switch_body("W", bad).is_err(), "{bad}");
    }
    assert!(build_acct_switch_body("W W", "a@b.c").is_err());
    let id = "11111111-1111-1111-1111-111111111111".to_string();
    assert_eq!((build_acct_status_body(&[id.clone()]).unwrap(), build_acct_cancel_body(&id).unwrap()), (json!({ "ids": [id.clone()] }), json!({ "id": id.clone() })));
    assert!(build_acct_status_body(&[]).is_err() && build_acct_status_body(&["x".to_string()]).is_err() && build_acct_cancel_body("x").is_err() && build_acct_cancel_body("").is_err() && build_acct_status_body(&vec![id; 21]).is_err());
}

#[test]
fn 終端請求決定_欄位檢查_拒絕不帶選項_雜湊要六十四位小寫十六進位() {
    let id = "11111111-2222-3333-4444-555555555555";
    let h = "a".repeat(64);
    assert_eq!(build_term_decide_body(id, "approve", Some(2), &h).unwrap(), json!({ "id": id, "decision": "approve", "hash": h, "choice_n": 2 }));
    assert_eq!(build_term_decide_body(id, "approve", None, &h).unwrap(), json!({ "id": id, "decision": "approve", "hash": h }));
    assert_eq!(build_term_decide_body(id, "deny", Some(2), &h).unwrap(), json!({ "id": id, "decision": "deny", "hash": h }), "拒絕不帶選項");
    assert!(build_term_decide_body("x", "approve", None, &h).is_err());
    assert!(build_term_decide_body(id, "yes", None, &h).is_err());
    assert!(build_term_decide_body(id, "approve", None, &"A".repeat(64)).is_err(), "大寫不收");
    assert!(build_term_decide_body(id, "approve", None, &"a".repeat(63)).is_err());
    assert!(build_term_decide_body(id, "approve", Some(100), &h).is_err() && build_term_decide_body(id, "approve", Some(-1), &h).is_err());
}

#[tokio::test]
async fn 切換帳號_沒有本人簽章不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    assert!(r.acct_list_signed("W", None).await.unwrap_err().contains("尚未登入"));
    assert!(r.acct_switch_signed("W", "b@x.test", Some("")).await.is_err(), "空憑證等於沒有");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.acct_list_signed("W", Some("usertoken-9")).await.unwrap();
    r.acct_switch_signed("W", "b@x.test", Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2);
    assert!(s.iter().all(|x| x.to_lowercase().contains("x-asn-user: bearer usertoken-9")), "{s:?}");
    assert!(s[0].contains("action=acct_list") && s[1].contains("action=acct_switch"));
}

#[tokio::test]
async fn 帳號列表_沒有本人簽章不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    assert!(r.acct_roster_signed(None).await.unwrap_err().contains("尚未登入"));
    assert!(r.acct_roster_signed(Some("")).await.is_err(), "空憑證等於沒有");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.acct_roster_signed(Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1);
    assert!(s[0].contains("action=acct_roster") && s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9"), "{s:?}");
}

#[cfg(desktop)]
#[tokio::test]
async fn 電腦版查啟動設定與帳號清單_有登入帶簽章_帳號清單沒登入不打後台() {
    // #380：成員角色的電腦不帶簽章，後台回 403；有登入就要帶。#500：帳號清單� 登入就不送（就地提示）；啟動設定沒登入照舊
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    crate::launch::relay_launchers(&r, None, Some("usertoken-9")).await.unwrap();
    crate::acct_remote::remote_list(&r, "W", Ok("usertoken-9".into())).await.unwrap();
    crate::launch::relay_launchers(&r, None, None).await.unwrap();
    assert!(crate::acct_remote::remote_list(&r, "W", Err(crate::auth_notice::SigningFail::NotSignedIn)).await.is_err());
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 3, "沒登入的帳號清單不打後台");
    assert!(s[0].contains("action=launchers") && s[1].contains("action=acct_list"));
    assert!(s[..2].iter().all(|x| x.to_lowercase().contains("x-asn-user: bearer usertoken-9")), "{s:?}");
    assert!(!s[2].to_lowercase().contains("x-asn-user"), "啟動設定沒登入照舊不帶簽章標頭：{s:?}");
}

#[cfg(desktop)]
#[tokio::test]
async fn 電腦版送切換帳號_有登入帶簽章_沒登入不打後台() {
    // 成員角色的電腦（例如 40家用）不帶簽章，後台回 403 forbidden；有登入就要帶。#500：沒登入就不送，就地提示
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    crate::acct_remote::remote_request(&r, "W", "b@x.test", "claude", Ok("usertoken-9".into())).await.unwrap();
    crate::acct_remote::remote_request(&r, "W", "b@x.test", "grok", Ok("usertoken-9".into())).await.unwrap();
    assert!(crate::acct_remote::remote_request(&r, "W", "b@x.test", "claude", Err(crate::auth_notice::SigningFail::NotSignedIn)).await.is_err());
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2, "沒登入不打後台");
    assert!(s.iter().all(|x| x.contains("action=acct_switch")), "{s:?}");
    assert!(s.iter().all(|x| x.to_lowercase().contains("x-asn-user: bearer usertoken-9")), "{s:?}");
}

#[cfg(desktop)]
#[tokio::test]
async fn 電腦版開新夥伴_有登入帶簽章_沒登入照舊不帶_失敗是白話() {
    // 成員角色的電腦（例如工作機）不帶簽章，後台回 403 forbidden；有登入就要帶，擁有者角色的電腦沒登入照舊
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "node": "H", "profile": "claude", "name": "夥伴-1", "cwd": "c" });
    crate::launch::relay_launch(&r, req.clone(), Some("usertoken-9"), &|_| {}).await.unwrap();
    crate::launch::relay_launch(&r, req.clone(), None, &|_| {}).await.unwrap();
    crate::launch::relay_launch(&r, req.clone(), Some(""), &|_| {}).await.unwrap();
    {
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 3);
        assert!(s.iter().all(|x| x.contains("action=launch")), "{s:?}");
        assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9"), "{s:?}");
        assert!(s[1..].iter().all(|x| !x.to_lowercase().contains("x-asn-user")), "沒登入或空憑證不帶簽章標頭：{s:?}");
    }
    // 後台不收（fake_server 非 200 一律回 not_found）：畫面拿到的是白話，不是「launch HTTP 404 not_found」
    let (url, _) = fake_server(404);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let logged = std::sync::Mutex::new(Vec::<String>::new());
    let e = crate::launch::relay_launch(&r, req, Some("usertoken-9"), &|l| logged.lock().unwrap().push(l)).await.unwrap_err();
    assert_eq!(e, "找不到那台電腦，它可能離線太久或已被移除");
    assert!(!e.contains("HTTP") && !e.contains("launch"), "{e}");
    // 原文留在 log：下次遇到不認得的錯誤還查得到；log 裡沒有金鑰與簽章
    let l = logged.lock().unwrap();
    assert_eq!(l.len(), 1);
    assert!(l[0].contains("launch HTTP 404 not_found") && l[0].contains("有帶本人簽章"), "{l:?}");
    assert!(!l[0].contains("secret-key") && !l[0].contains("usertoken-9"), "{l:?}");
}

#[tokio::test]
async fn 遠端開視窗_沒有本人簽章不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "node": "H", "profile": "claude", "name": "夥伴-1", "cwd": "c" });
    assert!(r.launch_signed(&req, None).await.unwrap_err().contains("尚未登入")); assert!(r.launch_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(r.launchers_signed(None, None).await.is_err());
    assert!(r.launch_cancel_signed("11111111-1111-1111-1111-111111111111", None).await.unwrap_err().contains("尚未登入")); assert!(r.launch_cancel_signed("x", Some("usertoken-9")).await.is_err(), "編號格式不對不打後台");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.launch_signed(&req, Some("usertoken-9")).await.unwrap(); r.launchers_signed(None, Some("usertoken-9")).await.unwrap();
    r.launch_cancel_signed("11111111-1111-1111-1111-111111111111", Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 3); assert!(s[2].contains("action=launch_cancel") && s[2].contains("11111111-1111-1111-1111-111111111111"), "{}", s[2]);
    assert!(s.iter().all(|q| q.to_lowercase().contains("x-asn-user: bearer usertoken-9") && q.to_lowercase().contains("x-relay-key: secret-key")));
    assert!(s[0].contains("action=launch ") || s[0].contains("action=launch\r") || s[0].contains("action=launch"), "{}", s[0]);
}

#[tokio::test]
async fn 管理視窗_沒有本人簽章不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "node": "H", "name": "小文", "op": "close" });
    let id = vec!["11111111-1111-1111-1111-111111111111".to_string()];
    assert!(r.partner_op_signed(&req, None).await.unwrap_err().contains("尚未登入"));
    assert!(r.partner_op_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(r.partner_ops_signed(&id, None).await.is_err());
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.partner_op_signed(&req, Some("usertoken-9")).await.unwrap();
    r.partner_ops_signed(&id, Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2);
    assert!(s.iter().all(|q| q.to_lowercase().contains("x-asn-user: bearer usertoken-9") && q.to_lowercase().contains("x-relay-key: secret-key")));
    assert!(s[0].contains("action=partner_op ") && s[1].contains("action=partner_ops "), "{} / {}", s[0], s[1]);
}

#[test]
fn 封存夥伴_請求內容只留該有的欄位_格式擋在前面() {
    let pid = "p_0123456789abcdef0123";
    assert_eq!(build_partner_archive_body(&json!({ "node": "H", "partner_id": pid, "name": "小文", "archived": true, "op": "kill" })).unwrap(), json!({ "node": "H", "archived": true, "partner_id": pid, "name": "小文" }));
    assert_eq!(build_partner_archive_body(&json!({ "node": "H", "name": "小文", "archived": false })).unwrap(), json!({ "node": "H", "archived": false, "name": "小文" }));
    assert_eq!(build_partner_archive_body(&json!({ "node": "H", "partner_id": "", "name": "小文", "archived": true })).unwrap(), json!({ "node": "H", "archived": true, "name": "小文" }));
    let bad = [
        json!({ "node": "H;x", "name": "a", "archived": true }), json!({ "node": "H", "archived": true }), json!({ "node": "H", "name": "", "archived": true }),
        json!({ "node": "H", "name": "a" }), json!({ "node": "H", "name": "a", "archived": "true" }), json!({ "node": "H", "partner_id": "p_xyz", "archived": true }),
        json!({ "node": "H", "name": "a\nb", "archived": true }), json!({ "node": "H", "name": "字".repeat(81), "archived": true }), json!([1]),
    ];
    for b in bad {
        assert!(build_partner_archive_body(&b).is_err(), "{b}");
    }
}

#[test]
fn 已讀同步_內容整理_壞格式在打後台前擋下() {
    assert_eq!(build_read_sync_body(&json!({})).unwrap(), json!({ "marks": [] }));
    assert_eq!(build_read_sync_body(&json!({ "marks": [{ "key": "p_0123456789abcdef0123", "at": 1700000000000u64, "x": 1 }] })).unwrap(), json!({ "marks": [{ "key": "p_0123456789abcdef0123", "at": 1700000000000u64 }] }));
    // 名單層級照舊整份回錯
    assert!(build_read_sync_body(&json!({ "marks": "x" })).is_err());
    let many: Vec<Value> = (0..101).map(|i| json!({ "key": format!("n:H/{i}"), "at": 5 })).collect();
    assert!(build_read_sync_body(&json!({ "marks": many })).is_err());
}

#[test]
fn 已讀同步_壞的那一筆只丟那一筆_其餘照送_原因代碼逐一() {
    let good = json!({ "key": "n:H/a", "at": 5 });
    let cases = [
        (json!(null), "not_object"), (json!("x"), "not_object"), (json!([1]), "not_object"),
        (json!({ "key": "ab", "at": 5 }), "bad_key"), (json!({ "key": "a\nb", "at": 5 }), "bad_key"), (json!({ "key": "a\u{7f}b", "at": 5 }), "bad_key"),
        (json!({ "key": "x".repeat(141), "at": 5 }), "bad_key"), (json!({ "key": 5, "at": 5 }), "bad_key"), (json!({ "at": 5 }), "bad_key"),
        (json!({ "key": "abc", "at": 0 }), "bad_at"), (json!({ "key": "abc", "at": -1 }), "bad_at"), (json!({ "key": "abc", "at": 1.5 }), "bad_at"),
        (json!({ "key": "abc", "at": "5" }), "bad_at"), (json!({ "key": "abc", "at": 4_102_444_800_001u64 }), "bad_at"), (json!({ "key": "abc" }), "bad_at"),
    ];
    for (bad, reason) in cases {
        let raw = json!({ "marks": [good.clone(), bad.clone(), { "key": "n:H/b", "at": 6 }] });
        let (kept, dropped) = split_read_sync_marks(&raw).unwrap();
        assert_eq!(kept, vec![good.clone(), json!({ "key": "n:H/b", "at": 6 })], "{bad}");
        assert_eq!(dropped, vec![reason], "{bad}");
        assert_eq!(build_read_sync_body(&raw).unwrap(), json!({ "marks": [good.clone(), { "key": "n:H/b", "at": 6 }] }), "{bad}");
    }
    // 全壞：送空陣列（後台只取回），不是 Err
    assert_eq!(build_read_sync_body(&json!({ "marks": [{ "key": "ab", "at": 5 }, null] })).unwrap(), json!({ "marks": [] }));
    let (_, d) = split_read_sync_marks(&json!({ "marks": [{ "key": "ab", "at": 5 }, null] })).unwrap();
    assert_eq!(d, vec!["bad_key", "not_object"]);
}

#[tokio::test]
async fn 已讀同步_沒有本人簽章不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "marks": [] });
    assert!(r.read_sync_signed(&req, None).await.unwrap_err().contains("尚未登入"));
    assert!(r.read_sync_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.read_sync_signed(&req, Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1);
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=read_sync"), "{}", s[0]);
}

#[test]
fn 群組讀寫_動作與內容只留必要欄位_格式擋在前面() {
    assert_eq!(build_room_read_action("r-1", None, 0, None, false).unwrap(), "room_read&room=r-1&since=0&limit=50");
    assert_eq!(build_room_read_action("r_1", Some("手機"), 7, Some(999), true).unwrap(), "room_read&room=r_1&since=7&limit=200&as_agent=%E6%89%8B%E6%A9%9F&mark=1");
    assert!(build_room_read_action("a&action=x", None, 0, None, false).is_err() && build_room_read_action("", None, 0, None, false).is_err());
    assert!(build_room_read_action("r", Some("a~b"), 0, None, false).is_err());
    let b = build_room_post_body(&json!({ "room": "r1", "body": "嗨", "from_agent": "手機", "as_owner": true, "command": "x" })).unwrap();
    assert_eq!(b, json!({ "room": "r1", "body": "嗨", "from_agent": "手機" }));
    assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "from_agent": "" })).unwrap(), json!({ "room": "r1", "body": "嗨" }));
    // 回覆：正整數才放行，其餘（0、負數、小數、字串）當沒有引用
    assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "reply_to": 12 })).unwrap(), json!({ "room": "r1", "body": "嗨", "reply_to": 12 }));
    for bad in [json!(0), json!(-3), json!(1.5), json!("7"), json!(null)] {
        assert_eq!(build_room_post_body(&json!({ "room": "r1", "body": "嗨", "reply_to": bad })).unwrap(), json!({ "room": "r1", "body": "嗨" }), "{bad}");
    }
    for bad in [json!({ "room": "r 1", "body": "嗨" }), json!({ "room": "r1", "body": "  " }), json!({ "room": "r1", "body": "字".repeat(20_001) }), json!({ "room": "r1", "body": "a", "from_agent": "x~y" }), json!({ "room": "r1", "body": "a", "from_agent": 5 }), json!([1])] {
        assert!(build_room_post_body(&bad).is_err(), "{bad}");
    }
}

#[tokio::test]
async fn 群組發言_沒有本人簽章不送出_有簽章帶標頭_讀取不帶簽章() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "room": "r1", "body": "嗨" });
    assert!(r.room_post_signed(&req, None).await.unwrap_err().contains("尚未登入"));
    assert!(r.room_post_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.room_post_signed(&req, Some("usertoken-9")).await.unwrap();
    r.room_read("r1", None, 3, Some(20), true).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2);
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=room_post"), "{}", s[0]);
    assert!(s[1].contains("action=room_read") && s[1].contains("since=3") && !s[1].to_lowercase().contains("x-asn-user"), "{}", s[1]);
}

#[test]
fn 群組動作_內容只留必要欄位_格式擋在前面() {
    let u = "0b9c8f3a-1111-4222-8333-444455556666";
    assert_eq!(build_group_body("group_create", &json!({ "name": " 財務群 ", "ai": ["T~財務", "T~財務", "T~報表"], "x": 1 })).unwrap(), json!({ "name": "財務群", "ai": ["T~財務", "T~報表"] }));
    assert_eq!(build_group_body("group_create", &json!({ "name": "空群" })).unwrap(), json!({ "name": "空群", "ai": [] }));
    assert_eq!(build_group_body("group_invite_create", &json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 40, "z": 1 })).unwrap(), json!({ "kind": "conversation", "node": "T", "agent": "財務", "seed": 40 }));
    assert_eq!(build_group_body("group_invite_create", &json!({ "kind": "room", "room": "g-1", "seed": 0, "node": "T" })).unwrap(), json!({ "kind": "room", "room": "g-1", "seed": 0 }));
    assert_eq!(build_group_body("group_invite_preview", &json!({ "code": "abcdefgh12345678" })).unwrap(), json!({ "code": "abcdefgh12345678" }));
    assert_eq!(build_group_body("group_confirm_decide", &json!({ "room": "g1", "id": u, "approve": false })).unwrap(), json!({ "room": "g1", "id": u, "approve": false }));
    assert_eq!(build_group_body("group_allow_others", &json!({ "room": "g1", "key": "T~財務", "allow": true })).unwrap(), json!({ "room": "g1", "key": "T~財務", "allow": true }));
    assert_eq!(build_group_body("group_leave", &json!({ "room": "g1", "p_user": "偷塞" })).unwrap(), json!({ "room": "g1" }));
    for (a, bad) in [
        ("group_create", json!({ "name": "  " })), ("group_create", json!({ "name": "字".repeat(61) })), ("group_create", json!({ "name": "a", "ai": ["沒有波浪"] })), ("group_create", json!({ "name": "a", "ai": ["~開頭"] })), ("group_create", json!({ "name": "a", "ai": "x" })),
        ("group_invite_create", json!({ "kind": "friend" })), ("group_invite_create", json!({ "kind": "room" })), ("group_invite_create", json!({ "kind": "conversation", "seed": 51 })), ("group_invite_create", json!({ "kind": "conversation", "seed": -1 })), ("group_invite_create", json!({ "kind": "conversation", "agent": "a~b" })),
        ("group_invite_revoke", json!({ "id": "不是編號" })), ("group_invite_accept", json!({ "code": "短" })), ("group_invite_accept", json!({ "code": "abcdefgh1234567/" })),
        ("group_upgrade", json!({ "extra": [] })), ("group_ai_add", json!({ "room": "g1", "keys": [] })), ("group_ai_remove", json!({ "room": "g1" })), ("group_allow_others", json!({ "room": "g1", "key": "T~a" })),
        ("group_confirm_decide", json!({ "room": "g1", "id": u })), ("group_confirm_decide", json!({ "room": "a&b", "id": u, "approve": true })), ("group_leave", json!({})), ("group_不存在", json!({})), ("group_leave", json!([1])),
    ] {
        assert!(build_group_body(a, &bad).is_err(), "{a} {bad}");
    }
}

#[tokio::test]
async fn 群組動作_沒有本人簽章不送出_有簽章帶標頭_列表與讀取有憑證才帶() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "name": "財務群" });
    assert!(r.group_signed("group_create", &req, None).await.unwrap_err().contains("尚未登入"));
    assert!(r.group_signed("group_create", &req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(r.group_signed("group_create", &json!({ "name": "" }), Some("t")).await.is_err(), "格式錯在打後台前擋下");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章或格式錯時完全沒有打後台");
    r.group_signed("group_create", &req, Some("usertoken-9")).await.unwrap();
    r.rooms_as(Some("usertoken-9")).await.unwrap();
    r.rooms_as(None).await.unwrap();
    r.room_read_as("r1", None, 3, Some(20), true, Some("usertoken-9")).await.unwrap();
    r.room_read_as("r1", None, 3, Some(20), true, None).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 5);
    let signed = |i: usize| s[i].to_lowercase().contains("x-asn-user: bearer usertoken-9");
    assert!(signed(0) && s[0].contains("action=group_create"), "{}", s[0]);
    assert!(signed(1) && s[1].contains("action=room_list"), "{}", s[1]);
    assert!(!signed(2), "沒憑證就不帶");
    assert!(signed(3) && s[3].contains("action=room_read"), "{}", s[3]);
    assert!(!signed(4));
}

#[tokio::test]
async fn 封存夥伴_沒有本人簽章不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "node": "H", "name": "小文", "archived": true });
    assert!(r.partner_archive_signed(&req, None).await.unwrap_err().contains("尚未登入"));
    assert!(r.partner_archive_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章時完全沒有打後台");
    r.partner_archive_signed(&req, Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1);
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=partner_archive"), "{}", s[0]);
}

#[test]
fn 視窗改名_舊名對現用名各送一次_沒有舊名就不送() {
    let v = |x: &[&str]| x.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert!(pending_window_renames(&v(&["n33ae0d87"])).is_empty());
    assert!(pending_window_renames(&[]).is_empty());
    assert_eq!(pending_window_renames(&v(&["asn-test-1", "n33ae0d87"])), vec![json!({ "from": "n33ae0d87", "to": "asn-test-1" })]);
    // A→B→C：A、B 都對 C
    assert_eq!(
        pending_window_renames(&v(&["C", "B", "A"])),
        vec![json!({ "from": "B", "to": "C" }), json!({ "from": "A", "to": "C" })]
    );
}

#[tokio::test]
async fn 視窗改名_送到window_rename動作_後台未部署靜默() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "k".into(), "H".into(), "n33ae0d87".into());
    r.sync_window_renames().await;
    assert!(seen.lock().unwrap().is_empty(), "沒改過名＝完全不打後台（舊行為）");
    r.set_old_names(vec![crate::names::OldName { name: "n33ae0d87".into(), t: crate::heartbeat::now_ms() }]);
    *r.window.lock().unwrap() = "asn-test-1".into();
    r.sync_window_renames().await;
    {
        let s = seen.lock().unwrap();
        assert_eq!(s.len(), 1);
        assert!(s[0].starts_with("POST /relay?action=window_rename"), "{}", s[0]);
        assert!(s[0].contains(r#""from":"n33ae0d87""#) && s[0].contains(r#""to":"asn-test-1""#), "{}", s[0]);
    }
    let (url404, seen404) = fake_server(404);
    let r2 = Relay::new(url404, "k".into(), "H".into(), "新".into());
    let now = crate::heartbeat::now_ms();
    r2.set_old_names(vec![crate::names::OldName { name: "舊1".into(), t: now }, crate::names::OldName { name: "舊2".into(), t: now - 1 }]);
    r2.sync_window_renames().await;
    assert_eq!(seen404.lock().unwrap().len(), 1, "後台不認得就停，不再試下一個");
}

#[test]
fn 設備名同步_內容只有視窗名_後台未部署靜默() {
    assert_eq!(build_set_name_body("小希"), json!({ "name": "小希" }));
    assert!(set_name_unsupported("set_name HTTP 404 not_found"));
    assert!(set_name_unsupported("set_name HTTP 400 bad_request"));
    assert!(!set_name_unsupported("set_name HTTP 500 internal"));
    assert!(!set_name_unsupported("set_name 連線失敗：timeout"));
}

#[test]
fn 夥伴編號同步_只有_404_算後台不支援_400_不算() {
    assert!(partner_sync_unsupported("partner_sync HTTP 404 not_found"));
    assert!(!partner_sync_unsupported("partner_sync HTTP 400 bad_request"));
    assert!(!partner_sync_unsupported("partner_sync HTTP 500 internal"));
    assert!(!partner_sync_unsupported("partner_sync 連線失敗：timeout"));
}

#[test]
fn 在線回報_內容欄位_狀態白名單_個人訊息清理() {
    let mut busy = json!({ "window_name": "H-ASN", "version": "0.1.13", "status": "busy" });
    let mut away = json!({ "window_name": "H-ASN", "version": "0.1.13", "status": "away", "psm": "聽歌中" });
    // 這台設備的平台（#652）：認得出就帶，其他欄位不變
    if let Some(p) = platform_name() {
        busy["platform"] = json!(p);
        away["platform"] = json!(p);
    }
    assert_eq!(build_presence_body("H-ASN", "0.1.13", "busy", ""), busy);
    assert_eq!(build_presence_body("H-ASN", "0.1.13", "away", "  聽歌\u{7}中  "), away);
    // 不認得的狀態當線上；offline 照送（後端刪列）
    assert_eq!(normalize_presence_status("hacked"), "online");
    assert_eq!(normalize_presence_status("offline"), "offline");
    // 個人訊息最多 80 字
    assert_eq!(clean_presence_psm(&"字".repeat(100)).chars().count(), PRESENCE_PSM_MAX);
    // 請求內容裡沒有節點欄位（節點由後端依金鑰決定）
    assert!(build_presence_body("w", "1.2.3", "online", "x").get("node").is_none());
}

/// #1281：手機版的在線回報帶 foreground（true／false）；電腦版不帶。狀態有變就叫醒回報迴圈，沒變不叫
#[test]
fn 在線回報帶前景旗標_只有手機版帶() {
    assert_eq!(build_presence_body_fg("w", "1.2.3", "online", "", Some(true)).get("foreground"), Some(&json!(true)));
    assert_eq!(build_presence_body_fg("w", "1.2.3", "online", "", Some(false)).get("foreground"), Some(&json!(false)));
    assert!(build_presence_body_fg("w", "1.2.3", "online", "", None).get("foreground").is_none());
    assert!(build_presence_body("w", "1.2.3", "online", "").get("foreground").is_none(), "舊寫法（電腦版、離線回報）不帶");
    let desktop = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into());
    let phone = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into()).with_foreground_report();
    if !cfg!(target_os = "android") {
        assert_eq!(desktop.presence_foreground(), None, "電腦版不帶");
    }
    assert_eq!(phone.presence_foreground_at(1_000_000), Some(false), "預設在背景：推播喚醒的那一筆不算前景");
    phone.set_foreground_at(true, 1_000_000);
    assert_eq!(phone.presence_foreground_at(1_000_000), Some(true));
    phone.set_foreground_at(false, 1_000_001);
    assert_eq!(phone.presence_foreground_at(1_000_001), Some(false));
}

/// 前景告知有有效期限：TTL 內報前景、超過報背景、false 立即背景、續命會延長
#[test]
fn 前景告知過期就當背景_續命延長_false立即清掉() {
    let r = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into()).with_foreground_report();
    let t0 = 5_000_000u64;
    r.set_foreground_at(true, t0);
    assert_eq!(r.presence_foreground_at(t0 + FG_TTL_MS), Some(true), "TTL 內（含邊界）報前景");
    assert_eq!(r.presence_foreground_at(t0 + FG_TTL_MS + 1), Some(false), "超過 TTL（false 的告知遺失）報背景");
    // 續命：在過期前再告知一次，期限從新時間起算
    r.set_foreground_at(true, t0 + 30_000);
    assert_eq!(r.presence_foreground_at(t0 + 30_000 + FG_TTL_MS), Some(true), "續命後延長");
    assert_eq!(r.presence_foreground_at(t0 + 30_000 + FG_TTL_MS + 1), Some(false));
    // false 立即清掉，不必等 TTL
    r.set_foreground_at(true, t0 + 100_000);
    r.set_foreground_at(false, t0 + 100_001);
    assert_eq!(r.presence_foreground_at(t0 + 100_002), Some(false));
    // 過期後再收到 true 又是前景
    r.set_foreground_at(true, t0 + 1_000_000);
    assert_eq!(r.presence_foreground_at(t0 + 1_000_000), Some(true));
    // 時鐘倒退（now 小於記下的時間）不會溢位、當作剛告知
    assert_eq!(r.presence_foreground_at(t0), Some(true));
}

#[tokio::test]
async fn 前景狀態改變才叫醒在線回報迴圈() {
    let r = Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "n".into(), "w".into()).with_foreground_report();
    async fn woke(r: &Relay) -> bool {
        tokio::time::timeout(Duration::from_millis(50), r.presence_wake.notified()).await.is_ok()
    }
    r.set_foreground(false);
    assert!(!woke(&r).await, "沒變（預設就是背景）不叫醒");
    r.set_foreground(true);
    assert!(woke(&r).await, "進前景立刻叫醒");
    r.set_foreground(true);
    assert!(!woke(&r).await, "重複告知不叫醒");
    r.set_foreground(false);
    assert!(woke(&r).await, "進背景立刻叫醒");
}

/// 後台 relay.nodes.platform 只收固定幾個值；這台跑的作業系統要對得上（安卓版 target_os = android → "android"）
#[test]
fn 在線回報帶平台_只用後台認得的值() {
    let allowed = ["windows", "macos", "linux", "android", "ios"];
    let p = platform_name();
    assert!(p.map_or(true, |v| allowed.contains(&v)), "{p:?}");
    #[cfg(windows)]
    assert_eq!(p, Some("windows"));
    #[cfg(target_os = "android")]
    assert_eq!(p, Some("android"));
    let body = build_presence_body("w", "1.2.3", "online", "");
    assert_eq!(body.get("platform").and_then(Value::as_str), p);
}

/// 本機假後端：每個連線回一個固定狀態碼，並記下請求（只連 127.0.0.1）
pub(crate) fn fake_server(code: u16) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
    fake_server_with(code, r#"{"ok":true}"#)
}
pub(crate) fn fake_server_with(code: u16, ok_body: &'static str) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let seen = std::sync::Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = vec![0u8; 8192];
            let n = c.read(&mut buf).unwrap_or(0);
            s2.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).to_string());
            let body = if code == 200 { ok_body } else { r#"{"error":"not_found"}"# };
            let _ = write!(c, "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    (url, seen)
}

#[tokio::test]
async fn 在線回報_正在聽的歌_關著送自己的個人訊息_開了只送歌名加歌手() {
    use crate::nowplaying::{MediaSource, Track};
    struct Fake;
    impl MediaSource for Fake {
        fn playing(&self) -> Option<Track> {
            Some(Track { title: "夜曲".into(), artist: "周杰倫".into() })
        }
    }
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    r.set_presence("online", "寫程式");
    r.now_playing.tick(&Fake); // 開關預設關：不讀、沒值
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    r.now_playing.set_enabled(true);
    r.now_playing.tick(&Fake);
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    r.now_playing.set_enabled(false);
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    let s = seen.lock().unwrap();
    assert!(s[0].contains(r#""psm":"寫程式""#) && !s[0].contains("正在聽") && !s[0].contains("夜曲"), "關著不送歌");
    assert!(s[1].contains(r#""psm":"♪ 正在聽：夜曲 - 周杰倫""#), "{}", s[1]);
    assert!(s[2].contains(r#""psm":"寫程式""#) && !s[2].contains("夜曲"), "關掉立刻恢復");
    drop(s);
    let v = build_presence_body("H-ASN", "0.1.13", "online", &crate::nowplaying::compose_psm("", "夜曲 - 周杰倫"));
    let mut keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    keys.retain(|k| k != "platform"); // 平台是這台設備自己的作業系統（#652），不是播放資訊
    assert_eq!(keys, ["psm", "status", "version", "window_name"], "沒有多餘欄位（無專輯圖、應用程式、進度）");
}

#[tokio::test]
async fn 在線回報_404_不永久停_關閉照樣回報離線() {
    let (url, seen) = fake_server(404);
    let r = std::sync::Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    r.report_offline_blocking("0.1.13"); // 它自己開執行緒跑，直接呼叫即可
    assert!(seen.lock().unwrap()[1].contains(r#""status":"offline""#));
}

#[tokio::test]
async fn 在線回報_成功會繼續_請求帶金鑰標頭與內容_關閉只送一次離線() {
    let (url, seen) = fake_server(200);
    let r = std::sync::Arc::new(Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into()));
    r.set_presence("busy", "寫程式");
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    {
        let s = seen.lock().unwrap();
        assert!(s[0].starts_with("POST /relay?action=asn_presence"));
        assert!(s[0].to_lowercase().contains("x-relay-key: secret-key"));
        assert!(s[0].contains(r#""status":"busy""#) && s[0].contains(r#""version":"0.1.13""#) && s[0].contains(r#""psm":"寫程式""#));
    }
    let r2 = r.clone();
    tokio::task::spawn_blocking(move || {
        r2.report_offline_blocking("0.1.13");
        r2.report_offline_blocking("0.1.13");
    })
    .await
    .unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2, "離線只送一次");
    assert!(s[1].contains(r#""status":"offline""#));
    drop(s);
    assert!(!r.report_presence("0.1.13", Duration::from_secs(5)).await, "送過離線後迴圈不再回報");
}

#[tokio::test]
async fn 遠端更新_回應帶旗標才記下_只取一次_結果帶金鑰標頭() {
    let (url, _seen) = fake_server(200);
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    assert!(!r.take_update_request(), "回應沒旗標就不更新");
    let (url, _seen) = fake_server_with(200, r#"{"ok":true,"update_requested":true}"#);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    assert!(r.take_update_request());
    assert!(!r.take_update_request(), "旗標只取一次，不會重複啟動更新");
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    r.report_update_result(false, "下載失敗\n請重試").await;
    let s = seen.lock().unwrap();
    assert!(s[0].starts_with("POST /relay?action=asn_update_result"));
    assert!(s[0].to_lowercase().contains("x-relay-key: secret-key"));
    assert!(s[0].contains(r#""ok":false"#) && s[0].contains("下載失敗") && !s[0].contains("\\n"));
}

#[test]
fn 手機要求_種類與裝置碼型的內容_缺一個欄位就整組不帶_太長的不收() {
    let base = json!({ "setup_requested": true, "setup_requested_by": "u" });
    assert_eq!(setup_ask_of(&json!({ "ok": true })), None);
    assert_eq!(setup_ask_of(&base).unwrap().kind, "claude");
    assert_eq!(setup_ask_of(&base).unwrap().mode, "install", "沒帶模式＝install");
    let mut relogin = base.clone();
    relogin["setup_mode"] = json!("relogin");
    assert_eq!(setup_ask_of(&relogin).unwrap().mode, "relogin");
    relogin["setup_mode"] = json!("x".repeat(40));
    assert_eq!(setup_ask_of(&relogin).unwrap().mode.len(), 16, "太長的截斷，本機會拒絕不認得的模式");
    relogin["setup_mode"] = json!(5);
    assert_eq!(setup_ask_of(&relogin).unwrap().mode, "", "不是字串＝不認得，本機會拒絕");
    let full = json!({ "setup_requested": true, "setup_requested_by": "u", "setup_kind": "codex", "setup_rid": "R", "setup_payload": "{}", "setup_sig": "S", "setup_p_node": "PH", "setup_p_sign_pub": "K" });
    let a = setup_ask_of(&full).unwrap();
    assert_eq!(a.kind, "codex");
    assert_eq!(a.device, Some(DeviceAsk { rid: "R".into(), payload: "{}".into(), sig: "S".into(), p_node: "PH".into(), p_sign_pub: Some("K".into()), p_signed: false }));
    let mut miss = full.clone();
    miss.as_object_mut().unwrap().remove("setup_sig");
    assert_eq!(setup_ask_of(&miss).unwrap().device, None, "缺簽章就不帶，本機會拒絕");
    let mut long = full.clone();
    long["setup_payload"] = json!("x".repeat(1025));
    assert_eq!(setup_ask_of(&long).unwrap().device, None);
    let mut no_pub = full.clone();
    no_pub["setup_p_sign_pub"] = Value::Null;
    assert_eq!(setup_ask_of(&no_pub).unwrap().device.unwrap().p_sign_pub, None);
}

#[tokio::test]
async fn 裝置碼密文放回_只用節點金鑰_404_當成結束() {
    let s = crate::device_relay::Sealed { t_eph_pub: "T".into(), cipher: "C".into(), t_sig: "G".into(), code_exp: 1 };
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    assert_eq!(r.setup_code_put("RID", &s).await, Ok(()));
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /relay?action=asn_setup_code_put") && req.to_lowercase().contains("x-relay-key: secret-key") && !req.to_lowercase().contains("x-asn-user"));
    assert!(req.contains(r#""rid":"RID""#) && req.contains(r#""cipher":"C""#) && req.contains(r#""t_sig":"G""#) && req.contains(r#""t_eph_pub":"T""#));
    let (url, _) = fake_server(404);
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    assert_eq!(r.setup_code_put("RID", &s).await, Err(CodePutErr::Gone));
    let (url, _) = fake_server(500);
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    assert!(matches!(r.setup_code_put("RID", &s).await, Err(CodePutErr::Other(_))));
}

#[tokio::test]
async fn 手機要求安裝並登入_旗標只取一次_帶送出者_結果回報只用節點金鑰() {
    let (url, _seen) = fake_server(200);
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    assert!(r.report_presence("0.2.2", Duration::from_secs(5)).await);
    assert_eq!(r.take_setup_request(), None, "回應沒旗標就沒有請求");
    let (url, _seen) = fake_server_with(200, r#"{"ok":true,"setup_requested":true,"setup_requested_by":"11111111-1111-1111-1111-111111111111"}"#);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    assert!(r.report_presence("0.2.2", Duration::from_secs(5)).await);
    assert_eq!(r.take_setup_request(), Some(SetupAsk { by: "11111111-1111-1111-1111-111111111111".into(), kind: "claude".into(), device: None, mode: "install".into() }), "舊後台沒帶種類＝claude、沒帶模式＝install");
    assert_eq!(r.take_setup_request(), None, "只取一次，不會重複啟動");
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    r.report_setup_result(false, "原因\n兩行", Some("換過\n的")).await;
    let s = seen.lock().unwrap();
    assert!(s[0].starts_with("POST /relay?action=asn_setup_result"));
    assert!(s[0].to_lowercase().contains("x-relay-key: secret-key") && !s[0].to_lowercase().contains("x-asn-user"), "回報只用節點金鑰");
    assert!(s[0].contains(r#""ok":false"#) && s[0].contains("原因兩行") && s[0].contains("換過的") && !s[0].contains("\\n"));
}

fn send_payload() -> Value {
    json!({ "to_node": "W", "to_agent": "小職", "body": "安裝吧", "expects_reply": true })
}

#[tokio::test]
async fn 本人簽章_視窗寄信帶憑證標頭_沒憑證和原本完全一樣() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    r.send_signed(&send_payload(), Some("USERTOKEN-123")).await.unwrap();
    r.send_signed(&send_payload(), None).await.unwrap();
    r.send_signed(&send_payload(), Some("")).await.unwrap();
    let s = seen.lock().unwrap();
    let low = s[0].to_lowercase();
    assert!(low.contains("x-asn-user: bearer usertoken-123") && low.contains("x-relay-key: secret-key"), "{low}");
    assert!(!s[1].to_lowercase().contains("x-asn-user"), "沒憑證不帶標頭（登入過期也要能寄）");
    assert!(!s[2].to_lowercase().contains("x-asn-user"), "空憑證等於沒有");
    assert!(!s[0].contains("USERTOKEN") || s[0].contains("x-asn-user"), "憑證只出現在簽章標頭");
}

#[tokio::test]
async fn 本人簽章_一般寄信路徑send與api不帶憑證() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    r.send(&send_payload()).await.unwrap();
    r.api("send", Some(json!({ "to_node": "W", "body": "x", "expects_reply": false }))).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2);
    assert!(s.iter().all(|q| !q.to_lowercase().contains("x-asn-user")));
}

fn person_payload() -> Value {
    json!({ "to_node": "W", "to_agent": "小職", "body": "安裝吧", "expects_reply": true, "person": true })
}

#[test]
fn 以人寄出_只有明說person才送as_person_欄位只此一個() {
    let b = build_send_body(&person_payload(), "H-ASN").unwrap();
    assert_eq!(b["as_person"], true);
    assert!(b.get("person").is_none(), "前端的 person 欄位不原樣送出");
    let none = build_send_body(&send_payload(), "H-ASN").unwrap();
    assert!(none.get("as_person").is_none(), "沒說就不送（舊行為）");
    let mut p = person_payload();
    p["person"] = json!("yes");
    assert!(build_send_body(&p, "H-ASN").unwrap().get("as_person").is_none(), "只認布林 true");
    // 震動也可以以人寄出
    let nudge = build_send_body(&json!({"to_node":"W","nudge":true,"expects_reply":false,"person":true}), "H-ASN").unwrap();
    assert_eq!(nudge["as_person"], true);
}

#[tokio::test]
async fn 以人寄出_沒有登入憑證就拿掉as_person_有憑證才送() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    r.send_signed(&person_payload(), Some("USERTOKEN-123")).await.unwrap();
    r.send_signed(&person_payload(), None).await.unwrap();
    r.send_signed(&person_payload(), Some("")).await.unwrap();
    r.send(&person_payload()).await.unwrap();
    let s = seen.lock().unwrap();
    assert!(s[0].contains(r#""as_person":true"#), "有憑證：送");
    for (i, q) in s.iter().enumerate().skip(1) {
        assert!(!q.contains("as_person"), "第 {i} 個請求不該帶 as_person：{q}");
    }
}

#[test]
fn 往來記錄請求_只送夥伴與筆數_不送使用者() {
    assert_eq!(build_history_body("M", "小文", None).unwrap(), json!({ "node": "M", "agent": "小文" }));
    assert_eq!(build_history_body("M", "", Some(9999)).unwrap(), json!({ "node": "M", "limit": 200 }));
    assert_eq!(build_history_body("M", "", Some(0)).unwrap()["limit"], 1);
    assert!(build_history_body("a/b", "x", None).is_err());
    assert!(build_history_body("M", "a\nb", None).is_err());
    assert!(build_history_body("M", &"字".repeat(101), None).is_err());
}

#[tokio::test]
async fn 往來記錄_一定要憑證_沒憑證不打後台_有憑證帶簽章標頭() {
    let (url, seen) = fake_server_with(200, r#"{"messages":[]}"#);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    assert!(r.chat_history("M", "小文", None, None, None, None).await.is_err());
    assert!(r.chat_history("M", "小文", None, None, None, Some("")).await.is_err());
    assert_eq!(seen.lock().unwrap().len(), 0, "沒憑證不送出任何請求");
    let v = r.chat_history("M", "小文", Some("p_0123456789abcdef0123"), None, None, Some("USERTOKEN-123")).await.unwrap();
    assert_eq!(v, json!({ "messages": [] }));
    let s = seen.lock().unwrap();
    let low = s[0].to_lowercase();
    assert!(s[0].starts_with("POST /relay?action=chat_history"));
    assert!(low.contains("x-asn-user: bearer usertoken-123") && low.contains("x-relay-key: secret-key"), "{low}");
    assert!(s[0].contains(r#""node":"M""#) && s[0].contains("小文"));
    assert!(s[0].contains(r#""partner_id":"p_0123456789abcdef0123""#), "夥伴 ID 一併送出：{}", s[0]);
}

#[test]
fn 往來記錄請求_夥伴_id_格式不對就不送() {
    let b = build_history_body("M", "小文", None).unwrap();
    assert_eq!(with_partner_id(b.clone(), Some("p_0123456789abcdef0123"))["partner_id"], "p_0123456789abcdef0123");
    assert_eq!(with_partner_id(b.clone(), Some("p_XYZ")), b);
    assert_eq!(with_partner_id(b.clone(), None), b);
}

#[test]
fn 往來記錄請求_早於時間與筆數_格式對才送_沒帶就和從前一樣() {
    let b = build_history_body("M", "小文", None).unwrap();
    let t = "2026-10-23T01:02:03.456Z";
    assert_eq!(with_before(b.clone(), Some(t))["before"], t);
    assert_eq!(with_before(b.clone(), Some("2026-10-23T09:02:03+08:00"))["before"], "2026-10-23T09:02:03+08:00");
    for bad in ["", "昨天", "yesterday", "2026-10-23", "2026-10-23T01:02:03Z; drop table", &"2".repeat(41)] {
        assert_eq!(with_before(b.clone(), Some(bad)), b, "{bad}");
    }
    assert_eq!(with_before(b.clone(), None), b, "沒帶就一個鍵都不多");
    assert_eq!(build_history_body("M", "小文", Some(50)).unwrap()["limit"], 50);
}

#[tokio::test]
async fn 往來記錄_早於時間與筆數有轉送到請求本文() {
    let (url, seen) = fake_server_with(200, r#"{"messages":[]}"#);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    r.chat_history("M", "小文", None, Some("2026-10-23T01:02:03.456Z"), Some(50), Some("USERTOKEN-123")).await.unwrap();
    r.chat_history("M", "小文", None, None, None, Some("USERTOKEN-123")).await.unwrap();
    let s = seen.lock().unwrap();
    assert!(s[0].contains(r#""before":"2026-10-23T01:02:03.456Z""#) && s[0].contains(r#""limit":50"#), "{}", s[0]);
    assert!(!s[1].contains("before") && !s[1].contains("limit"), "沒帶就不送：{}", s[1]);
}

#[test]
fn 接班請求內容_格式檢查() {
    let id = "p_0123456789abcdef0123";
    assert_eq!(build_succeed_body(id, "M", "小文").unwrap(), json!({ "predecessor": id, "node": "M", "name": "小文" }));
    assert!(build_succeed_body("p_x", "M", "小文").is_err());
    assert!(build_succeed_body(id, "a/b", "小文").is_err());
    assert!(build_succeed_body(id, "M", "").is_err());
    assert!(build_succeed_body(id, "M", "a\nb").is_err());
}

#[tokio::test]
async fn 指定接班與夥伴清單_一定要憑證_沒憑證不打後台_有憑證帶簽章標頭() {
    let (url, seen) = fake_server_with(200, r#"{"ok":true}"#);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    let id = "p_0123456789abcdef0123";
    assert!(r.partner_succeed(id, "M", "小文", None).await.is_err());
    assert!(r.partner_succeed(id, "M", "小文", Some("")).await.is_err());
    assert!(r.partner_list(None).await.is_err());
    assert_eq!(seen.lock().unwrap().len(), 0, "沒憑證不送出任何請求");
    r.partner_succeed(id, "M", "小文", Some("USERTOKEN-123")).await.unwrap();
    r.partner_list(Some("USERTOKEN-123")).await.unwrap();
    let s = seen.lock().unwrap();
    assert!(s[0].starts_with("POST /relay?action=partner_succeed") && s[1].starts_with("POST /relay?action=partner_list"));
    for q in s.iter() {
        assert!(q.to_lowercase().contains("x-asn-user: bearer usertoken-123"), "{q}");
    }
    assert!(s[0].contains(id) && s[0].contains(r#""name":"小文""#));
}

/// 守門：登入憑證只在 ASN 視窗的寄信指令（lib.rs）用；asn-cli、內建橋、機器橋相關程式碼一個字都不准碰。
/// 拿掉這個測試守的東西（例如讓 cli 呼叫 api_signed）會讓它變紅。
#[test]
fn 守門_cli與橋的原始碼不碰登入憑證() {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().map_or(false, |x| x == "rs") {
                out.push(p);
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = vec![];
    for d in ["cli", "bin", "bridge"] {
        walk(&root.join(d), &mut files);
    }
    assert!(files.len() >= 10, "掃到的檔案太少，路徑可能變了：{}", files.len());
    // 標記字串用拆開的寫法，免得這個測試檔自己（不在掃描範圍，但以防日後搬動）命中
    let banned = [["api", "_signed"].concat(), ["send", "_signed"].concat(), ["signing", "_token"].concat(), ["SIGN", "_HEADER"].concat(), ["x-asn", "-user"].concat(), ["Auth", "State"].concat(), ["access", "_token"].concat(), ["as", "_person"].concat(), ["chat", "_history"].concat(), ["partner", "_succeed"].concat(), ["partner", "_list"].concat()];
    for f in &files {
        let t = std::fs::read_to_string(f).unwrap();
        for b in &banned {
            assert!(!t.contains(b.as_str()), "{} 不該出現 {b}（登入憑證不能交給 AI 能呼叫的路徑）", f.display());
        }
    }
}

#[test]
fn 關閉時後台連不上不擋關閉() {
    // 連線埠沒人聽：很快失敗，report_offline_blocking 照常返回。0 號埠一定連不上（不用「先綁再放掉」的埠，#994）
    let url = "http://127.0.0.1:0/relay".to_string();
    let r = std::sync::Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
    let t = std::time::Instant::now();
    r.report_offline_blocking("0.1.13");
    assert!(t.elapsed() < Duration::from_secs(5));
}

#[test]
fn 編碼和_encodeuricomponent_一致() {
    assert_eq!(encode_component("H-ASN"), "H-ASN");
    assert_eq!(encode_component("家 用/x"), "%E5%AE%B6%20%E7%94%A8%2Fx");
    assert_eq!(encode_component("a(b)*'!~._-"), "a(b)*'!~._-");
}

#[test]
fn 寄信欄位_from_agent_由程式決定_前端不能自填() {
    let p = json!({"to_node":"W","to_agent":"W-政策","body":"  嗨  \n","reply_to":"","from_agent":"偽造","expects_reply":true,"extra":1});
    let b = build_send_body(&p, "H-ASN").unwrap();
    assert_eq!(b, json!({"to_node":"W","to_agent":"W-政策","body":"  嗨","from_agent":"H-ASN","expects_reply":true}));
}

#[test]
fn 寄信_語音旗標只認布林true_震動不帶() {
    let base = json!({"to_node":"W","body":"嗨","expects_reply":true});
    let with = |v: Value| { let mut p = base.clone(); p["voice"] = v; build_send_body(&p, "H-ASN").unwrap() };
    assert_eq!(with(json!(true))["voice"], true);
    for bad in [json!(false), json!("true"), json!(1), json!(null)] {
        assert!(with(bad.clone()).get("voice").is_none(), "{bad}");
    }
    assert!(build_send_body(&base, "H-ASN").unwrap().get("voice").is_none(), "沒說就不帶");
    let n = build_send_body(&json!({"to_node":"W","nudge":true,"expects_reply":false,"voice":true}), "H-ASN").unwrap();
    assert!(n.get("voice").is_none(), "震動不帶語音旗標");
    // 沒有登入憑證時 voice 照送（它只是提醒收信端的標記，不是身分）；as_person 才會被拿掉
    let mut p = base.clone(); p["voice"] = json!(true); p["person"] = json!(true);
    let b = without_person(build_send_body(&p, "H-ASN").unwrap());
    assert_eq!(b["voice"], true);
    assert!(b.get("as_person").is_none());
}

#[test]
fn 寄信_震動與回信() {
    // 震動：前端只帶 nudge:true（帶了 body 也不理），內文由 Rust 用視窗名組成
    let b = build_send_body(&json!({"to_node":"W","nudge":true,"body":"偽造","expects_reply":false}), "H-ASN").unwrap();
    assert_eq!(b["expects_reply"], false);
    assert_eq!(b["body"], format!("（H-ASN 傳送了一個震動）\n{NUDGE_HINT}"));
    assert_eq!(b["from_agent"], "H-ASN");
    assert!(b.get("nudge").is_none(), "nudge 欄位不送給後端");
    assert!(build_send_body(&json!({"to_node":"W","nudge":true,"expects_reply":true}), "H-ASN").is_err());
    assert!(b.get("to_agent").is_none() && b.get("reply_to").is_none());
    let r = build_send_body(&json!({"to_node":"W","body":"x","expects_reply":true,"reply_to":"00000000-0000-0000-0000-000000000001"}), "H-ASN").unwrap();
    assert_eq!(r["reply_to"], "00000000-0000-0000-0000-000000000001");
}

#[test]
fn 寄信_缺_expects_reply_空內文_超長_壞節點都拒絕() {
    let w = "H-ASN";
    assert!(build_send_body(&json!({"to_node":"W","body":"x"}), w).is_err());
    assert!(build_send_body(&json!({"to_node":"W","body":"  ","expects_reply":true}), w).is_err());
    assert!(build_send_body(&json!({"to_node":"W/../x","body":"x","expects_reply":true}), w).is_err());
    assert!(build_send_body(&json!({"to_node":"W","body":"字".repeat(MAX_BODY + 1),"expects_reply":true}), w).is_err());
    assert!(build_send_body(&json!({"to_node":"W","body":"字".repeat(MAX_BODY),"expects_reply":true}), w).is_ok());
    assert!(build_send_body(&json!("x"), w).is_err());
}

#[test]
fn ack_只收_uuid() {
    let ok = "00000000-0000-0000-0000-000000000001".to_string();
    assert!(build_ack_body(&[ok.clone()]).is_ok());
    assert!(build_ack_body(&["nope".to_string()]).is_err());
    assert!(build_ack_body(&vec![ok; 101]).is_err());
}

#[test]
fn sent_status_只收_uuid_最多五十個() {
    let ok = "00000000-0000-0000-0000-000000000001".to_string();
    assert!(build_sent_status_body(&[ok.clone()]).is_ok());
    assert!(build_sent_status_body(&["nope".to_string()]).is_err());
    assert!(build_sent_status_body(&vec![ok; 51]).is_err());
}

// ---- #1778：5xx 記回應內容、唯讀動作閘道暫時失敗時退避重試 ----

/// 假後端：第 n 個連線回 plan[n]（超過就用最後一個）（狀態碼, 內容）；回傳連線數
fn plan_server(plan: Vec<(u16, String)>) -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let h2 = hits.clone();
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let n = h2.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 8192];
            let _ = std::io::Read::read(&mut c, &mut buf);
            let (st, body) = plan.get(n).or(plan.last()).cloned().unwrap();
            let _ = std::io::Write::write_all(&mut c, format!("HTTP/1.1 {st} X
content-type: application/json
content-length: {}
connection: close

{body}", body.len()).as_bytes());
        }
    });
    (port, hits)
}
static FAST_GW: [u64; 3] = [5, 5, 5];
fn relay_gw(port: u16) -> Relay {
    Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into()).with_gateway_retry(&FAST_GW)
}

#[test]
fn t1778_回應內容只留前200個字元_中文不切壞() {
    let zh = "字".repeat(500);
    let e = body_excerpt(&zh);
    assert_eq!(e.chars().count(), 200);
    assert!(e.chars().all(|c| c == '字'), "不能有切壞的字元");
    let json = r#"{"code":"WORKER_LIMIT","message":"Function exceeded resource limit"}"#;
    assert!(body_excerpt(json).contains("WORKER_LIMIT"));
    // 長得像權杖的長字串被遮掉
    let tok = "a".repeat(40);
    assert!(!body_excerpt(&format!("x {tok} y")).contains(&tok));
    assert!(server_error_line("inbox", 503, 2, json).contains("HTTP 503（第 2 次）"));
}

#[test]
fn t1778_退避有抖動且有上限() {
    for base in GATEWAY_RETRY_MS {
        for r in 0..2000u32 {
            let w = jittered_ms(base, r);
            assert!(w >= base * 75 / 100 && w <= base * 125 / 100, "{base} {r} {w}");
        }
        assert_ne!(jittered_ms(base, 0), jittered_ms(base, 50), "不同亂數要有不同等待");
    }
    assert!(GATEWAY_RETRY_MS.len() <= 3);
    let total: u64 = GATEWAY_RETRY_MS.iter().map(|b| b * 125 / 100).sum();
    assert!(total <= 7000, "全部等待加起來有上限：{total}");
}

#[test]
fn t1778_只有唯讀動作算可以安全重試() {
    for n in ["whoami", "list", "inbox", "inbox_peek", "sent_status", "chat_history", "launchers", "read_sync"] {
        assert!(is_safe_read(n), "{n}");
    }
    for n in ["send", "ack", "room_post", "launch", "set_name", "acct_switch", "usage_report", "roster", "term_req_decide", "attach_commit"] {
        assert!(!is_safe_read(n), "{n} 不是唯讀，不能盲目重試");
    }
}

#[tokio::test]
async fn t1778_唯讀動作遇到503_退避重試後成功() {
    let (port, hits) = plan_server(vec![(503, "{}".into()), (503, "{}".into()), (200, r#"{"messages":[]}"#.into())]);
    let r = relay_gw(port);
    assert_eq!(r.api("inbox", None).await, Ok(json!({"messages": []})));
    assert_eq!(hits.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn t1778_重試有上限_用完照原本方式回錯誤() {
    let (port, hits) = plan_server(vec![(503, "{}".into())]);
    let e = relay_gw(port).api("sent_status", Some(json!({"ids": []}))).await.unwrap_err();
    assert!(e.contains("HTTP 503"), "{e}");
    assert_eq!(hits.load(Ordering::SeqCst), 1 + FAST_GW.len(), "第一次加最多 3 次重試，不會無限打");
}

#[tokio::test]
async fn t1778_非唯讀動作遇到503_不重試_只送一次() {
    for action in ["ack", "room_post", "launch", "set_name"] {
        let (port, hits) = plan_server(vec![(503, "{}".into()), (200, "{}".into())]);
        let e = relay_gw(port).api(action, Some(json!({}))).await.unwrap_err();
        assert!(e.contains("HTTP 503"), "{action} {e}");
        assert_eq!(hits.load(Ordering::SeqCst), 1, "{action} 不能重送");
    }
}

#[tokio::test]
async fn t1778_唯讀動作遇到500不重試() {
    let (port, hits) = plan_server(vec![(500, "{}".into())]);
    assert!(relay_gw(port).api("list", None).await.unwrap_err().contains("HTTP 500"));
    assert_eq!(hits.load(Ordering::SeqCst), 1);
}

/// 掛上記錄去處的 Relay，回（Relay, 記錄內容）
fn relay_with_sink(port: u16) -> (Relay, std::sync::Arc<Mutex<String>>) {
    let got = std::sync::Arc::new(Mutex::new(String::new()));
    let g2 = got.clone();
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "k".into(), "n".into(), "w".into());
    r.set_log_sink(std::sync::Arc::new(move |l: &str| g2.lock().unwrap().push_str(l)));
    (r, got)
}

#[tokio::test]
async fn t1778_call_with_key遇5xx_記錄去處收到狀態碼與前200字() {
    let body = format!("{}{}", "字".repeat(250), "尾巴不該出現");
    let (port, _hits) = plan_server(vec![(503, body)]);
    let (r, got) = relay_with_sink(port);
    let (st, _) = r.call_with_key("k", "whoami", None).await.unwrap();
    assert_eq!(st, 503);
    let log = got.lock().unwrap().clone();
    assert!(log.contains("whoami HTTP 503") && log.contains(&"字".repeat(200)), "{log}");
    assert!(!log.contains(&"字".repeat(201)) && !log.contains("尾巴"), "只留前 200 字：{log}");
}

#[tokio::test]
async fn t1778_api_bytes遇5xx_記錄去處收到狀態碼與前200字() {
    let body = format!("{}{}", "字".repeat(250), "尾巴不該出現");
    let (port, _hits) = plan_server(vec![(503, body)]);
    let (r, got) = relay_with_sink(port);
    let e = r.api_bytes("tts", json!({}), 1024, Duration::from_secs(5)).await.unwrap_err();
    assert!(e.contains("HTTP 503"), "{e}");
    let log = got.lock().unwrap().clone();
    assert!(log.contains("tts HTTP 503") && log.contains(&"字".repeat(200)), "{log}");
    assert!(!log.contains(&"字".repeat(201)) && !log.contains("尾巴"), "只留前 200 字：{log}");
}

#[tokio::test]
async fn t1778_5xx回應內容交給記錄去處_不含金鑰() {
    let body = r#"{"code":"WORKER_LIMIT","message":"超過資源上限"}"#;
    let (port, _hits) = plan_server(vec![(503, body.into())]);
    let got = std::sync::Arc::new(Mutex::new(String::new()));
    let g2 = got.clone();
    let r = Relay::new(format!("http://127.0.0.1:{port}/relay"), "SECRETKEY".into(), "n".into(), "w".into());
    r.set_log_sink(std::sync::Arc::new(move |l: &str| g2.lock().unwrap().push_str(l)));
    let _ = r.api("ack", Some(json!({"ids": []}))).await;
    let log = got.lock().unwrap().clone();
    assert!(log.contains("WORKER_LIMIT") && log.contains("超過資源上限") && log.contains("ack HTTP 503"), "{log}");
    assert!(!log.contains("SECRETKEY") && !log.contains("x-relay-key"), "{log}");
}
