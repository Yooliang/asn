//! 「重新起算」用量的請求整理與簽章送出（#2731）。從 tests.rs 分出來（那支已超過檔案長度上限、老檔只縮不長）。
use super::tests::fake_server;
use super::*;

#[test]
fn 重新起算用量_請求內容只留node與夥伴代號_格式擋在前面() {
    let pid = "p_0123456789abcdef0123";
    assert_eq!(build_partner_usage_since_body(&json!({ "node": "H", "partner_id": pid })).unwrap(), json!({ "node": "H", "partner_id": pid }));
    assert_eq!(
        build_partner_usage_since_body(&json!({ "node": "H", "partner_id": pid, "name": "小文", "archived": true, "op": "kill", "since_total": 5 })).unwrap(),
        json!({ "node": "H", "partner_id": pid }),
        "多餘的欄位一律丟掉，不送出去"
    );
    let bad = [
        json!({ "node": "H;x", "partner_id": pid }), json!({ "node": "", "partner_id": pid }), json!({ "node": 5, "partner_id": pid }), json!({ "partner_id": pid }),
        json!({ "node": "H" }), json!({ "node": "H", "partner_id": "" }), json!({ "node": "H", "partner_id": null }), json!({ "node": "H", "partner_id": 5 }),
        json!({ "node": "H", "partner_id": "p_xyz" }), json!({ "node": "H", "partner_id": "P_0123456789abcdef0123" }), json!({ "node": "H", "partner_id": "p_0123456789ABCDEF0123" }),
        json!({ "node": "H", "partner_id": format!("{pid}x") }), json!({ "node": "H", "name": "小文" }), json!([1]), json!("x"), json!(null),
    ];
    for b in bad {
        assert!(build_partner_usage_since_body(&b).is_err(), "{b}");
    }
}

#[tokio::test]
async fn 重新起算用量_沒有本人簽章不送出_格式錯不送出_有簽章帶標頭() {
    let (url, seen) = fake_server(200);
    let r = Relay::new(url, "secret-key".into(), "P".into(), "P-ASN".into());
    let req = json!({ "node": "H", "partner_id": "p_0123456789abcdef0123" });
    assert!(r.partner_usage_since_signed(&req, None).await.unwrap_err().contains("尚未登入"));
    assert!(r.partner_usage_since_signed(&req, Some("")).await.is_err(), "空憑證等於沒有");
    assert!(r.partner_usage_since_signed(&json!({ "node": "H" }), Some("usertoken-9")).await.is_err(), "沒有夥伴代號：格式錯在打後台前擋下");
    assert!(seen.lock().unwrap().is_empty(), "沒簽章或格式錯時完全沒有打後台");
    r.partner_usage_since_signed(&req, Some("usertoken-9")).await.unwrap();
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1);
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-9") && s[0].contains("action=partner_usage_since"), "{}", s[0]);
}
