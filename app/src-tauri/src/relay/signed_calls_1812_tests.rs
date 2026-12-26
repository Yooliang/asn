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

#[tokio::test]
async fn 設備改名與取代沒憑證回原句不送出() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    for token in [None, Some("")] {
        assert_eq!(r.device_rename("n1", "新名字", token).await.unwrap_err(), "[rename:unsigned] 要先登入 ASN 帳號才能改設備名稱");
        assert_eq!(r.device_replace_candidates(token).await.unwrap_err(), "要先登入 ASN 帳號才能處理新設備");
        assert_eq!(r.device_replace("n2", "n1", token).await.unwrap_err(), "要先登入 ASN 帳號才能處理新設備");
        assert_eq!(r.device_replace_dismiss("n2", token).await.unwrap_err(), "要先登入 ASN 帳號才能處理新設備");
    }
    assert!(seen.lock().unwrap().is_empty(), "沒憑證完全沒有打後台");
}


#[tokio::test]
async fn 網頁登入三動作沒憑證回signed_out不送出_有憑證帶簽章送對動作與參數() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    for token in [None, Some("")] {
        assert_eq!(r.device_web_sessions(token).await.unwrap_err(), "[auth:signed_out] 尚未登入，無法查看網頁登入");
        assert_eq!(r.device_web_logout("nweb1", token).await.unwrap_err(), "[auth:signed_out] 尚未登入，無法登出網頁");
        assert_eq!(r.device_web_logout_all(token).await.unwrap_err(), "[auth:signed_out] 尚未登入，無法登出全部網頁");
    }
    assert!(seen.lock().unwrap().is_empty(), "沒憑證完全沒有打後台");
    assert_eq!(r.device_web_logout("壞 節點!", Some("usertoken-9")).await.unwrap_err(), "這筆登入的資料不完整，請重新整理登入清單再試。");
    assert!(seen.lock().unwrap().is_empty(), "節點格式不對完全沒有打後台");
    r.device_web_sessions(Some("usertoken-9")).await.unwrap();
    r.device_web_logout("nweb1", Some("usertoken-9")).await.unwrap();
    r.device_web_logout_all(Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 3);
    for (i, action) in ["device_web_sessions", "device_web_logout", "device_web_logout_all"].iter().enumerate() {
        assert!(s[i].contains(&format!("action={action}")), "{}", s[i]);
        assert!(s[i].to_lowercase().contains("x-asn-user: bearer usertoken-9"), "{}", s[i]);
    }
    assert!(s[1].contains("\"node\":\"nweb1\""), "{}", s[1]);
}

#[tokio::test]
async fn 網頁登入清單原樣交回() {
    let (url, _seen) = super::tests::fake_server_with(200, r#"{"sessions":[{"node":"nweb1","browser":"Chrome","current":false}]}"#);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let v = r.device_web_sessions(Some("usertoken-9")).await.unwrap();
    assert_eq!(v["sessions"][0]["node"], "nweb1");
    assert_eq!(v["sessions"][0]["browser"], "Chrome");
    assert_eq!(v["sessions"][0]["current"], false);
}

#[tokio::test]
async fn 網頁登入後台錯誤換成給人看的話_不含狀態碼與節點代號() {
    let (url, _seen) = fake_server(404);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    assert_eq!(r.device_web_logout("nweb1", Some("usertoken-9")).await.unwrap_err(), "找不到這筆網頁登入，請重新整理登入清單再試。");
    let (url, _seen) = fake_server(401);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    assert_eq!(r.device_web_sessions(Some("usertoken-9")).await.unwrap_err(), "登入已過期，請重新登入 ASN。");
    assert_eq!(r.device_web_logout_all(Some("usertoken-9")).await.unwrap_err(), "登入已過期，請重新登入 ASN。");
}

#[test]
fn 網頁登入的錯誤_換成給人看的話_不含代號與狀態碼() {
    assert_eq!(device_web_error("device_web_logout HTTP 404 not_found"), "找不到這筆網頁登入，請重新整理登入清單再試。");
    assert_eq!(device_web_error("device_web_logout HTTP 403 not_owner"), "這台設備不能管理這個帳號的網頁登入，請重新登入 ASN 再試。");
    assert_eq!(device_web_error("device_web_logout HTTP 400 bad_request"), "這筆登入的資料不完整，請重新整理登入清單再試。");
    assert_eq!(device_web_error("device_web_sessions HTTP 401 unauthorized"), "登入已過期，請重新登入 ASN。");
    assert_eq!(device_web_error("device_web_sessions HTTP 429 rate_limited"), "操作太頻繁，請過一分鐘再試");
    assert_eq!(device_web_error("device_web_sessions HTTP 500 internal"), "後台出了問題，請稍後再試。");
    assert_eq!(device_web_error("device_web_sessions 連線失敗：逾時"), "沒有成功，請稍後再試");
    for e in ["HTTP 404 not_found", "HTTP 403 not_owner", "HTTP 400 bad_request", "HTTP 401 unauthorized", "x"] {
        let t = device_web_error(e);
        assert!(!t.contains("HTTP") && !t.contains("not_") && !t.contains("bad_"), "{t}");
    }
}

#[tokio::test]
async fn 設網頁的pin_格式不對或沒登入不送出_有憑證帶簽章送出() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    for bad in ["12345", "1234567", "12a456", "", "４８２９１３"] {
        assert_eq!(r.device_web_pin_set(bad, Some("usertoken-9")).await.unwrap_err(), "PIN 要是 6 位數字。");
    }
    assert_eq!(r.device_web_pin_set("482913", None).await.unwrap_err(), "[auth:signed_out] 尚未登入，無法設網頁的 PIN");
    assert!(seen.lock().unwrap().is_empty());
    r.device_web_pin_set("482913", Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert!(s[0].contains("action=device_web_pin_set") && s[0].contains("\"pin\":\"482913\""), "{}", s[0]);
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9"), "{}", s[0]);
}

#[test]
fn 設網頁的pin_後台的錯誤換成看得懂的話() {
    assert_eq!(web_pin_error("device_web_pin_set HTTP 400 pin_weak"), "這組太好猜，換一組，不要六個一樣或照順序");
    assert_eq!(web_pin_error("device_web_pin_set HTTP 400 bad_request"), "PIN 沒有存成，請更新 ASN 後再試。");
    assert_eq!(web_pin_error("device_web_pin_set HTTP 409 pin_free"), "用 LINE 登入的帳號不用設 PIN");
    assert_eq!(web_pin_error("device_web_pin_set HTTP 403 not_owner"), "這台設備不能管理這個帳號的網頁登入，請重新登入 ASN 再試。");
    assert_eq!(web_pin_error("device_web_pin_set HTTP 401 unauthorized"), "登入已過期，請重新登入 ASN。");
}
