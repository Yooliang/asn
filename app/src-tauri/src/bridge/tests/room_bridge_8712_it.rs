use super::quota_it::{quota_line, HOUR, RESETS_S, TQ};
use super::room_net_it::dead;
use super::rooms_launch::{restart, rmsg, room, set_rooms};
use super::*;
use crate::bridge::mail::quota_late_line;

const OLD: &str = "T-小明";
const NEW: &str = "T-小寶";
const H8: u64 = 8 * HOUR;

fn called(seq: u64, who: &str) -> Value {
    rmsg(seq, json!({"forMe": {who: true}}))
}

fn seated(h: &H, msgs: Vec<Value>, who: &[&str]) {
    let mine: Vec<Value> = who.iter().map(|w| json!({"member": format!("T~{w}"), "read_seq": 1})).collect();
    set_rooms(h, vec![room(msgs, json!(mine))]);
}

fn posts(h: &H) -> Vec<(String, String)> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| (p["from_agent"].as_str().unwrap_or("").to_string(), p["body"].as_str().unwrap_or("").to_string())).collect()
}

fn by(who: &str, body: &str) -> (String, String) {
    (who.to_string(), body.to_string())
}

async fn rename(h: &mut H, pid: u32, to: &str, now: u64) {
    put_session(h.sessions.path(), pid, to, "idle", 300);
    h.core.refresh_roster(now).await;
}

async fn kept(windows: &[(&str, &str)]) -> H {
    let mut h = harness(windows).await;
    let names: Vec<&str> = windows.iter().map(|w| w.0).collect();
    seated(&h, vec![called(2, OLD)], &names);
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &id, T0 + 1).await;
    let live = std::mem::replace(&mut h.core.relay, dead());
    h.core.on_worker_line(res(&reply_block(OLD, "報價整理好了")), T0 + 2).await;
    h.core.relay = live;
    assert_eq!((h.core.room_outbox_len(), posts(&h).len()), (1, 0));
    h
}

#[tokio::test]
async fn _8712_斷線留著的群組回答_等的時候改名_用新名字貼() {
    let mut h = kept(&[(OLD, "idle")]).await;
    rename(&mut h, 5000, NEW, T0 + 1_000).await;
    seated(&h, vec![called(2, NEW)], &[NEW]);
    h.core.pull("test", T0 + 2_000).await;
    h.core.room_outbox_tick(T0 + 20_000).await;
    assert_eq!(posts(&h), [by(NEW, "報價整理好了")]);
}

#[tokio::test]
async fn _8712_留著的回答_重開後才改名_舊版留下的也一樣_用新名字貼() {
    for old_file in [false, true] {
        let mut h = kept(&[(OLD, "idle")]).await;
        if old_file {
            let file = h.work.path().join("room-reply-outbox.json");
            let mut items: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
            items[0].as_object_mut().unwrap().remove("who");
            std::fs::write(&file, json!(items).to_string()).unwrap();
        }
        put_session(h.sessions.path(), 5000, NEW, "idle", 300);
        restart(&mut h, T0 + 5_000).await;
        seated(&h, vec![called(2, NEW)], &[NEW]);
        h.core.pull("test", T0 + 6_000).await;
        h.core.room_outbox_tick(T0 + 20_000).await;
        assert_eq!(posts(&h), [by(NEW, "報價整理好了")], "舊版的檔：{old_file}");
    }
}

#[tokio::test]
async fn _8712_後台已經換成新名字_還沒重讀群組就先貼_照樣貼得進去() {
    let mut h = kept(&[(OLD, "idle")]).await;
    rename(&mut h, 5000, NEW, T0 + 1_000).await;
    seated(&h, vec![called(2, NEW)], &[NEW]);
    h.fr.st.lock().unwrap().room_names = vec![NEW.to_string()];
    h.core.room_outbox_tick(T0 + 20_000).await;
    assert_eq!((posts(&h), h.core.room_outbox_len()), (vec![by(NEW, "報價整理好了")], 0));
}

#[tokio::test]
async fn _8712_後台不認得這個名字_也沒有改名_照舊告訴視窗一次() {
    let mut h = kept(&[(OLD, "idle")]).await;
    h.fr.st.lock().unwrap().room_names = vec!["別人".to_string()];
    let before = h.said().len();
    h.core.room_outbox_tick(T0 + 20_000).await;
    let told = h.said()[before..].iter().filter(|s| s.contains("回信沒有送出去")).count();
    assert_eq!((told, posts(&h).len(), h.core.room_outbox_len()), (1, 0, 0));
}

