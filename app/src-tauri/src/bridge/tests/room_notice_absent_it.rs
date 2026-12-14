//! 群組轉交失敗的說明有冷卻；收件人不在名單上（沒有代號）時，冷卻要分收件人：不同的缺席收件人各自通知。
use super::*;

/// 舊格式存檔的一封群組項目：只有收件名、沒有代號，群組 R1 的第 seq 則
fn seed(id: &str, written: &str, seq: u64) -> Value {
    json!({"id": id, "from_node": "W", "from_agent": "W-政策", "target": written, "state": "waiting", "t0": T0, "t": T0, "noReply": false, "replied": false, "nudged": false, "channel": false,
           "room": {"id": "R1", "seq": seq, "window": "", "member": ""}})
}

fn room_posts(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().room_posts.clone()
}

#[tokio::test]
async fn 群組轉交失敗說明_不同的缺席收件人各自通知_同一位仍在冷卻中() {
    let h = harness(&[("T-視窗甲", "idle")]).await;
    let recs = vec![seed(&uid(1), "缺席甲", 3), seed(&uid(2), "缺席乙", 4), seed(&uid(3), "缺席甲", 5)];
    std::fs::write(h.work.path().join("pending.json"), json!({"version": 1, "pending": recs, "lastRequester": {}}).to_string()).unwrap();
    let mut c = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 1_000);
    assert!(c.pending.len() == 3 && c.pending.iter().all(|p| p.target_id.is_none()), "前提：三筆都沒有代號（收件人不在名單上）");
    c.on_fail(&uid(1), "找不到視窗").await;
    c.on_fail(&uid(2), "找不到視窗").await;
    let posts = room_posts(&h);
    assert_eq!(posts.len(), 2, "第二位缺席收件人不被第一位的冷卻吞掉：{posts:?}");
    let (a, b) = (posts[0]["body"].as_str().unwrap(), posts[1]["body"].as_str().unwrap());
    assert!(a.contains("缺席甲") && b.contains("缺席乙"), "各寫各的收件人：{a} / {b}");
    c.on_fail(&uid(3), "找不到視窗").await;
    assert_eq!(room_posts(&h).len(), 2, "同一位缺席收件人，冷卻內不再貼");
    assert!(c.log.has("room failure notice skipped"), "略過的那一則有記 log");
}
