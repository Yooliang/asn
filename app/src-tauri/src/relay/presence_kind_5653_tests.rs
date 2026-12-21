use super::tests::fake_server;
use super::*;

fn kind_of(seen: &std::sync::Mutex<Vec<String>>, i: usize) -> Option<serde_json::Value> {
    let raw = seen.lock().unwrap()[i].clone();
    let body: serde_json::Value = serde_json::from_str(raw.split("\r\n\r\n").nth(1).unwrap()).unwrap();
    body.get("kind").cloned()
}

#[tokio::test]
async fn _5653_標了種類的在線回報帶_kind_沒標的照舊不帶() {
    let (url, seen) = fake_server(200);
    let plain = Relay::new(url.clone(), "k".into(), "H".into(), "H-ASN".into());
    assert!(plain.report_presence("0.3.54", Duration::from_secs(5)).await);
    assert_eq!(kind_of(&seen, 0), None, "電腦版與收件匣模式不帶種類，後台照舊當 ASN 視窗");
    let headless = Relay::new(url, "k".into(), "H".into(), "H-ASN".into());
    headless.set_presence_kind("headless");
    assert!(headless.report_presence("0.3.54", Duration::from_secs(5)).await);
    assert_eq!(kind_of(&seen, 1), Some(serde_json::json!("headless")));
    headless.set_presence_kind("muse");
    assert!(headless.report_presence("0.3.54", Duration::from_secs(5)).await);
    assert_eq!(kind_of(&seen, 2), Some(serde_json::json!("headless")), "標過一次就固定，不會被後來的改掉");
}

#[test]
fn _5653_無視窗一般與自動回信模式標_headless_收件匣模式不標() {
    let prod = crate::settings::src_scan::prod_source(include_str!("../headless.rs"));
    let run = prod.split("fn run(o: RunOpts)").nth(1).unwrap().split("\nfn ").next().unwrap();
    let inbox = run.find("return run_inbox(").expect("收件匣模式在 run() 裡分出去");
    let mark = run.find("relay.set_presence_kind(\"headless\");").expect("run() 要把在線回報標成 headless");
    let bridge = run.find("start_with(cfg, relay.clone()").expect("run() 起橋核心");
    assert!(inbox < mark && mark < bridge, "要在分出收件匣模式之後、起橋之前標");
    assert_eq!(prod.matches("set_presence_kind(").count(), 1, "只有 run() 標，收件匣模式不標");
}
