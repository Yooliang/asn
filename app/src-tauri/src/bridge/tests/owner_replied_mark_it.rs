use super::*;

const PHONE: &str = "u:3cda66252c34";

fn owner_mail(n: u32) -> Value {
    mail(n, json!({"from_node": "XISU", "from_agent": PHONE, "trust": "owner", "sender_display": "擁有者", "sender_device": "Oppo 手機", "expects_reply": null}))
}

fn put_sent_mark(h: &H, to_node: &str, to_agent: &str, t: u64) {
    let d = h.work.path().join("sent");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join(crate::bridge::core::sent_mark_name("T-乙", to_node, to_agent)), t.to_string()).unwrap();
}

#[tokio::test]
async fn 本人的信_視窗用寄信指令回本人沒帶編號_算已回覆() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(owner_mail(1), T0).await;
    put_sent_mark(&h, PHONE, "", T0 + 5_000);
    h.core.tick(T0 + 700_000).await;
    assert!(h.core.pending.is_empty(), "視窗已寄信給本人，信不該再當成待回");
}

#[tokio::test]
async fn 本人的信_回本人的記號比轉交早_仍算沒回() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(owner_mail(1), T0 + 1_000).await;
    put_sent_mark(&h, PHONE, "", T0 + 500);
    h.core.tick(T0 + 700_000).await;
    assert!(h.core.pending.iter().all(|p| p.state == State::Notified));
    assert!(!h.core.pending.is_empty());
}

#[tokio::test]
async fn 夥伴的信_只寄給本人的記號不算已回覆() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0).await;
    put_sent_mark(&h, PHONE, "", T0 + 5_000);
    h.core.tick(T0 + 700_000).await;
    assert!(!h.core.pending.is_empty());
    assert!(h.core.pending.iter().all(|p| p.state == State::Notified));
}
