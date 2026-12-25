use super::*;
use crate::bridge::engines::EngineEvent;

#[tokio::test]
async fn _5162_一次交出去好幾封_本機逐封記完_只跟後台回報一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    for n in 1..=3 {
        h.fr.say(n, letter(n as u32, json!({ "expects_reply": false })));
    }
    h.core.pull("startup", T0 + 1).await;
    assert_eq!(h.said().len(), 3);
    let (_line, lines) = tokio::sync::mpsc::unbounded_channel();
    let (event, events) = tokio::sync::mpsc::unbounded_channel();
    for n in 1..=3 {
        event.send(EngineEvent::Sent(uid(n))).unwrap();
    }
    let bell = || Arc::new(tokio::sync::Notify::new());
    let stop = bell();
    let (H { core, fr, work, .. }, wait) = (h, stop.clone());
    let running = tokio::spawn(crate::bridge::run_loop(core, lines, None, events, bell(), bell(), bell(), wait));
    let settled = async {
        while fr.seat(HER).done.len() < 3 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(20), settled).await.expect("三封都要報到後台");
    stop.notify_one();
    running.await.unwrap();
    let ledger = work.path().join("ledger-home").join("ledger").join("rooms").join(format!("{ROOM}.ledger.jsonl"));
    assert_eq!(std::fs::read_to_string(ledger).unwrap().matches("\"done\"").count(), 3);
    assert_eq!(fr.calls("room_ack").iter().map(|b| b["upto"].clone()).collect::<Vec<_>>(), [json!(3)]);
}
