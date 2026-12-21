use super::*;

#[tokio::test]
async fn 寄給本人代號的信交給本人_不回找不到_不_ack() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "u:0123456789ab"})));
    h.core.pull("test", T0 + 1_000).await;
    h.core.pull("test", T0 + 2_000).await;
    assert!(h.said().is_empty(), "不能轉給任何 session：{:?}", h.said());
    assert!(h.fr.acked().is_empty(), "交給本人的信不能由橋 ack");
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("找不到")), "寄給本人代號不是找不到 session：{:?}", notice_bodies(&h));
    assert_eq!(h.core.relay.unaddressed_ids(), vec![uid(1)]);
    let v = h.core.relay.inbox().await.unwrap();
    let ms = v["messages"].as_array().unwrap();
    assert_eq!(ms.len(), 1);
    assert_eq!(ms[0]["id"].as_str(), Some(uid(1).as_str()));
    assert_eq!(ms[0]["body"].as_str(), Some("內文-1"));
    h.core.relay.ack(&[uid(1)]).await.unwrap();
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(h.core.relay.unaddressed_ids().is_empty());
}

#[tokio::test]
async fn 長得像本人代號但格式不對的收件人照舊退回找不到() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "u:0123456789AB"})));
    h.core.pull("test", T0 + 1_000).await;
    assert!(notice_bodies(&h).iter().any(|b| b.contains("找不到名叫「u:0123456789AB」")), "{:?}", notice_bodies(&h));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(h.core.relay.unaddressed_ids().is_empty());
}

#[tokio::test]
async fn 本人代號信一封接一封都進得來_ack後下一封也進得來() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "u:0123456789ab"})));
    h.core.pull("test", T0 + 1_000).await;
    h.fr.put(mail(2, json!({"to_agent": "u:0123456789ab"})));
    h.core.pull("test", T0 + 2_000).await;
    assert_eq!(h.core.relay.unaddressed_ids(), vec![uid(1), uid(2)]);
    h.core.relay.inbox().await.unwrap();
    h.core.relay.ack(&[uid(1)]).await.unwrap();
    h.fr.put(mail(3, json!({"to_agent": "u:0123456789ab"})));
    h.core.pull("test", T0 + 3_000).await;
    assert_eq!(h.core.relay.unaddressed_ids(), vec![uid(2), uid(3)]);
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("找不到")), "{:?}", notice_bodies(&h));
}

#[tokio::test]
async fn 沒啟用內建橋時自己撈信箱_本人代號信與沒指定收件人的信都交給本人() {
    let fr = FakeRelay::start();
    fr.put(mail(1, json!({"to_agent": null})));
    fr.put(mail(2, json!({"to_agent": "u:0123456789ab"})));
    fr.put(mail(3, json!({"to_agent": "T-乙"})));
    fr.put(mail(4, json!({"to_agent": null, "from_agent": "W-收發室"})));
    let relay = Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into());
    let v = relay.inbox().await.unwrap();
    let ms = v["messages"].as_array().unwrap();
    assert_eq!(ms.len(), 2, "{ms:?}");
    assert_eq!(ms.iter().map(|m| m["id"].as_str()).collect::<Vec<_>>(), vec![Some(uid(1).as_str()), Some(uid(2).as_str())]);
    assert_eq!(ms.iter().map(|m| m["to_agent"].as_str()).collect::<Vec<_>>(), vec![Some("T-ASN"), Some("T-ASN")], "{ms:?}");
    assert_eq!(ms.iter().map(|m| m["unaddressed"].as_bool()).collect::<Vec<_>>(), vec![Some(true), Some(true)], "{ms:?}");
    assert_eq!(relay.inbox().await.unwrap()["messages"].as_array().unwrap().len(), 2);
    assert!(fr.acked().is_empty(), "畫面收下之前沒人 ack");
    relay.ack(&[uid(1), uid(2)]).await.unwrap();
    assert_eq!(fr.acked(), vec![uid(1), uid(2)]);
    assert!(relay.inbox().await.unwrap()["messages"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn 系統通知寄給本人代號不扣給本人() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": "u:0123456789ab", "kind": "notice:waiting"})));
    h.core.pull("test", T0 + 1_000).await;
    assert!(h.core.relay.unaddressed_ids().is_empty(), "系統通知不進本人待收清單");
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}
