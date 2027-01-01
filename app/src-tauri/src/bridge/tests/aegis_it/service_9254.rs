use super::*;

const URL: &str = "ASN_SERVICE_URL";

fn staff() -> Value {
    json!({ "members": [{ "slug": "front", "name": "櫃台", "model": "  demo-large\n" }, { "slug": "ledger", "name": "帳務" }, { "slug": "hidden", "name": "沒開放的" }] })
}

const OPEN: &[(&str, &str)] = &[("ASN_SERVICE_NAME", "客服"), ("ASN_SERVICE_ALLOW", "front,ledger"), ("ASN_SERVICE_RETRY_MS", "20")];

fn sent_rows(h: &AH) -> Vec<Value> {
    h.fr.rosters().last().map(|r| r["agents"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["engine"] == "service").collect()).unwrap_or_default()
}

fn ids(h: &AH) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = h.core.roster.iter().filter(|w| w.engine == "service").map(|w| (w.worker_id.clone().unwrap(), w.partner_id.as_ref().expect("每位都要有夥伴編號").to_string())).collect();
    out.sort();
    out
}

#[tokio::test]
async fn _9254_名單_列出開放的成員_下面寫取的名稱_有給模型才帶() {
    let h = boot_as("service", URL, staff(), OPEN).await;
    let got: Vec<Value> = sent_rows(&h).iter().map(|a| json!([a["name"], a["cwd_label"], a["status"], a.get("model")])).collect();
    assert_eq!(got, vec![json!(["櫃台", "客服", "idle", "demo-large"]), json!(["帳務", "客服", "idle", null])]);
}

#[tokio::test]
async fn _9254_每位成員都有夥伴編號_改顯示名不換() {
    let mut h = boot_as("service", URL, staff(), OPEN).await;
    let before = ids(&h);
    assert_eq!(before.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["front", "ledger"]);
    assert_ne!(before[0].1, before[1].1);
    h.ag.st.lock().unwrap().members = json!([{ "slug": "front", "name": "新櫃台" }, { "slug": "ledger", "name": "帳務" }]);
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(sent_rows(&h)[0]["name"], "新櫃台", "前提：顯示名真的換了");
    assert_eq!(ids(&h), before);
}

#[tokio::test]
async fn _9254_問服務不帶寄件成員_答案寄回() {
    let mut h = boot_as("service", URL, staff(), OPEN).await;
    h.ag.script("", "front", vec![(200, json!({ "answer": "好的", "status": "success" }))]);
    h.put_pull(mail(1, json!({ "to_agent": "櫃台" }))).await;
    h.wait("寄回並 ack", |h| h.fr.acked() == vec![uid(1)]).await;
    let asks = h.ag.asks();
    assert_eq!((asks.len(), &asks[0]["target"], &asks[0]["stream"], asks[0].get("from_member")), (1, &json!("front"), &json!(false), None));
    let sent = h.fr.sent();
    assert_eq!((sent.len(), &sent[0]["body"], &sent[0]["from_agent"]), (1, &json!("好的"), &json!("櫃台")));
}

