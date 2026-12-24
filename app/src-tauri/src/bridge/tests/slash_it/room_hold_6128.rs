use super::same_address_5903::{forwards, two, win, S0, S1};
use super::super::quota_it::quota_line;
use super::super::rooms_launch::{rmsg, set_rooms};
use super::*;
use crate::bridge::dup_session::HOLD_MAX_MS;

const ME: &str = "my-partner";
const MIN: u64 = 60_000;

fn say(seq: u64) -> Value {
    rmsg(seq, json!({"forMe": {ME: true}}))
}

fn ranked(seq: u64) -> Value {
    rmsg(seq, json!({"forMe": {ME: true}, "wake": {"rank": 2, "total": 2, "before": ["別人"]}}))
}

fn room_of(id: &str, msgs: Vec<Value>) -> Value {
    json!({"id": id, "name": "專案群", "last_seq": msgs.last().unwrap()["seq"], "mine": [{"member": format!("T~{ME}"), "read_seq": 1}], "messages": msgs})
}

fn put(h: &H, msgs: Vec<Value>) {
    set_rooms(h, vec![room_of("R1", msgs)]);
}

fn posts(h: &H) -> Vec<(String, String)> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| (p["room"].as_str().unwrap_or("").to_string(), p["body"].as_str().unwrap_or("").to_string())).collect()
}

fn holds(h: &H) -> usize {
    posts(h).iter().filter(|(_, b)| b.contains("先留著，還沒送給 my-partner") && b.contains("不用重新點名")).count()
}

fn cursor(h: &H, room: &str) -> u64 {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(h.work.path().join("rooms-cursor.json")).unwrap()).unwrap();
    v.as_object().unwrap().iter().find(|(k, _)| k.starts_with(room)).and_then(|(_, n)| n.as_u64()).unwrap()
}

fn close(h: &H, pid: u32) {
    std::fs::remove_file(h.sessions.path().join(format!("{pid}.json"))).unwrap();
}

fn reopen(h: &mut H, now: u64) {
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now);
    let dirs = OpsDirs { sessions: h.sessions.path().into(), status: h.core.cfg.status_dir.clone(), control: h.work.path().join("control"), projects: h.work.path().join("projects").into() };
    h.core.set_partner_ops(PartnerOps::new(h.core.relay.clone(), h.core.log.clone(), h.work.path().join("handoff"), Arc::new(Env { wait: 10_000 }), dirs, Arc::new(|_, _| false)));
}

async fn round(h: &mut H, now: u64) {
    h.core.refresh_roster(now).await;
    h.core.pull("test", now).await;
}

async fn drain(h: &mut H, now: u64) -> Vec<u64> {
    let mut got = vec![];
    for i in 0..8 {
        let at = now + i * 1_000;
        h.core.pull("test", at).await;
        h.core.tick(at).await;
        for seq in 2..10 {
            let id = crate::bridge::rooms::room_uuid("R1", seq, &format!("T~{ME}"));
            if !got.contains(&seq) && forwards(h).iter().any(|t| t.contains(&format!("id={id} "))) {
                got.push(seq);
                worker_ok(&mut h.core, &id, at + 10).await;
            }
        }
    }
    got
}

#[tokio::test]
async fn _6128_收件那扇讀不到訊息位址_先扣住_游標不前進_群組只說一次() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![say(2)]);
    h.core.pull("test", T0).await;
    assert!(forwards(&h).is_empty(), "不交給收發員：{:?}", forwards(&h));
    assert_eq!(cursor(&h, "R1"), 1, "游標停在這則前面");
    assert_eq!(holds(&h), 1, "{:?}", posts(&h));
    let text = posts(&h)[0].1.clone();
    assert!(text.starts_with("（收發室）群組訊息 #2 先留著") && !text.contains('@') && !text.contains("session") && !text.contains(".sock"), "{text}");
    for i in 1..30 {
        round(&mut h, T0 + i * 11 * MIN).await;
    }
    assert_eq!(posts(&h).len(), 1, "等的期間不洗版：{:?}", posts(&h));
    assert!(forwards(&h).is_empty() && cursor(&h, "R1") == 1);
}

