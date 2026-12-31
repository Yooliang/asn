use super::*;
use crate::cli::testsupport::{Fake, Resp};
use serde_json::json;

const ID: &str = "00000000-0000-0000-0000-000000000001";

#[tokio::test]
async fn _7795_真的跟收發室換網址_存進附件資料夾_第二次直接用() {
    let b = Fake::start(|r, port| match r.action().as_str() {
        "attach_url" => Resp::ok(json!({"url": format!("http://127.0.0.1:{port}/files/x"), "name": "帳單.csv", "mime": "text/csv", "bytes": 4})),
        _ => Resp::bytes(200, b"a,b\n".to_vec()),
    });
    let d = tempfile::tempdir().unwrap();
    let relay = Arc::new(Relay::new(b.url(), "k".into(), "T".into(), "T-ASN".into()));
    let ready = AttachReady { cmd: "asn attach".into(), fetch: from_relay(relay, d.path().into()), log: Arc::new(|l| panic!("{l}")) };
    let text = format!("看一下\n〔檔案〕帳單.csv（1 KB）下載：asn attach --id {ID}");
    let path = d.path().join("attachments").join("00000000-帳單.csv");
    for _ in 0..2 {
        assert_eq!(ready.fill(text.clone()).await, format!("看一下\n〔檔案〕帳單.csv（1 KB）已下載到：{}", path.display()));
    }
    assert_eq!(std::fs::read(path).unwrap(), b"a,b\n");
}

#[tokio::test]
async fn _7795_一直下載不完_等一段時間就照舊給指令() {
    let ready = AttachReady { cmd: "asn attach".into(), fetch: Arc::new(|_| Box::pin(std::future::pending())), log: Arc::new(|_| {}) };
    let text = format!("〔照片〕a.webp（1 KB）下載：asn attach --id {ID}\n〔照片〕b.webp（1 KB）下載：asn attach --id {ID}");
    let t = tokio::time::Instant::now();
    assert_eq!(ready.fill_within(text.clone(), Duration::from_millis(300)).await, text);
    assert!(t.elapsed() < Duration::from_millis(600), "兩個附件一起算時間：{:?}", t.elapsed());
}
