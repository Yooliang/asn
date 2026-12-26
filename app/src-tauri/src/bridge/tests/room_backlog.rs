use super::rooms_launch::{restart, rmsg, room, set_rooms};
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

#[tokio::test]
async fn 後台多回讀過的和重複的_只轉新的一次_最後編號比收到的新就跳過去() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let mut msgs = backlog(3, &[2, 3]);
    msgs[0]["again"] = json!(true);
    msgs.push(msgs[1].clone());
    let mut r = room(msgs, json!([{"member": WHO, "read_seq": 2}]));
    r["last_seq"] = json!(10);
    set_rooms(&h, vec![r]);
    h.core.pull("test", T0).await;
    assert_eq!((seqs(&h), cursor(&h)), (vec![3], Some(10)));
}

#[tokio::test]
async fn 不滿一頁就停_不再問下一頁() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let mut r = room(backlog(3, &[]), json!([{"member": WHO, "read_seq": 1}]));
    r["last_seq"] = json!(10);
    set_rooms(&h, vec![r]);
    h.core.pull("test", T0).await;
    assert_eq!((cursor(&h), h.fr.st.lock().unwrap().room_reads.len()), (Some(10), 1));
}

#[tokio::test]
async fn 最後編號比收到的舊_游標不退回去() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let mut r = room(backlog(3, &[3]), json!([{"member": WHO, "read_seq": 1}]));
    r["last_seq"] = json!(2);
    set_rooms(&h, vec![r]);
    h.core.pull("test", T0).await;
    assert_eq!((seqs(&h), cursor(&h)), (vec![3], Some(3)));
}

#[tokio::test]
async fn 補轉交清單_補到底才清掉_清掉後新的點名照收() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    let file = h.work.path().join("rooms-redo.json");
    let key = format!("R1|{WHO}");
    std::fs::write(h.work.path().join("rooms-cursor.json"), json!({key.as_str(): 1}).to_string()).unwrap();
    std::fs::write(&file, json!({key.as_str(): {"hi": 200, "ids": [crate::bridge::rooms::room_uuid("R1", 150, WHO)]}}).to_string()).unwrap();
    restart(&mut h, T0).await;
    set_rooms(&h, vec![room(backlog(260, &[120, 150, 255]), json!([{"member": WHO, "read_seq": 1}]))]);
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.pull("test", T0).await;
    assert_eq!((seqs(&h), cursor(&h), file.exists()), (vec![], Some(149), true));
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("test", T0 + 30).await;
    assert_eq!((seqs(&h), cursor(&h), file.exists()), (vec![150, 255], Some(260), false));
}

#[tokio::test]
async fn _8011_積太多一次讀不完_放慢時照原間隔接著讀_讀完就不再每輪查() {
    let mut h = harness(&[("T-視窗甲", "idle")]).await;
    h.core.rooms_bell.store(true, std::sync::atomic::Ordering::Relaxed);
    let page = crate::bridge::core::room_msgs::ROOM_PAGE as u64;
    let once = page * crate::bridge::core::room_msgs::ROOM_PAGES as u64;
    set_rooms(&h, vec![room(backlog(once + 50, &[once + 40]), json!([{"member": WHO, "read_seq": 1}]))]);
    let lists = |h: &H| h.fr.st.lock().unwrap().room_lists;
    h.core.pull("bell", T0).await;
    assert_eq!((seqs(&h), cursor(&h)), (vec![], Some(once + 1)));
    let was = lists(&h);
    h.core.pull_unpushed(T0 + 1).await;
    assert_eq!((seqs(&h), cursor(&h), lists(&h)), (vec![once + 40], Some(once + 50), was + 1));
    h.core.pull_unpushed(T0 + 2).await;
    assert_eq!(lists(&h), was + 1);
}
