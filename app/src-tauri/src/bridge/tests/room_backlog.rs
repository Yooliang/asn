use super::rooms_launch::{rmsg, room, set_rooms};
use super::*;

const WHO: &str = "T~T-視窗甲";

fn seqs(h: &H) -> Vec<u64> {
    h.said().iter().filter_map(|t| t.split("from=W/W-政策 #").nth(1)?.split(' ').next()?.parse().ok()).collect()
}

fn cursor(h: &H) -> Option<u64> {
    let text = std::fs::read_to_string(h.work.path().join("rooms-cursor.json")).ok()?;
    serde_json::from_str::<Value>(&text).ok()?[format!("R1|{WHO}")].as_u64()
}

fn backlog(total: u64, for_me: &[u64]) -> Vec<Value> {
    (2..=total).map(|n| rmsg(n, if for_me.contains(&n) { json!({"forMe": {"T-視窗甲": true}}) } else { json!({}) })).collect()
}

#[tokio::test]
async fn 關機期間群組超過一頁_後面的點名也收得到() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(backlog(260, &[150, 255]), json!([{"member": WHO, "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    assert_eq!(seqs(&h), vec![150, 255]);
    assert_eq!(cursor(&h), Some(260));
}

#[tokio::test]
async fn 剛好滿一頁_不重播也不漏() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(backlog(101, &[2, 101]), json!([{"member": WHO, "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    assert_eq!((seqs(&h), cursor(&h)), (vec![2, 101], Some(101)));
    let n = h.fr.st.lock().unwrap().room_reads.len();
    h.core.pull("test", T0 + 30).await;
    assert_eq!((seqs(&h).len(), h.fr.st.lock().unwrap().room_reads.len()), (2, n));
}

#[tokio::test]
async fn 後面那頁轉不出去_游標停在那則前面_好了再補() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    set_rooms(&h, vec![room(backlog(260, &[150]), json!([{"member": WHO, "read_seq": 1}]))]);
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.pull("test", T0).await;
    assert_eq!((seqs(&h), cursor(&h)), (vec![], Some(149)));
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("test", T0 + 30).await;
    assert_eq!((seqs(&h), cursor(&h)), (vec![150], Some(260)));
}

async fn first_sight(created_at: Value) -> (Vec<u64>, Option<u64>) {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let mut r = room(backlog(3, &[3]), json!([{"member": WHO, "read_seq": 0}]));
    r["created_at"] = created_at;
    set_rooms(&h, vec![r]);
    h.core.pull("test", T0).await;
    (seqs(&h), cursor(&h))
}

#[tokio::test]
async fn 關機時才建的群組_第一則點名收得到_舊群組照舊不補播() {
    let at = |ms: u64| json!(crate::quota_core::iso_secs((T0 - ms) as i64).replace('Z', ".123456+00:00"));
    let hour = 60 * 60 * 1000;
    assert_eq!(first_sight(at(23 * hour)).await, (vec![3], Some(3)));
    assert_eq!(first_sight(at(25 * hour)).await, (vec![], Some(3)));
    assert_eq!(first_sight(Value::Null).await, (vec![], Some(3)));
}