#[tokio::test]
async fn _6128_逐字同名的兩扇_群組訊息也先扣住_剩一扇就送() {
    let mut h = rig(10_000).await;
    win(&h, 5020, "sid-x", ME, Some(S0));
    win(&h, 5021, "sid-y", ME, Some(S1));
    put(&h, vec![say(2)]);
    round(&mut h, T0).await;
    assert!(forwards(&h).is_empty() && holds(&h) == 1, "{:?} {:?}", forwards(&h), posts(&h));
    close(&h, 5021);
    round(&mut h, T0 + MIN).await;
    assert_eq!(forwards(&h).len(), 1, "{:?}", forwards(&h));
}

#[tokio::test]
async fn _6128_扣住時後面的訊息一起等_恢復後照原順序各送一次() {
    for closed in [true, false] {
        let mut h = two([Some(S0), None]).await;
        put(&h, vec![say(2)]);
        h.core.pull("test", T0).await;
        put(&h, vec![say(2), say(3), say(4)]);
        round(&mut h, T0 + 20 * MIN).await;
        assert!(forwards(&h).is_empty() && cursor(&h, "R1") == 1);
        assert_eq!(posts(&h).len(), 1, "後面的不另外說：{:?}", posts(&h));
        if closed { close(&h, 5020) } else { win(&h, 5021, "sid-y", ME, Some(S1)) }
        h.core.refresh_roster(T0 + 21 * MIN).await;
        assert_eq!(drain(&mut h, T0 + 21 * MIN).await, vec![2, 3, 4], "關掉另一扇={closed}");
        let to = if closed { "to=my-partner]".to_string() } else { format!("to=uds:{S1}]") };
        let f = forwards(&h);
        assert!(f.len() == 3 && f.iter().all(|t| t.contains(&to)), "{f:?}");
        assert_eq!((cursor(&h, "R1"), posts(&h).len()), (4, 1));
    }
}

#[tokio::test]
async fn _6128_滿六小時放棄這則並說明_後面的各算各的六小時() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![say(2)]);
    h.core.pull("test", T0).await;
    put(&h, vec![say(2), say(3)]);
    round(&mut h, T0 + 60 * MIN).await;
    round(&mut h, T0 + HOLD_MAX_MS - 1).await;
    assert_eq!((cursor(&h, "R1"), posts(&h).len()), (1, 1), "還沒滿就繼續等");
    round(&mut h, T0 + HOLD_MAX_MS).await;
    assert_eq!(cursor(&h, "R1"), 2, "滿了就跳過這則，後一則還在等");
    let p = posts(&h);
    assert_eq!(p.len(), 2, "後一則不再說一次先留著：{p:?}");
    assert!(p[1].1.contains("#2 轉交給 my-partner 沒有成功：那台電腦上一直有另一個視窗的名字和它分不出來") && p[1].1.contains("請重新點名"), "{p:?}");
    round(&mut h, T0 + 60 * MIN + HOLD_MAX_MS).await;
    assert_eq!(cursor(&h, "R1"), 3, "後一則從它進來那時起算，不是從前一則放棄後重新算");
    assert!(posts(&h)[2].1.contains("#3 轉交給 my-partner 沒有成功") && forwards(&h).is_empty(), "{:?}", posts(&h));
}

#[tokio::test]
async fn _6128_同時扣住好幾個群組_各群各說一次_恢復後都送到() {
    let mut h = two([Some(S0), None]).await;
    set_rooms(&h, vec![room_of("R1", vec![say(2)]), room_of("R2", vec![say(2)])]);
    h.core.pull("test", T0).await;
    let rooms: Vec<String> = posts(&h).into_iter().map(|(r, _)| r).collect();
    assert_eq!(rooms, ["R1", "R2"]);
    assert_eq!((cursor(&h, "R1"), cursor(&h, "R2")), (1, 1));
    close(&h, 5020);
    h.core.refresh_roster(T0 + MIN).await;
    drain(&mut h, T0 + MIN).await;
    assert_eq!((cursor(&h, "R1"), cursor(&h, "R2"), forwards(&h).len()), (2, 2, 2), "{:?}", forwards(&h));
}

#[tokio::test]
async fn _6128_被點名的那扇關掉_不改送給另一扇_在群組說沒送到() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![say(2)]);
    h.core.pull("test", T0).await;
    close(&h, 5021);
    round(&mut h, T0 + MIN).await;
    assert!(forwards(&h).is_empty(), "另一扇不是這個群組點名的那位：{:?}", forwards(&h));
    assert_eq!(cursor(&h, "R1"), 2);
    assert!(posts(&h).last().unwrap().1.contains("#2 轉交給 my-partner 沒有成功：它的視窗已經關掉"), "{:?}", posts(&h));
}

