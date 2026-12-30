use super::rooms_launch::{rmsg, room, set_rooms};
use super::*;
use crate::bridge::worker::CannotStart;

async fn down(why: CannotStart, times: u32) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.sink.down.store(true, Ordering::SeqCst);
    for i in 0..times {
        h.core.on_worker_line(WorkerLine::CannotStart(why), T0 + i as u64).await;
    }
    h
}

fn bodies(h: &H) -> Vec<String> {
    h.fr.sent().iter().map(|s| s["body"].as_str().unwrap_or("").to_string()).collect()
}

#[tokio::test]
async fn 轉交的_claude_起不來_回寄件人一次_信留著_好了補送一次() {
    let mut h = down(CannotStart::Missing, 3).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0 + 10).await;
    h.core.pull("test", T0 + 200_000).await;
    let told = bodies(&h);
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].contains("先留著，好了會自動補送") && told[0].contains("找不到 claude 程式"), "{}", told[0]);
    assert!(!h.fr.acked().contains(&uid(1)));
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.on_worker_line(res("好"), T0 + 200_001).await;
    h.core.pull("test", T0 + 400_000).await;
    assert_eq!(h.said().len(), 1);
    worker_ok(&mut h.core, &uid(1), T0 + 400_001).await;
    h.core.pull("test", T0 + 600_000).await;
    assert_eq!(h.said().len(), 1);
    assert!(h.fr.acked().contains(&uid(1)));
}

#[tokio::test]
async fn 說明沒寄成功_下次再寄_私信和群組都一樣() {
    let mut h = down(CannotStart::Missing, 3).await;
    h.fr.st.lock().unwrap().send_fail_reply_to = vec!["好了會自動補送".into()];
    h.fr.put(mail(1, json!({})));
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-乙": true}}))], json!([{"member": "T~T-乙", "read_seq": 1}]))]);
    h.core.pull("test", T0 + 10).await;
    assert!(bodies(&h).is_empty() && h.fr.st.lock().unwrap().room_posts.is_empty());
    h.fr.st.lock().unwrap().send_fail_reply_to.clear();
    h.core.pull("test", T0 + 200_000).await;
    h.core.pull("test", T0 + 400_000).await;
    assert_eq!((bodies(&h).len(), h.fr.st.lock().unwrap().room_posts.len()), (1, 1));
}

#[tokio::test]
async fn 剛重啟一兩次還不算起不來_不打擾寄件人() {
    let mut h = down(CannotStart::Other, 2).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0 + 10).await;
    assert!(bodies(&h).is_empty(), "{:?}", bodies(&h));
    assert!(!h.fr.acked().contains(&uid(1)));
}

#[tokio::test]
async fn 好過之後又起不來_再講一次() {
    let mut h = down(CannotStart::Root, 3).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0 + 10).await;
    h.core.on_worker_line(res("好"), T0 + 20).await;
    for i in 0..3 {
        h.core.on_worker_line(WorkerLine::CannotStart(CannotStart::Root), T0 + 30 + i).await;
    }
    h.core.pull("test", T0 + 200_000).await;
    let told = bodies(&h);
    assert_eq!(told.len(), 2, "{told:?}");
    assert!(told[1].contains("root 帳號"), "{}", told[1]);
}

#[tokio::test]
async fn 收發室自己寫的通知不回() {
    let mut h = down(CannotStart::Root, 3).await;
    h.fr.put(mail(1, json!({"from_agent": "ASN 通知", "kind": "notice:bridge", "expects_reply": false})));
    h.core.pull("test", T0 + 10).await;
    assert!(bodies(&h).is_empty(), "{:?}", bodies(&h));
}

#[tokio::test]
async fn 群組點名送不進去_群組貼一次說明_訊息留著() {
    let mut h = down(CannotStart::Missing, 3).await;
    set_rooms(&h, vec![room(vec![rmsg(2, json!({"forMe": {"T-乙": true}}))], json!([{"member": "T~T-乙", "read_seq": 1}]))]);
    h.core.pull("test", T0 + 10).await;
    h.core.pull("test", T0 + 200_000).await;
    let posts = h.fr.st.lock().unwrap().room_posts.clone();
    assert_eq!(posts.len(), 1, "{posts:?}");
    let body = posts[0]["body"].as_str().unwrap();
    assert!(body.contains("#2 還送不進 T-乙") && body.contains("找不到 claude 程式") && !body.contains('@'), "{body}");
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("test", T0 + 400_000).await;
    assert_eq!(h.said().len(), 1, "{:?}", h.said());
}
