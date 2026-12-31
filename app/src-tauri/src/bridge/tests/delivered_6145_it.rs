use super::*;
use crate::bridge::core::marks::{read_delivered, rekey_delivered, write_delivered, Delivered};
use crate::cli::replied_cmd::{answer, Answer};
use crate::partner::id::PartnerId;
use serde_json::json;

#[tokio::test]
async fn 轉交給視窗時先寫下交付記錄_命令列問得到() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + 1000).await;
    let d = read_delivered(h.work.path(), &uid(1)).expect("轉交時寫了交付記錄");
    assert_eq!((d.target.as_str(), d.from_node.as_str(), d.from_agent.as_str()), ("T-乙", "W", "W-政策"));
    assert_eq!(d.t0, T0 + 1000);
    assert!(d.target_id.is_some());
    assert_eq!(h.core.roster.iter().map(|w| &w.partner_id).collect::<Vec<_>>(), [&d.target_id]);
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
    let at = |t0| Delivered { target: "T-乙".into(), target_id: None, from_node: "W".into(), from_agent: "W-政策".into(), t0 };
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
    let f = h.work.path().join("delivered").join(uid(1));
    let written = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    std::fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(written).unwrap();
    put_session(h.sessions.path(), 5000, "T-丙", "busy", 200);
    h.core.refresh_roster(T0 + 2000).await;
    assert_eq!(std::fs::metadata(&f).unwrap().modified().unwrap(), written, "改名不能讓記錄多留");
    let d = read_delivered(h.work.path(), &uid(1)).unwrap();
    assert_eq!((d.target.as_str(), d.t0), ("T-丙", T0 + 1000), "收件名跟著改、交付時間不動");
    assert!(d.target_id.is_some());
    assert_eq!(h.core.roster.iter().map(|w| &w.partner_id).collect::<Vec<_>>(), [&d.target_id]);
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

#[tokio::test]
async fn _5162_信交到一半重開_同名視窗換了一位_交付記錄跟著待回信換成新的那位() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0 + 1000).await;
    let before = read_delivered(h.work.path(), &uid(1)).unwrap().target_id;
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    put_session(h.sessions.path(), 7001, "T-乙", "idle", 900_000);
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 500_000);
    h.core.refresh_roster(T0 + 500_000).await;
    h.core.pull("test", T0 + 501_000).await;
    worker_ok(&mut h.core, &uid(1), T0 + 501_500).await;
    h.core.tick(T0 + 560_000).await;
    let now = read_delivered(h.work.path(), &uid(1)).unwrap().target_id;
    assert!(before.is_some() && now.is_some() && now != before, "前提：換了一位 {before:?} {now:?}");
    assert_eq!(h.core.roster.iter().map(|w| &w.partner_id).collect::<Vec<_>>(), [&now]);
}

#[test]
fn _5162_舊版寫的交付記錄沒有夥伴編號_照樣讀得到() {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(d.path().join("delivered")).unwrap();
    std::fs::write(d.path().join("delivered").join(uid(1)), r#"{"target":"T-乙","from_node":"W","from_agent":"W-政策","t0":1000}"#).unwrap();
    let got = read_delivered(d.path(), &uid(1)).unwrap();
    assert_eq!((got.target.as_str(), got.target_id, got.t0), ("T-乙", None, 1000));
}

#[test]
fn _5162_夥伴換編號_交付記錄跟著換_別人的不動_多久前寫的也不變() {
    let d = tempfile::tempdir().unwrap();
    let id = |c: char| format!("p_{}", String::from(c).repeat(20)).parse::<PartnerId>().unwrap();
    rekey_delivered(d.path(), &id('a'), &id('c')).unwrap();
    let at = |who| Delivered { target: "T-乙".into(), target_id: who, from_node: "W".into(), from_agent: "W-政策".into(), t0: 1000 };
    for (n, who) in [(1, Some(id('a'))), (2, Some(id('b'))), (3, None)] {
        write_delivered(d.path(), &uid(n), &at(who)).unwrap();
    }
    let file = d.path().join("delivered").join(uid(1));
    std::fs::write(d.path().join("delivered").join(format!("{}.done", uid(1))), b"1").unwrap();
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(80_000);
    std::fs::OpenOptions::new().write(true).open(&file).unwrap().set_modified(old).unwrap();
    rekey_delivered(d.path(), &id('a'), &id('c')).unwrap();
    let who = |n| read_delivered(d.path(), &uid(n)).unwrap().target_id;
    assert_eq!((who(1), who(2), who(3)), (Some(id('c')), Some(id('b')), None));
    assert!(file.metadata().unwrap().modified().unwrap().elapsed().unwrap().as_secs() > 79_000, "一天清一次照原本寫的時間算");
}
