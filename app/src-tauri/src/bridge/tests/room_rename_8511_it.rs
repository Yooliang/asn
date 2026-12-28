use super::rooms_launch::{rmsg, room};
use super::*;

const OLD: &str = "T-視窗甲";
const NEW: &str = "T-新名字";

fn show(h: &H, called: &str, seqs: &[u64]) {
    let msgs = seqs.iter().map(|s| rmsg(*s, json!({"forMe": {called: true}, "body": format!("點名-{s}")}))).collect();
    h.fr.st.lock().unwrap().rooms = vec![room(msgs, json!([{"member": format!("T~{called}"), "read_seq": 1}]))];
}

fn handed(h: &H, seq: u64) -> usize {
    h.said().iter().filter(|s| s.contains(&format!("\n點名-{seq}\n"))).count()
}

async fn rename(h: &mut H, now: u64) {
    put_session(h.sessions.path(), 5000, NEW, "busy", 200);
    h.core.refresh_roster(now).await;
}

async fn reboot(h: &mut H, now: u64) {
    h.core.flush();
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now);
    h.core.refresh_roster(now).await;
}

async fn asked(sent: bool) -> H {
    let mut h = harness(&[(OLD, "idle")]).await;
    show(&h, OLD, &[2]);
    h.core.pull("test", T0).await;
    if sent {
        let id = h.core.pending[0].id.clone();
        worker_ok(&mut h.core, &id, T0 + 1_000).await;
        h.core.pull("test", T0 + 2_000).await;
    }
    assert_eq!(handed(&h, 2), 1);
    h
}

#[tokio::test]
async fn 還沒回話就改名_同一則不再交_之後的照交_回答用新名字貼() {
    let mut h = asked(true).await;
    rename(&mut h, T0 + 60_000).await;
    show(&h, NEW, &[2, 3]);
    h.core.pull("test", T0 + 61_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1));
    let second = h.core.pending.iter().find(|p| p.state == State::Forwarding).unwrap().id.clone();
    h.core.on_reply(NEW, "第一件做好了", None).await;
    let post = h.fr.st.lock().unwrap().room_posts[0].clone();
    assert_eq!((post["body"].as_str(), post["from_agent"].as_str()), (Some("第一件做好了"), Some(NEW)));
    worker_ok(&mut h.core, &second, T0 + 62_000).await;
    reboot(&mut h, T0 + 70_000).await;
    h.core.pull("test", T0 + 71_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1), "重開也不再交");
}

#[tokio::test]
async fn 舊版留下的位置_升級後照接_升級後才改名也不再交() {
    let mut h = asked(true).await;
    std::fs::remove_file(h.work.path().join("rooms-seats.json")).unwrap();
    reboot(&mut h, T0 + 10_000).await;
    h.core.pull("test", T0 + 11_000).await;
    rename(&mut h, T0 + 20_000).await;
    show(&h, NEW, &[2, 3]);
    h.core.pull("test", T0 + 21_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1));
}

#[tokio::test]
async fn 升級的那一次關著時改了名_舊的不再交_新的照交() {
    let mut h = asked(true).await;
    h.core.flush();
    std::fs::remove_file(h.work.path().join("rooms-seats.json")).unwrap();
    put_session(h.sessions.path(), 5000, NEW, "idle", 200);
    reboot(&mut h, T0 + 10_000).await;
    show(&h, NEW, &[2, 3]);
    h.core.pull("test", T0 + 11_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1));
}

#[tokio::test]
async fn 正在轉交時改名又重開_只補交一次() {
    let mut h = asked(false).await;
    h.core.flush();
    put_session(h.sessions.path(), 5000, NEW, "idle", 200);
    reboot(&mut h, T0 + 10_000).await;
    show(&h, NEW, &[2]);
    for i in 1..4 {
        h.core.pull("test", T0 + 10_000 + i).await;
    }
    assert_eq!(handed(&h, 2), 2);
}

