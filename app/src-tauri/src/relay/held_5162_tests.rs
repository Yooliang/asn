use super::tests::fake_server_with;
use super::*;

#[tokio::test]
async fn 好友對話的歷史_手機帳本有哪一段只送三樣_沒有或格式不對就不送() {
    let (url, seen) = fake_server_with(200, r#"{"messages":[]}"#);
    let r = Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    let range = json!({ "room": "dm-0123456789abcdef0123", "from": 3, "to": 9 });
    let mut more = range.clone();
    more["more"] = json!(1);
    for held in [Some(more), None, Some(json!({ "room": "a/b", "from": 3, "to": 9 })), Some(json!({ "room": "dm-0123456789abcdef0123", "from": 0, "to": 9 }))] {
        r.chat_history("M", "小文", None, None, None, held.as_ref(), Some("USERTOKEN-123")).await.unwrap();
    }
    let sent: Vec<Value> = seen.lock().unwrap().iter().map(|s| serde_json::from_str(s.split("\r\n\r\n").nth(1).unwrap()).unwrap()).collect();
    assert_eq!(sent[0]["held"], range);
    assert!(sent[1..].iter().all(|b| b.get("held").is_none()), "{sent:?}");
}

#[test]
fn 群組讀取_手機帳本已經有到第幾號() {
    assert_eq!(build_room_read_action("r-1", None, 7, None, false, Some(12)).unwrap(), "room_read&room=r-1&since=7&limit=50&held_to=12");
}
