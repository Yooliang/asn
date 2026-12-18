use super::tests::fake_server;
use super::*;

#[tokio::test]
async fn 共用簽章呼叫_一定要的沒憑證回原句不送出_選填的沒憑證照送不帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    assert_eq!(r.signed_required("partner_list", Some(json!({})), None, "請先登入").await.unwrap_err(), "請先登入");
    assert_eq!(r.signed_required("partner_list", Some(json!({})), Some(""), "請先登入").await.unwrap_err(), "請先登入");
    assert!(seen.lock().unwrap().is_empty(), "沒憑證完全沒有打後台");
    r.signed_required("partner_list", Some(json!({})), Some("usertoken-9"), "請先登入").await.unwrap();
    r.signed_optional("room_list", None, None).await.unwrap();
    r.signed_optional("room_list", None, Some("")).await.unwrap();
    r.signed_optional("room_list", None, Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 4);
    let signed = |i: usize| s[i].to_lowercase().contains("x-asn-user: bearer usertoken-9");
    assert!(signed(0) && s[0].contains("action=partner_list"), "{}", s[0]);
    assert!(!signed(1) && !signed(2), "選填沒憑證照送、但不帶簽章標頭");
    assert!(signed(3), "{}", s[3]);
}

