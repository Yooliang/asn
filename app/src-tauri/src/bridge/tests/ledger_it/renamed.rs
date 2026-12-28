use super::super::quota_it::quota_line;
use super::super::rooms_launch::{rmsg, room};
use super::*;

const OLD: &str = "T-視窗甲";
const NEW: &str = "T-新名字";

fn show(h: &H, called: &str, seqs: &[u64]) {
    let msgs = seqs.iter().map(|s| rmsg(*s, json!({ "forMe": { called: true }, "body": format!("點名-{s}") }))).collect();
    h.fr.st.lock().unwrap().rooms = vec![room(msgs, json!([{ "id": "p:p_aaaaaaaaaaaaaaaaaaaa", "member": format!("T~{called}"), "read_seq": 1 }]))];
}

fn handed(h: &H, seq: u64) -> usize {
    h.said().iter().filter(|s| s.contains(&format!("\n點名-{seq}\n"))).count()
}

async fn rename(h: &mut H, now: u64) {
    put_session(h.sessions.path(), 5000, NEW, "busy", 200);
    h.core.refresh_roster(now).await;
}

async fn asked(on: bool, sent: bool) -> H {
    let mut h = harness(&[(OLD, "idle")]).await;
    h.fr.st.lock().unwrap().dm.on = on;
    show(&h, OLD, &[2]);
    h.core.pull("startup", T0).await;
    if sent {
        let id = h.core.pending[0].id.clone();
        worker_ok(&mut h.core, &id, T0 + 1_000).await;
        h.core.pull("poll", T0 + 2_000).await;
    }
    assert_eq!(handed(&h, 2), 1);
    h
}

#[tokio::test]
async fn _5162_群組_還沒回話就改名_同一則不再交_之後的照交_重開也一樣() {
    for on in [false, true] {
        let mut h = asked(on, true).await;
        rename(&mut h, T0 + 60_000).await;
        show(&h, NEW, &[2, 3]);
        h.core.pull("poll", T0 + 61_000).await;
        assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1), "帳本 {on}");
        let second = h.core.pending.iter().find(|p| p.state == State::Forwarding).unwrap().id.clone();
        worker_ok(&mut h.core, &second, T0 + 62_000).await;
        h.core.flush();
        let mut h = h.reopened(T0 + 70_000).await;
        h.core.pull("startup", T0 + 71_000).await;
        h.core.pull("poll", T0 + 72_000).await;
        assert!(h.said().is_empty(), "帳本 {on}");
    }
}

#[tokio::test]
async fn _5162_群組_正在轉交時改名_開著不重交_重開只補交一次() {
    for on in [false, true] {
        let mut h = asked(on, false).await;
        rename(&mut h, T0 + 1_000).await;
        show(&h, NEW, &[2]);
        for i in 0..3 {
            h.core.pull("poll", T0 + 2_000 + i).await;
        }
        assert_eq!(handed(&h, 2), 1, "帳本 {on}");
        h.core.flush();
        let mut h = h.reopened(T0 + 10_000).await;
        for i in 1..4 {
            h.core.pull("poll", T0 + 10_000 + i).await;
        }
        assert_eq!(handed(&h, 2), 1, "帳本 {on}");
    }
}

#[tokio::test]
async fn _5162_群組_關著時改了名_轉交到一半的只補交一次_做完的不交() {
    for (on, sent) in [(false, false), (true, false), (false, true), (true, true)] {
        let mut h = asked(on, sent).await;
        h.core.flush();
        put_session(h.sessions.path(), 5000, NEW, "idle", 200);
        let mut h = h.reopened(T0 + 10_000).await;
        show(&h, NEW, &[2, 3]);
        for i in 1..4 {
            h.core.pull("poll", T0 + 10_000 + i).await;
        }
        assert_eq!((handed(&h, 2), handed(&h, 3)), (usize::from(!sent), 1), "帳本 {on} 做完 {sent}");
    }
}

#[tokio::test]
async fn _5162_群組_改名後額度用完_點名先扣住_恢復後交一次() {
    for on in [false, true] {
        let mut h = asked(on, true).await;
        rename(&mut h, T0 + 10_000).await;
        show(&h, NEW, &[2]);
        h.core.pull("poll", T0 + 11_000).await;
        let reset = T0 / 1000 + 3600;
        h.core.on_worker_line(quota_line(reset), T0 + 12_000).await;
        show(&h, NEW, &[2, 3]);
        h.core.pull("poll", T0 + 13_000).await;
        h.core.pull("poll", T0 + 14_000).await;
        assert_eq!(handed(&h, 3), 0, "帳本 {on}");
        assert_eq!(h.core.log.count("#3 member=T~T-新名字 held for quota"), 1, "帳本 {on}");
        let book = std::fs::read_to_string(h.ledger().join("rooms/R1.ledger.jsonl")).unwrap_or_default();
        let claimed = book.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).filter(|e| e["seq"] == 3 && e["e"] == "claimed").count();
        assert_eq!(claimed, usize::from(on), "扣住的那一則已經領走，夥伴自己不會再領一次");
        let back = reset * 1000 + 120_000;
        for i in 0..4 {
            h.core.tick(back + i * 1_000).await;
            h.core.pull("poll", back + i * 1_000 + 1).await;
        }
        assert_eq!((handed(&h, 2), handed(&h, 3)), (1, 1), "帳本 {on}");
    }
}