#[tokio::test]
async fn _9254_有設寄件成員才帶() {
    let env: Vec<(&str, &str)> = OPEN.iter().copied().chain([("ASN_SERVICE_FROM_MEMBER", "ledger")]).collect();
    let mut h = boot_as("service", URL, staff(), &env).await;
    h.ag.script("", "front", vec![(200, json!({ "answer": "好的", "status": "success" }))]);
    h.put_pull(mail(1, json!({ "to_agent": "front" }))).await;
    h.wait("寄回並 ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert_eq!(h.ag.asks()[0]["from_member"], "ledger");
}

#[tokio::test]
async fn _9254_忙線_沒開放_沒指定收件人_回覆開頭都是取的名稱() {
    let mut h = boot_as("service", URL, staff(), OPEN).await;
    h.ag.script("", "front", vec![(503, json!({}))]);
    h.put_pull(mail(1, json!({ "to_agent": "櫃台" }))).await;
    h.put_pull(mail(2, json!({ "to_agent": "hidden" }))).await;
    h.put_pull(json!({ "id": uid(3), "from_node": "W", "from_agent": "W-政策", "trust": "member", "expects_reply": true, "body": "有人在嗎" })).await;
    h.wait("三封都 ack", |h| h.fr.acked().len() == 3).await;
    let mut got: Vec<String> = h.fr.sent().iter().map(|s| s["body"].as_str().unwrap().to_string()).collect();
    got.sort();
    let mut want = vec!["[客服] 對方忙線中，請稍後再問".to_string(), "[客服] 這位成員沒有開放聯絡（hidden）".to_string(), "[客服] 請指定要問的成員（to_agent）。目前開放聯絡：front（櫃台）、ledger（帳務）".to_string()];
    want.sort();
    assert_eq!(got, want);
    assert_eq!(h.ag.asks().len(), 2, "忙線隔一下再問一次，其他兩封不問");
}

#[tokio::test]
async fn _9254_服務把人轉去別台_不跟過去_信不外送() {
    let away = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = away.local_addr().unwrap().port();
    let near = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", near.local_addr().unwrap());
    std::thread::spawn(move || {
        for c in near.incoming() {
            let Ok(mut c) = c else { break };
            let mut tmp = [0u8; 65536];
            let _ = c.read(&mut tmp);
            let _ = write!(c, "HTTP/1.1 307 X\r\nlocation: http://asn-away.invalid:{port}/\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        }
    });
    let env: Vec<(&str, &str)> = OPEN.iter().copied().chain([(URL, url.as_str())]).collect();
    let mut h = boot_as("service", "UNUSED_URL", staff(), &env).await;
    h.put_pull(mail(1, json!({ "to_agent": "front" }))).await;
    h.wait("回報狀態並 ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert_eq!(h.fr.sent()[0]["body"], "[客服] 對方回報狀態 HTTP 307", "停在轉址那一步；跟過去會變成連不上、回忙線");
}

#[tokio::test]
async fn _9254_網址設成別台_收發室不啟動_說得出原因() {
    let work = tempfile::tempdir().unwrap();
    let mut cfg = crate::bridge::core::Config::from_env("T", work.path().to_path_buf());
    (cfg.engine_only, cfg.engines) = (true, Some("service".into()));
    cfg.engine_env = vec![(URL.into(), "http://10.0.0.8:8899".into()), ("ASN_SERVICE_NAME".into(), "客服".into())];
    let fr = FakeRelay::start();
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    match crate::bridge::start(cfg, relay, None) {
        Err(crate::bridge::StartError::Other(m)) => assert!(m.contains("客服") && m.contains("ASN_SERVICE_URL"), "{m}"),
        Err(e) => panic!("原因不對：{e:?}"),
        Ok(r) => {
            r.stop();
            panic!("不該啟動");
        }
    }
}

#[tokio::test]
async fn _9254_舊設定_服務有給模型也不帶上名單() {
    let h = boot_as("aegis", "ASN_AEGIS_URL", staff(), &[("ASN_AEGIS_ALLOW", "front,ledger")]).await;
    let rows: Vec<Value> = h.fr.rosters().last().unwrap()["agents"].as_array().unwrap().iter().filter(|a| a["engine"] == "aegis").cloned().collect();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|a| a.get("model").is_none_or(Value::is_null)), "{rows:?}");
}

#[tokio::test]
async fn _9254_名單讀不到_狀況變了才記一行() {
    let h = boot_as("service", URL, staff(), OPEN).await;
    let lines = |h: &AH| h.logs.lock().unwrap().iter().filter(|l| l.contains("members fetch")).cloned().collect::<Vec<_>>();
    h.ag.st.lock().unwrap().members = json!("壞掉的回應");
    for _ in 0..3 {
        h.set.refresh_all().await;
    }
    assert_eq!(lines(&h).len(), 1, "{:?}", lines(&h));
    assert_eq!(sent_rows(&h).len(), 2, "讀不到時留著上次的名單");
    h.ag.st.lock().unwrap().members = staff();
    for _ in 0..2 {
        h.set.refresh_all().await;
    }
    assert_eq!(lines(&h).len(), 2, "恢復也記一行：{:?}", lines(&h));
}

#[tokio::test]
async fn _9446_對方說不用回還是答的時候_也不要對方再回() {
    let mut h = boot_as("service", URL, staff(), OPEN).await;
    h.ag.script("", "front", vec![(200, json!({ "answer": "好的", "status": "success" }))]);
    h.put_pull(mail(1, json!({ "to_agent": "front", "expects_reply": false }))).await;
    h.wait("寄回並 ack", |h| h.fr.acked() == vec![uid(1)]).await;
    assert_eq!(h.fr.sent().iter().map(|s| s["expects_reply"].clone()).collect::<Vec<_>>(), [json!(false)]);
    h.put_pull(mail(2, json!({ "to_agent": "front", "expects_reply": true }))).await;
    h.wait("第二封寄回", |h| h.fr.acked().len() == 2).await;
    assert_eq!(h.fr.sent()[1]["expects_reply"], Value::Null);
}

#[tokio::test]
async fn _9446_兩邊都是一定會回的服務_也會停() {
    let mut h = boot_as("service", URL, staff(), OPEN).await;
    h.ag.script("", "front", (0..20).map(|_| (200, json!({ "answer": "好的", "status": "success" }))).collect());
    let mut reply_to = Value::Null;
    for n in 1..=5 {
        h.put_pull(mail(n, json!({ "to_agent": "front", "expects_reply": false, "reply_to": reply_to }))).await;
        h.wait("ack", |h| h.fr.acked().len() == n as usize).await;
        h.settle(100).await;
        reply_to = json!(uid(900 + h.fr.sent().len() as u32));
    }
    assert_eq!(h.fr.sent().len(), 4);
}
