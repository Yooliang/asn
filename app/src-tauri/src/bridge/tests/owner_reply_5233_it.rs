use super::*;

const PHONE: &str = "u:3cda66252c34";

fn owner_mail(n: u32, extra: Value) -> Value {
    let mut m = mail(n, json!({"from_node": "XISU", "from_agent": PHONE, "trust": "owner", "sender_display": "擁有者", "sender_device": "Oppo 手機", "expects_reply": null}));
    for (k, v) in extra.as_object().unwrap() {
        m[k] = v.clone();
    }
    m
}

#[tokio::test]
async fn 本人的信明說不用回_逾時不告知() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h.forward(owner_mail(1, json!({"expects_reply": false})), T0).await;
    h.core.tick(T0 + 601_500).await;
    assert!(h.fr.st.lock().unwrap().bridge_notices.is_empty());
}

#[tokio::test]
async fn 夥伴的信逾時沒回_照舊不告知() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h.forward(mail(1, json!({"expects_reply": true})), T0).await;
    h.core.tick(T0 + 601_500).await;
    assert!(h.fr.st.lock().unwrap().bridge_notices.is_empty());
}

#[tokio::test]
async fn 本人的信逾時沒回_告知本人一次_寫明等了幾分鐘() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h.forward(owner_mail(1, json!({})), T0).await;
    h.core.tick(T0 + 601_500).await;
    let n = h.fr.st.lock().unwrap().bridge_notices.clone();
    assert_eq!(n.len(), 1, "{n:?}");
    assert_eq!(n[0]["reply_to"], uid(1));
    let body = n[0]["body"].as_str().unwrap();
    assert!(body.contains("T-乙") && body.contains("10 分鐘") && body.contains("再寄一次"), "{body}");
    assert!(h.core.log.has("told the owner sent=true"));
    assert!(h.core.pending.iter().all(|p| p.state == State::Notified), "信仍保留，等遲到的回覆");
    h.core.tick(T0 + 700_000).await;
    assert_eq!(h.fr.st.lock().unwrap().bridge_notices.len(), 1, "只告知一次");
}

#[tokio::test]
async fn 本人的信逾時前已經回了_不告知() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h.forward(owner_mail(1, json!({})), T0).await;
    h.core.on_worker_line(res(&reply_block("T-乙", "好的")), T0 + 3_000).await;
    h.core.tick(T0 + 601_500).await;
    assert!(h.fr.st.lock().unwrap().bridge_notices.is_empty());
}

fn put_sent_mark(h: &H, to_node: &str, to_agent: &str, t: u64) {
    let d = h.work.path().join("sent");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join(crate::bridge::core::sent_mark_name("T-乙", to_node, to_agent)), t.to_string()).unwrap();
}

#[tokio::test]
async fn 本人的信_視窗用寄信指令回本人沒帶編號_逾時不告知() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h.forward(owner_mail(1, json!({})), T0).await;
    put_sent_mark(&h, PHONE, "", T0 + 5_000);
    h.core.tick(T0 + 601_500).await;
    assert!(h.fr.st.lock().unwrap().bridge_notices.is_empty(), "視窗已寄信給本人，不該說還沒回覆");
    assert!(h.core.pending.is_empty());
}

#[tokio::test]
async fn 本人的信_回本人的記號比轉交早_逾時照樣告知() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h.forward(owner_mail(1, json!({})), T0 + 1_000).await;
    put_sent_mark(&h, PHONE, "", T0 + 500);
    h.core.tick(T0 + 601_500).await;
    assert_eq!(h.fr.st.lock().unwrap().bridge_notices.len(), 1);
}

#[tokio::test]
async fn 夥伴的信_只寄給本人的記號不算已回覆() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0).await;
    put_sent_mark(&h, PHONE, "", T0 + 5_000);
    h.core.tick(T0 + 601_500).await;
    assert!(h.core.pending.iter().all(|p| p.state == State::Notified), "沒寄給原寄件人，信留著等遲到的回覆");
}
