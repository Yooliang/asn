//! #2479：同名的兩位其中一位回信，回覆不會配到另一位等的信（只憑視窗名認不出是哪一位在回時，不配對）。
use super::*;

/// 兩個同名的 Claude 視窗（5000、5001），各有一封已轉交、等回覆的信（信 1 寄給 5000、信 2 寄給 5001，都用代號寄）
async fn two_waiting() -> H {
    let mut h = harness(&[("T-乙", "idle"), ("T-乙", "idle")]).await;
    let id_of = |h: &H, pid: u32| h.core.roster.iter().find(|w| w.pid == pid).and_then(|w| w.partner_id.as_ref().map(|id| id.to_string())).expect("名單上有這個視窗、而且有代號");
    let (a, b) = (id_of(&h, 5000), id_of(&h, 5001));
    assert_ne!(a, b, "前提：同名的兩位是兩個代號");
    h.forward(mail(1, json!({"to_agent": a})), T0).await;
    h.forward(mail(2, json!({"to_agent": b})), T0 + 1).await;
    assert_eq!(h.core.pending.len(), 2, "前提：兩封信都已轉交、在等回覆");
    assert_ne!(h.core.pending[0].target_id, h.core.pending[1].target_id, "前提：兩封信各寄給不同的一位");
    h
}

fn bodies(h: &H) -> Vec<String> {
    h.fr.sent().iter().filter_map(|s| s["body"].as_str().map(String::from)).collect()
}

#[tokio::test]
async fn 同名兩位其中一位回信_只憑視窗名認不出是誰_不配到任何一位等的信() {
    let mut h = two_waiting().await;
    h.core.on_reply("T-乙", "這是其中一位的回覆", None).await;
    assert!(!bodies(&h).iter().any(|b| b.contains("這是其中一位的回覆")), "不能當成另一位等的信的回覆寄出去：{:?}", bodies(&h));
    assert!(h.core.pending.iter().all(|p| !p.replied), "兩封信都還在等：{:?}", h.core.pending.iter().map(|p| p.replied).collect::<Vec<_>>());
    assert!(h.core.log.has("2 windows share this name"), "要留一行 log，說明同名的有幾位");
    assert!(!h.core.log.has("這是其中一位的回覆"), "log 不寫內文");
}

#[tokio::test]
async fn 同名兩位其中一位回信_信上寫了信編號也不配對() {
    let mut h = two_waiting().await;
    h.core.on_reply("T-乙", "這是其中一位的回覆", Some(uid(2))).await;
    assert!(!bodies(&h).iter().any(|b| b.contains("這是其中一位的回覆")), "{:?}", bodies(&h));
    assert!(h.core.pending.iter().all(|p| !p.replied));
    assert!(h.core.log.has("2 windows share this name") && h.core.log.has(&uid(2)), "log 有同名數量與信件編號");
}

#[tokio::test]
async fn 名單上只有一位叫這個名字_回信照常配到那位等的信() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    h.forward(mail(1, json!({})), T0).await;
    h.core.on_reply("T-乙", "收到了", None).await;
    assert!(bodies(&h).iter().any(|b| b.contains("收到了")), "只有一位時不受影響：{:?}", bodies(&h));
    assert!(!h.core.log.has("windows share this name"));
}
