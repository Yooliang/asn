use super::presence_token::{fail_kind_of_err, FailKind};
use super::tests::{fake_server, fake_server_with};
use super::*;
use std::time::Duration;

const CERT_BODY: &str = r#"{"token":"eyJhbGciOiJIUzI1NiJ9.e30.c2ln","expires_in":1800,"topic":"asn-pres-0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8"}"#;

fn relay_at(url: String) -> Relay {
    Relay::new(url, "node-key".into(), "H".into(), "H-ASN".into())
}

#[tokio::test]
async fn _5111_換發憑證走既有入口_帶節點金鑰_不帶內容() {
    let (url, seen) = fake_server_with(200, CERT_BODY);
    let cert = relay_at(url).presence_cert().await.unwrap();
    assert_eq!(cert.topic(), "asn-pres-0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8");
    assert_eq!(cert.expires_in(), Duration::from_secs(1800));
    let reqs = seen.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /relay?action=presence_token"), "{}", reqs[0]);
    assert!(reqs[0].to_lowercase().contains("x-relay-key: node-key"), "{}", reqs[0]);
    assert!(!reqs[0].to_lowercase().contains("x-asn-user"), "換發不帶登入憑證");
}

#[tokio::test]
async fn _5111_後台沒開時回_404_算被拒_走長退避() {
    let (url, _) = fake_server(404);
    let err = relay_at(url).presence_cert().await.err().expect("404 要失敗");
    assert!(fail_kind_of_err(&err) == FailKind::Refused, "{err}");
}

#[tokio::test]
async fn _5111_頻道名不是忙閒頻道就不用() {
    let (url, _) = fake_server_with(200, r#"{"token":"a.b.c","expires_in":1800,"topic":"relay-bell-abc"}"#);
    let err = relay_at(url).presence_cert().await.err().expect("不是忙閒頻道要失敗");
    assert_eq!(err, "後台回的頻道名不是忙閒頻道");
}

async fn woke(r: &Relay) -> bool {
    tokio::time::timeout(Duration::from_millis(50), r.presence_wake.notified()).await.is_ok()
}

async fn report_body(r: &Relay, seen: &std::sync::Arc<std::sync::Mutex<Vec<String>>>) -> String {
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    seen.lock().unwrap().last().cloned().unwrap()
}

#[tokio::test]
async fn _5111_在線回報_沒開過忙閒頻道就完全不帶可用欄位() {
    let (url, seen) = fake_server(200);
    let r = relay_at(url);
    assert!(!report_body(&r, &seen).await.contains("presence_ready"));
    r.set_presence_ready(false);
    assert!(!report_body(&r, &seen).await.contains("presence_ready"), "從沒可用過，關掉也不用說");
}

#[tokio::test]
async fn _5111_在線回報_可用時帶_true_退出時講一次_false_之後不再帶() {
    let (url, seen) = fake_server(200);
    let r = relay_at(url);
    r.set_presence_ready(true);
    assert!(report_body(&r, &seen).await.contains(r#""presence_ready":true"#));
    assert!(report_body(&r, &seen).await.contains(r#""presence_ready":true"#), "可用期間每次回報都帶");
    r.set_presence_ready(false);
    assert!(report_body(&r, &seen).await.contains(r#""presence_ready":false"#), "退出後第一次回報明講不可用");
    assert!(!report_body(&r, &seen).await.contains("presence_ready"), "講過了就恢復成和現況一樣");
}

#[tokio::test]
async fn _5111_回報沒送到時_不可用的消息留著下次再送() {
    let (url, seen) = fake_server(404);
    let r = relay_at(url);
    r.set_presence_ready(true);
    r.set_presence_ready(false);
    report_body(&r, &seen).await;
    assert!(seen.lock().unwrap().last().unwrap().contains(r#""presence_ready":false"#));
    assert_eq!(r.presence_ready_field(), Some(false), "後台沒收下，還欠一次");
}

#[tokio::test]
async fn _5111_可用與否變了就叫醒在線回報_沒變不叫() {
    let (url, _) = fake_server(200);
    let r = relay_at(url);
    r.set_presence_ready(false);
    assert!(!woke(&r).await, "本來就不可用，不叫");
    r.set_presence_ready(true);
    assert!(woke(&r).await);
    r.set_presence_ready(true);
    assert!(!woke(&r).await, "沒變不叫");
}