#[tokio::test]
async fn _8712_兩位互換名字_留著的回答用原本那位貼_貼不進去也只告訴他() {
    for refused in [false, true] {
        let mut h = kept(&[(OLD, "idle"), (NEW, "idle")]).await;
        put_session(h.sessions.path(), 5000, NEW, "idle", 300);
        rename(&mut h, 5001, OLD, T0 + 1_000).await;
        seated(&h, vec![called(2, NEW)], &[NEW, OLD]);
        h.core.pull("test", T0 + 2_000).await;
        h.fr.st.lock().unwrap().room_post_status = if refused { 500 } else { 0 };
        let before = h.said().len();
        h.core.room_outbox_tick(T0 + 20_000).await;
        assert_eq!(posts(&h), [by(NEW, "報價整理好了")]);
        let told: Vec<String> = h.said()[before..].iter().filter(|s| s.contains("回信沒有送出去")).cloned().collect();
        assert_eq!(told.len(), usize::from(refused), "{told:?}");
        assert!(told.iter().all(|s| s.lines().next().unwrap().contains(NEW)), "{told:?}");
    }
}

#[tokio::test]
async fn _8712_正在轉交時改名_接著額度用完_恢復後用新名字重讀再交() {
    let mut h = harness(&[(OLD, "idle")]).await;
    seated(&h, vec![called(2, OLD)], &[OLD]);
    h.core.pull("test", TQ).await;
    rename(&mut h, 5000, NEW, TQ + 100).await;
    seated(&h, vec![called(2, NEW)], &[NEW]);
    h.core.pull("test", TQ + 200).await;
    h.core.on_worker_line(quota_line(RESETS_S), TQ + 1_000).await;
    let (said, read) = (h.said().len(), h.fr.st.lock().unwrap().room_reads.len());
    h.core.tick(TQ + 1_000 + HOUR).await;
    assert_eq!(h.said().len(), said + 1);
    let names: Vec<Value> = h.fr.st.lock().unwrap().room_reads[read..].iter().map(|r| r["as_agent"].clone()).collect();
    assert!(!names.is_empty() && names.iter().all(|n| n == NEW), "{names:?}");
}

#[tokio::test]
async fn _8712_留著的失敗說明_等的時候改名_用新名字貼() {
    let mut h = harness(&[(OLD, "idle")]).await;
    seated(&h, vec![called(2, OLD)], &[OLD]);
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    h.fr.st.lock().unwrap().room_post_status = 503;
    h.core.on_worker_line(res(&format!("FAIL {id} 原因")), T0 + 1).await;
    assert_eq!(h.core.room_outbox_len(), 1);
    rename(&mut h, 5000, NEW, T0 + 1_000).await;
    seated(&h, vec![called(2, NEW)], &[NEW]);
    h.core.pull("test", T0 + 2_000).await;
    h.fr.st.lock().unwrap().room_post_status = 0;
    h.core.room_outbox_tick(T0 + 200_000).await;
    assert_eq!((posts(&h).last().unwrap().0.as_str(), h.core.room_outbox_len()), (NEW, 0));
}

async fn renumbered(h: &mut H, now: u64) {
    let was = h.core.roster[0].partner_id.clone().unwrap().to_string();
    let to = "p_ffeeddccbbaa99887766";
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": [{"name": NEW, "partner_id": to, "replaced": was}]}));
    rename(h, 5000, NEW, now).await;
    assert_eq!(h.core.roster[0].partner_id.as_ref().unwrap().to_string(), to);
    seated(h, vec![called(2, NEW)], &[NEW]);
    h.core.pull("test", now + 1_000).await;
}

#[tokio::test]
async fn _8712_留著的回答_改名的同時換了夥伴編號_照樣用新名字貼() {
    let mut h = kept(&[(OLD, "idle")]).await;
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    restart(&mut h, T0 + 5_000).await;
    h.core.pull("test", T0 + 6_000).await;
    renumbered(&mut h, T0 + 10_000).await;
    h.core.room_outbox_tick(T0 + 20_000).await;
    assert_eq!(posts(&h), [by(NEW, "報價整理好了")]);
}

