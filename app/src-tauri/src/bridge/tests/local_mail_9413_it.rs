use super::*;
use crate::bridge::partner_ops::{OpsEnv, PartnerOps, SystemOpsEnv};

fn ask(h: &H, to: &str, text: &str) {
    SystemOpsEnv { data_dir: h.work.path().into(), relay: h.core.relay.clone(), local_mail: h.core.local_mail() }.tell(to, text).unwrap();
}

#[tokio::test]
async fn _9413_請夥伴寫交接_直接在本機交_不經過後台_只交一次() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    let asked = h.fr.st.lock().unwrap().inbox_queries.len();
    ask(&h, "T-乙", "請把交接寫到 X");
    for _ in 0..2 {
        h.core.hand_local_mail(T0 + 1).await;
    }
    let said = h.said();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].contains("請把交接寫到 X") && said[0].contains("T-ASN") && !said[0].contains("【要回信】"), "{}", said[0]);
    assert!(h.fr.sent().is_empty() && h.fr.st.lock().unwrap().inbox_queries.len() == asked);
    let id = h.core.local_mail().letters()[0]["id"].as_str().unwrap().to_string();
    worker_ok(&mut h.core, &id, T0 + 2).await;
    assert!(h.core.local_mail().letters().is_empty(), "交到了就拿掉");
    h.core.tick(T0 + 60_000).await;
    assert_eq!(h.said().len(), 1);
}

#[tokio::test]
async fn _9413_一時交不出去_留著下一輪再交() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    ask(&h, "T-乙", "請把交接寫到 X");
    h.core.tick(T0 + 1).await;
    assert_eq!(h.said().len(), 1, "沒有人叫它，巡檢時也會交");
}

#[tokio::test]
async fn _9413_只能自己收信的視窗_橋交不進去_照舊寄到它的信箱() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    self_pull_it::register(&h, "agy");
    self_pull_it::agy_alive(&mut h);
    h.core.refresh_roster(T0).await;
    ask(&h, "agy", "請把交接寫到 X");
    h.core.hand_local_mail(T0 + 1).await;
    let sent = h.fr.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!((&sent[0]["to_agent"], &sent[0]["body"], &sent[0]["expects_reply"]), (&json!("agy"), &json!("請把交接寫到 X"), &json!(false)));
    assert!(h.said().is_empty() && h.core.local_mail().letters().is_empty());
}

#[tokio::test]
async fn _9413_夥伴操作和收信的橋用同一份() {
    let mut h = harness(&[]).await;
    let d = h.work.path().to_path_buf();
    let ops = PartnerOps::system(h.core.relay.clone(), h.core.log.clone(), d.clone(), d.clone(), d.join("sessions"), d.join("status"), &d, "T-收發室".into(), Arc::new(|| 0));
    let theirs = ops.local_mail.lock().unwrap().clone();
    h.core.set_partner_ops(ops);
    assert!(Arc::ptr_eq(&theirs, &h.core.local_mail()));
}

#[tokio::test]
async fn _9413_提醒卡住的夥伴_在本機交_用收發室的名字() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.stuck_prompt_enqueue(T0, crate::launch::stuck_prompt::StuckPrompt { name: "T-乙".into(), excerpt: "Do you want to proceed?".into(), partner: None, switch_model: false, screen_code: None });
    h.core.stuck_prompt_send(T0).await;
    h.core.hand_local_mail(T0 + 1).await;
    let said = h.said();
    assert!(said.len() == 1 && said[0].contains("T-收發室") && h.fr.sent().is_empty(), "{said:?}");
}
