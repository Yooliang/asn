use super::*;

fn replies_to(h: &EH, n: u32) -> Vec<String> {
    h.fr.sent().iter().filter(|m| m["reply_to"] == uid(n).as_str()).map(|m| m["body"].as_str().unwrap().to_string()).collect()
}

async fn grok(asked: &str) -> (EH, tempfile::TempDir) {
    (eh(Some(json!([worker(asked, "acp", json!({}))])), &[], "acp", &[]).await, tempfile::tempdir().unwrap())
}

#[tokio::test]
async fn _7971_背景工作做完_結果寄回交代的那封信_中間來的信不會混進去() {
    let (mut h, dir) = grok("小格").await;
    let gate = dir.path().join("a");
    h.put_pull(to_agent(1, "小格", &format!("@@BG 建置={}", gate.display()))).await;
    h.wait("先回一句", |h| replies_to(h, 1).len() == 1).await;
    h.put_pull(mail(2, json!({"to_agent": "小格", "from_node": "PC9", "from_agent": "別人", "expects_reply": true, "body": "@@LATE 別的事"}))).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    std::fs::write(&gate, "").unwrap();
    h.wait("結果與別人的回覆", |h| replies_to(h, 1).len() == 2 && replies_to(h, 2).len() == 1).await;
    assert!(replies_to(&h, 1)[1].ends_with("建置的結果"), "{:?}", replies_to(&h, 1));
    assert!(!replies_to(&h, 2)[0].contains("建置"), "{:?}", replies_to(&h, 2));
}

#[tokio::test]
async fn _7971_群組交代的_結果貼回群組_不用回的信_結果也不寄() {
    let (mut h, dir) = grok("Gemini").await;
    let gate = dir.path().join("b");
    room_for(&h, vec![(2, &format!("@@BG 檢查={}", gate.display()))]);
    h.core.pull_rooms(now()).await;
    h.wait("先貼一句", |h| room_bodies(h).len() == 1).await;
    h.put_pull(mail(3, json!({"to_agent": "Gemini", "expects_reply": false, "body": format!("@@BG 悄悄={}", gate.display())}))).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    std::fs::write(&gate, "").unwrap();
    h.wait("結果貼進群組", |h| room_bodies(h).len() == 2).await;
    assert_eq!(room_bodies(&h)[1], "檢查的結果");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    h.wait("收完", |_| true).await;
    assert!(replies_to(&h, 3).is_empty(), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _7971_結果太長_跟一般回覆一樣分幾則寄_不截斷() {
    let (mut h, dir) = grok("小格").await;
    let gate = dir.path().join("c");
    h.put_pull(to_agent(1, "小格", &format!("@@BG {}={}", "長".repeat(19_000), gate.display()))).await;
    h.wait("先回一句", |h| !replies_to(h, 1).is_empty()).await;
    let before = replies_to(&h, 1).len();
    std::fs::write(&gate, "").unwrap();
    h.wait("分兩則", |h| replies_to(h, 1).len() == before + 2).await;
    let got = replies_to(&h, 1);
    assert!(got[before].contains("接下一則") && got[before + 1].ends_with("的結果"), "{} {}", got[before].len(), got[before + 1].len());
}

#[tokio::test]
async fn _8000_定時是誰交代的_重開後還記得_不用回的不寄_取消的刪掉() {
    let (mut h, _dir) = grok("Gemini").await;
    h.put_pull(to_agent(1, "Gemini", "@@TIMER 每日")).await;
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "expects_reply": false, "body": "@@TIMER 悄悄"}))).await;
    h.put_pull(to_agent(3, "Gemini", "@@TIMER 取消掉")).await;
    room_for(&h, vec![(2, "@@TIMER 群組的")]);
    h.core.pull_rooms(now()).await;
    h.wait("都排好了", |h| replies_to(h, 1).len() == 1 && replies_to(h, 3).len() == 1 && room_bodies(h).len() == 1).await;
    h.put_pull(to_agent(4, "Gemini", "@@UNTIMER 取消掉")).await;
    h.wait("取消了", |h| replies_to(h, 4).len() == 1).await;
    h.restart().await;
    for (n, what) in [(5, "每日"), (6, "悄悄"), (7, "取消掉"), (8, "群組的")] {
        h.put_pull(mail(n, json!({"to_agent": "Gemini", "from_node": "PC9", "from_agent": "別人", "expects_reply": true, "body": format!("@@FIRE {what}")}))).await;
    }
    h.wait("四次都跑完", |h| (5..9).all(|n| replies_to(h, n).len() == 1) && room_bodies(h).len() == 2).await;
    assert_eq!(replies_to(&h, 1).len(), 2, "{:?}", h.fr.sent());
    assert!(replies_to(&h, 1)[1].ends_with("每日的結果"), "{:?}", replies_to(&h, 1));
    assert_eq!(room_bodies(&h)[1], "群組的的結果");
    assert!(replies_to(&h, 2).is_empty() && replies_to(&h, 3).len() == 1, "{:?}", h.fr.sent());
}

async fn late_in_room(what: &str) -> (EH, tempfile::TempDir, PathBuf) {
    let (mut h, dir) = grok("Gemini").await;
    let gate = dir.path().join("late");
    room_for(&h, vec![(2, &format!("@@BG {what}={}", gate.display()))]);
    h.core.pull_rooms(now()).await;
    (h, dir, gate)
}

#[tokio::test]
async fn _8337_背景工作的結果貼出去時斷線_先留著_排在前一則後面_接回來照順序各貼一次() {
    let (mut h, _dir, gate) = late_in_room("檢查").await;
    let live = std::mem::replace(&mut h.core.relay, super::super::room_net_it::dead());
    h.wait("第一句留著", |h| h.core.room_outbox_len() == 1).await;
    std::fs::write(&gate, "").unwrap();
    h.wait("結果也留著", |h| h.core.room_outbox_len() == 2).await;
    assert!(room_bodies(&h).is_empty(), "{:?}", room_bodies(&h));
    h.core.relay = live;
    h.core.room_outbox_tick(now() + 20_000).await;
    h.core.room_outbox_tick(now() + 600_000).await;
    let got = room_bodies(&h);
    assert_eq!((got.len(), got[1].as_str(), h.core.room_outbox_len()), (2, "檢查的結果", 0), "{got:?}");
}

#[tokio::test]
async fn _8337_背景工作的結果遇到外線斷了_太長也整份留著_接回來照順序貼完() {
    let (mut h, _dir, gate) = late_in_room(&"長".repeat(19_000)).await;
    h.wait("先貼一句", |h| !room_bodies(h).is_empty()).await;
    let before = room_bodies(&h).len();
    let (_l, r) = super::super::room_net_it::wall();
    let live = std::mem::replace(&mut h.core.relay, r);
    std::fs::write(&gate, "").unwrap();
    h.wait("兩段都留著", |h| h.core.room_outbox_len() == 2).await;
    h.core.relay = live;
    h.core.room_outbox_tick(now() + 20_000).await;
    let got = room_bodies(&h);
    assert_eq!(got.len(), before + 2);
    assert!(got[before].contains("接下一則") && got[before + 1].ends_with("的結果"));
}