#[tokio::test]
async fn _8712_背景和定時工作_改名的同時換了夥伴編號_結果照樣用新名字貼() {
    use crate::bridge::engines::{acp_worker::OLD_TIMER, EngineEvent};
    let mut h = harness(&[(OLD, "idle")]).await;
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    restart(&mut h, T0 + 100).await;
    seated(&h, vec![called(2, OLD)], &[OLD]);
    h.core.pull("test", T0 + 200).await;
    let id = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &id, T0 + 300).await;
    h.core.pending[0].channel = true;
    h.core.on_engine_event(EngineEvent::Timer { task: "每日".into(), asked_by: Some(id.clone()) }, T0 + 400).await;
    h.core.on_worker_line(res(&reply_block(OLD, "先回一句")), T0 + 500).await;
    h.core.tick(T0 + 700_000).await;
    assert!(h.core.pending.is_empty());
    renumbered(&mut h, T0 + 710_000).await;
    for (id, text) in [(id, "背景的結果"), (format!("{OLD_TIMER}每日"), "定時的結果")] {
        h.core.on_engine_event(EngineEvent::Later { from: NEW.into(), id, text: text.into() }, T0 + 720_000).await;
    }
    assert_eq!(posts(&h), [by(OLD, "先回一句"), by(NEW, "背景的結果"), by(NEW, "定時的結果")]);
}

#[tokio::test]
async fn _8712_交出去後改名_又卡在確認框_說明用新名字貼() {
    let mut h = harness(&[(OLD, "idle")]).await;
    seated(&h, vec![called(2, OLD)], &[OLD]);
    h.core.pull("test", T0).await;
    let id = h.core.pending[0].id.clone();
    super::gate_it::send_to(&mut h.core, &id, OLD, "toolu_2", T0 + 1).await;
    rename(&mut h, 5000, NEW, T0 + 1_000).await;
    seated(&h, vec![called(2, NEW)], &[NEW]);
    h.core.pull("test", T0 + 2_000).await;
    h.core.on_worker_line(super::gate_it::held_line(OLD), T0 + 3_000).await;
    let got = posts(&h);
    assert_eq!((got.len(), got[0].0.as_str()), (1, NEW), "{got:?}");
}

fn second(seq: u64) -> Value {
    rmsg(seq, json!({"forMe": {OLD: true}, "wake": {"rank": 2, "total": 2, "before": ["小美"]}}))
}

async fn queued(now: u64) -> H {
    let mut h = harness(&[(OLD, "idle")]).await;
    seated(&h, vec![second(2)], &[OLD]);
    h.core.pull("test", now).await;
    assert!(h.said().is_empty());
    h
}

#[tokio::test]
async fn _8712_時間往回調_第二順位照原本等一分鐘_不多等幾小時_也不搶在前面() {
    let mut h = queued(T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + 1_000).await;
    assert!(h.said().is_empty(), "還是要讓前面那位先答");
    h.core.tick(T0 + 60_000).await;
    assert_eq!(h.said().len(), 1);
}

#[tokio::test]
async fn _8712_關著的時候時間調回來_重開後第二順位也只等一分鐘() {
    let mut h = queued(T0 + H8).await;
    restart(&mut h, T0).await;
    h.core.trim_waits(T0);
    h.core.tick(T0 + 1_000).await;
    assert!(h.said().is_empty());
    h.core.tick(T0 + 60_000).await;
    assert_eq!(h.said().len(), 1);
}

#[tokio::test]
async fn _8712_轉交失敗等著再試時時間往回調_半分鐘後就再試() {
    let mut h = queued(T0 + H8).await;
    h.sink.down.store(true, Ordering::SeqCst);
    h.core.tick(T0 + H8 + 60_000).await;
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + 30_000).await;
    assert_eq!(h.said().len(), 1);
}

#[tokio::test]
async fn _8712_時間往回調_留著的群組回答下一輪就貼_滿一天照樣放棄() {
    for back in [true, false] {
        let mut h = harness(&[(OLD, "idle")]).await;
        seated(&h, vec![called(2, OLD)], &[OLD]);
        h.core.pull("test", T0 + H8).await;
        let id = h.core.pending[0].id.clone();
        worker_ok(&mut h.core, &id, T0 + H8 + 1).await;
        let live = std::mem::replace(&mut h.core.relay, dead());
        h.core.on_worker_line(res(&reply_block(OLD, "整理好了")), T0 + H8 + 2).await;
        h.core.clock_back(H8, T0);
        if back {
            h.core.relay = live;
            h.core.room_outbox_tick(T0 + 1_000).await;
            assert_eq!(posts(&h), [by(OLD, "整理好了")]);
        } else {
            h.core.room_outbox_tick(T0 + 24 * HOUR + 1_000).await;
            assert_eq!(h.core.room_outbox_len(), 0);
        }
    }
}

#[tokio::test]
async fn _8712_額度扣著時時間往回調_抬頭不寫還沒到的時間() {
    let mut h = harness(&[(OLD, "idle")]).await;
    h.core.on_worker_line(quota_line(RESETS_S + 8 * 3_600), TQ + H8).await;
    seated(&h, vec![called(2, OLD)], &[OLD]);
    h.core.pull("test", TQ + H8 + 1_000).await;
    h.core.clock_back(H8, TQ);
    h.core.tick(TQ + 1_000).await;
    let said = h.said();
    assert_eq!(said.len(), 1);
    assert!(said[0].contains(&quota_late_line(TQ)), "{}", said[0]);
}

