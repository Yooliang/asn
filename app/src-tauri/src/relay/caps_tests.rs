use super::tests::fake_server;
use super::*;

#[tokio::test]
async fn 在線回報_各來源的能力合成一個物件_同名來源換掉舊的_都沒有就不帶() {
    let (url, seen) = fake_server(200);
    let r = std::sync::Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
    let caps_of = |i: usize| -> Option<serde_json::Value> {
        let raw = seen.lock().unwrap()[i].clone();
        let body: serde_json::Value = serde_json::from_str(raw.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        body.get("caps").cloned()
    };
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    assert_eq!(caps_of(0), None, "沒有來源就沒有 caps 欄");
    r.set_caps_source("login_phone", std::sync::Arc::new(|| Some(serde_json::json!({ "login_phone": 2 }))));
    r.set_caps_source("ask_serve", std::sync::Arc::new(|| Some(serde_json::json!({ "ask_serve": 1 }))));
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    assert_eq!(caps_of(1), Some(serde_json::json!({ "login_phone": 2, "ask_serve": 1 })));
    r.set_caps_source("ask_serve", std::sync::Arc::new(|| None));
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    assert_eq!(caps_of(2), Some(serde_json::json!({ "login_phone": 2 })), "一個來源說沒有，只拿掉自己的那一個");
    r.set_caps_source("login_phone", std::sync::Arc::new(|| None));
    assert!(r.report_presence("0.1.13", Duration::from_secs(5)).await);
    assert_eq!(caps_of(3), None);
}
