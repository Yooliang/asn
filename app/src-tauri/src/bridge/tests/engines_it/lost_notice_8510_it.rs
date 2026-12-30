use super::super::room_net_it::dead;
use super::*;

const MIN: u64 = 60_000;

async fn failed_offline(room: bool) -> EH {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    if room {
        room_for(&h, vec![(2, "請處理 @@NET")]);
        h.core.pull_rooms(now()).await;
    } else {
        h.put_pull(to_agent(1, "Gemini", "@@NET")).await;
    }
    let live = std::mem::replace(&mut h.core.relay, dead());
    h.wait("這一輪失敗", |h| h.core.log.recent().iter().any(|l| l.contains("forward failed id="))).await;
    h.core.relay = live;
    for i in 1..5 {
        h.core.tick(now() + i * MIN).await;
    }
    h
}

#[tokio::test]
async fn 背景夥伴做到一半斷網也失敗_接回來寄件人收到說明一次() {
    let h = failed_offline(false).await;
    let got = h.bodies();
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].contains("暫時連不上，稍後再試"), "{got:?}");
}

#[tokio::test]
async fn 背景夥伴在群組做到一半斷網也失敗_接回來群組貼說明一次() {
    let h = failed_offline(true).await;
    let got: Vec<String> = h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].to_string()).collect();
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(got[0].contains("Gemini 收到了，但沒有做完"), "{got:?}");
}