#[tokio::test]
async fn _8712_時間往回調_群組的失敗說明不會幾小時都不貼() {
    let mut h = harness(&[(OLD, "idle")]).await;
    for (seq, at) in [(2, T0 + H8), (3, T0 + HOUR)] {
        seated(&h, vec![called(seq, OLD)], &[OLD]);
        h.core.pull("test", at).await;
        let id = h.core.pending[0].id.clone();
        h.core.on_worker_line(res(&format!("FAIL {id} 原因")), at + 1).await;
        if seq == 2 {
            h.core.clock_back(H8, T0);
        }
    }
    assert_eq!(posts(&h).len(), 2);
}

fn listed(text: &str) -> Vec<u64> {
    let block = text.split("---- 延遲期間新到的").nth(1).unwrap_or("");
    block.lines().filter_map(|l| l.strip_prefix('#')?.split(' ').next()?.parse().ok()).collect()
}

fn grown(first: Value, last: u64, mine: &[u64]) -> Vec<Value> {
    let rest = (3..=last).map(|n| if mine.contains(&n) { rmsg(n, json!({"from": format!("T~{OLD}")})) } else { rmsg(n, json!({})) });
    std::iter::once(first).chain(rest).collect()
}

async fn waited(last: u64, mine: &[u64]) -> String {
    let mut h = queued(T0).await;
    seated(&h, grown(second(2), last, mine), &[OLD]);
    h.core.tick(T0 + 60_000).await;
    let said = h.said();
    assert_eq!(said.len(), 1);
    said[0].clone()
}

#[tokio::test]
async fn _8712_等的時候新到超過一百則_交給它的是最新的二十則() {
    let text = waited(260, &[255]).await;
    assert_eq!(listed(&text), (240..=260).filter(|n| *n != 255).collect::<Vec<_>>(), "{text}");
    assert!(text.contains("延遲期間新到的約 257 則（舊→新）") && text.contains("（共約 257 則，只列最後 20 則）"), "{text}");
    let text = waited(150, &[]).await;
    assert_eq!(listed(&text), (131..=150).collect::<Vec<_>>());
    assert!(text.contains("（共 148 則，只列最後 20 則）"), "{text}");
    let text = waited(101, &[]).await;
    assert_eq!((listed(&text), text.contains("（共 99 則，只列最後 20 則）")), ((82..=101).collect(), true));
}

#[tokio::test]
async fn _8712_額度扣著時新到兩百多則_三次點名都交到_各一次_都附最新的() {
    let mut h = harness(&[(OLD, "idle")]).await;
    h.core.on_worker_line(quota_line(RESETS_S), TQ).await;
    let asks = [2u64, 150, 255];
    let msgs = (2..=260).map(|n| if asks.contains(&n) { called(n, OLD) } else { rmsg(n, json!({})) }).collect();
    seated(&h, msgs, &[OLD]);
    h.core.pull("test", TQ + 1_000).await;
    assert!(h.said().is_empty());
    h.core.tick(TQ + 1_000 + HOUR).await;
    let id = h.core.pending[0].id.clone();
    worker_ok(&mut h.core, &id, TQ + 2_000 + HOUR).await;
    for i in 1..4 {
        h.core.pull("test", TQ + 2_000 + HOUR + i * 10_000).await;
        h.core.tick(TQ + 2_001 + HOUR + i * 10_000).await;
    }
    let said = h.said();
    let got: Vec<u64> = said.iter().filter_map(|t| t.split("from=W/W-政策 #").nth(1)?.split(' ').next()?.parse().ok()).collect();
    assert_eq!(got, asks);
    assert_eq!(said.iter().map(|t| listed(t).last().copied()).collect::<Vec<_>>(), [Some(260); 3]);
    assert_eq!(listed(&said[2]), (256..=260).collect::<Vec<_>>());
}

#[tokio::test]
async fn _8712_最新那幾則讀不到_先不交_半分鐘後再試() {
    let mut h = queued(T0).await;
    seated(&h, grown(second(2), 260, &[]), &[OLD]);
    h.fr.st.lock().unwrap().room_tail_fails = 1;
    h.core.tick(T0 + 60_000).await;
    assert!(h.said().is_empty());
    h.core.tick(T0 + 90_000).await;
    assert_eq!(listed(&h.said()[0]).last(), Some(&260));
}