#[tokio::test]
async fn _6128_重開後接著扣住_不漏也不重送() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![say(2), say(3)]);
    h.core.pull("test", T0).await;
    reopen(&mut h, T0 + MIN);
    round(&mut h, T0 + MIN).await;
    assert!(forwards(&h).is_empty() && cursor(&h, "R1") == 1, "重開後不會趁機送出去：{:?}", forwards(&h));
    win(&h, 5021, "sid-y", ME, Some(S1));
    h.core.refresh_roster(T0 + 2 * MIN).await;
    assert_eq!(drain(&mut h, T0 + 2 * MIN).await, vec![2, 3]);
    assert_eq!(forwards(&h).len(), 2);
}

#[tokio::test]
async fn _6128_順位延遲的訊息到時間也扣住_等的時候不讀群組_不算失敗次數_滿六小時才放棄() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![ranked(2), ranked(3)]);
    h.core.pull("test", T0).await;
    assert_eq!((cursor(&h, "R1"), posts(&h).len()), (3, 0));
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(holds(&h), 1, "兩則只說一次：{:?}", posts(&h));
    let reads = h.fr.st.lock().unwrap().room_reads.len();
    for i in 0..200 {
        h.core.tick(T0 + 3 * MIN + i * MIN).await;
    }
    assert_eq!(h.fr.st.lock().unwrap().room_reads.len(), reads, "等的時候不讀群組");
    assert!(!h.core.log.has("gave up after repeated failures") && forwards(&h).is_empty());
    win(&h, 5021, "sid-y", ME, Some(S1));
    h.core.refresh_roster(T0 + 210 * MIN).await;
    assert_eq!(drain(&mut h, T0 + 210 * MIN).await, vec![2, 3], "恢復後照順序");
    assert!(h.fr.st.lock().unwrap().room_reads.iter().all(|r| r["receipts"] == "0"));
}

#[tokio::test]
async fn _6128_順位延遲的訊息扣滿六小時_說明後放棄() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![ranked(2)]);
    h.core.pull("test", T0).await;
    h.core.tick(T0 + 2 * MIN).await;
    h.core.tick(T0 + 2 * MIN + HOLD_MAX_MS).await;
    let p = posts(&h);
    assert!(p.len() == 2 && p[1].1.contains("等太久了"), "{p:?}");
    h.core.tick(T0 + 3 * MIN + HOLD_MAX_MS).await;
    assert!(posts(&h).len() == 2 && forwards(&h).is_empty());
}

#[tokio::test]
async fn _6128_扣住的本身是收發室說明_不再貼說明() {
    let mut h = two([Some(S0), None]).await;
    put(&h, vec![rmsg(2, json!({"forMe": {ME: true}, "body": "（收發室）群組訊息 #1 先留著"}))]);
    h.core.pull("test", T0).await;
    h.core.pull("test", T0 + HOLD_MAX_MS).await;
    assert!(posts(&h).is_empty() && forwards(&h).is_empty(), "{:?}", posts(&h));
    assert_eq!(cursor(&h, "R1"), 2);
}

#[tokio::test]
async fn _6128_額度試送碰到扣住的群組訊息_不當成收發員壞掉_換下一封試送() {
    const TQ: u64 = T0 + 230 * 86_400_000;
    let mut h = two([Some(S0), None]).await;
    let resets = TQ / 1000 + 3 * 3600;
    h.core.on_worker_line(quota_line(resets), T0).await;
    put(&h, vec![say(2)]);
    h.core.pull("test", TQ + 1_000).await;
    h.fr.put(mail(3, json!({"to_agent": "T-乙"})));
    h.core.pull("test", TQ + 2_000).await;
    assert!(h.said().iter().all(|t| !t.contains("內文-3")), "額度沒重置，先扣住");
    for i in 0..4 {
        h.core.tick(TQ + 61 * MIN + i * 5_000).await;
    }
    assert!(!h.core.log.has("quota probe miss"), "{:?}", h.core.log.recent());
    assert_eq!(h.said().iter().filter(|t| t.contains("內文-3")).count(), 1, "換信試送：{:?}", h.said());
    assert_eq!(holds(&h), 1, "{:?}", posts(&h));
}
