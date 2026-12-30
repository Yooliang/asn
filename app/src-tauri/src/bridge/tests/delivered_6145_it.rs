use super::*;
use crate::bridge::core::marks::{read_delivered, write_delivered, Delivered};
use crate::cli::replied_cmd::{answer, Answer};
use serde_json::json;

#[tokio::test]
async fn 轉交給視窗時先寫下交付記錄_命令列問得到() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + 1000).await;
    let d = read_delivered(h.work.path(), &uid(1)).expect("轉交時寫了交付記錄");
    assert_eq!((d.target.as_str(), d.from_node.as_str(), d.from_agent.as_str()), ("T-乙", "W", "W-政策"));
    assert_eq!(d.t0, T0 + 1000);
}

#[tokio::test]
async fn 交付記錄一天後和其他記號一起清掉() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + 1000).await;
    let f = h.work.path().join("delivered").join(uid(1));
    assert!(f.exists());
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 86_400);
    std::fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(old).unwrap();
    h.core.tick(T0 + 7_200_000).await;
    assert!(!f.exists(), "超過一天的交付記錄要清掉");
}

#[test]
fn 同一封信第二次寫交付記錄_時間不變() {
    let d = tempfile::tempdir().unwrap();
    let at = |t0| Delivered { target: "T-乙".into(), from_node: "W".into(), from_agent: "W-政策".into(), t0 };
    write_delivered(d.path(), &uid(1), &at(1000)).unwrap();
    write_delivered(d.path(), &uid(1), &at(9000)).unwrap();
    assert_eq!(read_delivered(d.path(), &uid(1)).unwrap().t0, 1000, "重送不能蓋掉第一次的交付時間");
}

#[tokio::test]
async fn 收發室代寄回信後_交付記錄那邊問得到已回_等待清掉也一樣() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + 1000).await;
    assert_eq!(answer(h.work.path(), &Default::default(), &uid(1), &[]), Answer::Open);
    h.core.on_reply("T-乙", "收到了", Some(uid(1))).await;
    assert_eq!(answer(h.work.path(), &Default::default(), &uid(1), &[]), Answer::Replied, "只剩交付記錄時也要答已回");
}

#[tokio::test]
async fn 視窗改名後用新名寄信給原寄件人_問得到已回() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + 1000).await;
    put_session(h.sessions.path(), 5000, "T-丙", "busy", 200);
    h.core.refresh_roster(T0 + 2000).await;
    let d = read_delivered(h.work.path(), &uid(1)).unwrap();
    assert_eq!((d.target.as_str(), d.t0), ("T-丙", T0 + 1000), "收件名跟著改、交付時間不動");
    std::fs::create_dir_all(h.work.path().join("sent")).unwrap();
    std::fs::write(h.work.path().join("sent").join(crate::bridge::core::sent_mark_name("T-丙", "W", "W-政策")), (T0 + 3000).to_string()).unwrap();
    assert_eq!(answer(h.work.path(), &Default::default(), &uid(1), &[]), Answer::Replied);
}

#[tokio::test]
async fn 代寄回信不寫直接回信的記號_重啟後重答照舊用同一個編號() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + 1000).await;
    h.core.on_reply("T-乙", "收到了", Some(uid(1))).await;
    assert!(!h.work.path().join("replied").join(uid(1)).exists());
}