#[tokio::test]
async fn 前一則還在轉交_後一則答完了_改名又重開只補前一則() {
    let mut h = asked(false).await;
    show(&h, OLD, &[2, 3]);
    h.core.pull("test", T0 + 1_000).await;
    let later = h.core.pending.iter().find(|p| p.room.as_ref().is_some_and(|r| r.seq == 3)).unwrap().id.clone();
    worker_ok(&mut h.core, &later, T0 + 2_000).await;
    h.core.on_reply(OLD, "後一則做好了", Some(later.clone())).await;
    h.core.pending.retain(|p| p.id != later);
    put_session(h.sessions.path(), 5000, NEW, "idle", 200);
    reboot(&mut h, T0 + 10_000).await;
    show(&h, NEW, &[2, 3]);
    h.core.pull("test", T0 + 11_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (2, 1));
}

#[tokio::test]
async fn 排順位的時候改名_時間到照樣交給它_只交一次() {
    let mut h = harness(&[(OLD, "idle")]).await;
    let ranked = |called: &str| rmsg(2, json!({"forMe": {called: true}, "body": "點名-2", "wake": {"rank": 2, "total": 2, "before": ["別人"]}}));
    h.fr.st.lock().unwrap().rooms = vec![room(vec![ranked(OLD)], json!([{"member": format!("T~{OLD}"), "read_seq": 1}]))];
    h.core.pull("test", T0).await;
    assert_eq!(handed(&h, 2), 0);
    rename(&mut h, T0 + 10_000).await;
    h.fr.st.lock().unwrap().rooms = vec![room(vec![ranked(NEW)], json!([{"member": format!("T~{NEW}"), "read_seq": 1}]))];
    for i in 1..6 {
        h.core.pull("test", T0 + 10_000 + i * 30_000).await;
        h.core.tick(T0 + 10_000 + i * 30_000 + 1).await;
    }
    assert_eq!(handed(&h, 2), 1);
}

#[tokio::test]
async fn 後台還寫著舊名字_點名照樣交給改名後的它() {
    let mut h = asked(true).await;
    rename(&mut h, T0 + 60_000).await;
    show(&h, OLD, &[2, 3]);
    h.core.pull("test", T0 + 61_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1));
}

#[tokio::test]
async fn 開著的時候改名_那一則還在轉交就重開_補交一次() {
    let mut h = asked(false).await;
    rename(&mut h, T0 + 1_000).await;
    show(&h, NEW, &[2]);
    h.core.pull("test", T0 + 2_000).await;
    assert_eq!(handed(&h, 2), 1);
    reboot(&mut h, T0 + 10_000).await;
    for i in 1..4 {
        h.core.pull("test", T0 + 10_000 + i).await;
    }
    assert_eq!(handed(&h, 2), 2);
}

#[tokio::test]
async fn 改名的同時換了夥伴編號_同一則不再交() {
    const MERGED: &str = "p_ffeeddccbbaa99887766";
    let mut h = asked(true).await;
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    reboot(&mut h, T0 + 30_000).await;
    h.core.pull("test", T0 + 31_000).await;
    let was = h.core.roster[0].partner_id.clone().unwrap().to_string();
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": [{"name": NEW, "partner_id": MERGED, "replaced": was}]}));
    rename(&mut h, T0 + 60_000).await;
    assert_eq!(h.core.roster[0].partner_id.as_ref().unwrap().to_string(), MERGED);
    show(&h, NEW, &[2, 3]);
    h.core.pull("test", T0 + 61_000).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1));
}

#[tokio::test]
async fn 升級那一次關著時改了名_名單還沒讀到就先拉信_同一則不再交() {
    let mut h = asked(true).await;
    h.core.flush();
    std::fs::remove_file(h.work.path().join("rooms-seats.json")).unwrap();
    put_session(h.sessions.path(), 5000, NEW, "idle", 200);
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 10_000);
    show(&h, NEW, &[2, 3]);
    h.core.pull("test", T0 + 10_001).await;
    assert!(!h.core.roster_ok);
    h.core.refresh_roster(T0 + 11_000).await;
    h.core.pull("test", T0 + 11_001).await;
    assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1));
}
