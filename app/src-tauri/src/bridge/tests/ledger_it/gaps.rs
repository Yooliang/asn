use super::*;
use crate::bridge::rooms::room_uuid;
use crate::ledger_desk::ledger_read;
use crate::ledger_files::Ledger;
use crate::ledger_hand::ledger_take;

const ME: &str = "u:3cda66252c34";

fn acting(h: &H, on_said: impl Fn(usize) + Send + 'static) {
    *h.sink.on_said.lock().unwrap() = Some(Box::new(on_said));
}

fn times(said: &[String], what: &str) -> usize {
    said.iter().filter(|t| t.contains(what)).count()
}

fn swap(file: &std::path::Path, aside: &std::path::Path) {
    std::fs::rename(file, aside).unwrap();
    std::fs::create_dir(file).unwrap();
}

fn put_back(file: &std::path::Path, aside: &std::path::Path) {
    std::fs::remove_dir(file).unwrap();
    std::fs::rename(aside, file).unwrap();
}

#[tokio::test]
async fn _5162_這台也列出本人的座位_只管夥伴的_照樣走帳本() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙"), (ME, "")]);
    h.group(group(6, &["T~T-乙", &format!("~{ME}")], &[(5, "T-乙"), (6, ME)]));
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", T0 + 2).await;
    assert_eq!(h.said().len(), 2);
    assert_eq!(h.events(), [("claimed".to_string(), 1)]);
    let group = std::fs::read_to_string(h.ledger().join("rooms").join(format!("{GROUP}.ledger.jsonl"))).unwrap();
    assert!(group.contains(HER) && !group.contains(ME), "{group}");
    assert!(!h.core.log.has("not usable"));
}

#[tokio::test]
async fn _5162_後來才加入的夥伴_加入前寄給他的那幾封補得回來_各交一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say_to(HIM, 1, letter(1, json!({ "to_agent": "T-甲" })));
    h.fr.say_to(HIM, 2, letter(2, json!({ "to_agent": "T-甲" })));
    h.fr.say(3, letter(3, json!({})));
    h.core.pull("poll", T0 + 2).await;
    assert_eq!((h.said().len(), h.state()["written_seq"].as_u64()), (1, Some(3)));
    h.fr.st.lock().unwrap().dm.rooms.get_mut(ROOM).unwrap().seats.insert(HIM.into(), DmSeat { label: "T-甲".into(), ..Default::default() });
    h.core.pull("poll", T0 + 3).await;
    h.core.pull("poll", T0 + 4).await;
    for n in 1..=3 {
        assert_eq!(times(&h.said(), &format!("id={} ", uid(n))), 1, "第 {n} 封");
    }
    assert_eq!(h.events().len(), 3, "三封都走帳本：{:?}", h.events());
    assert!(!h.core.log.has("not usable"));
}

#[tokio::test]
async fn _5162_群組點名還沒回話就重開_第一次又送不進去_留著等下一輪_不漏不重() {
    for on in [false, true] {
        let mut h = harness(&TWO).await;
        h.fr.st.lock().unwrap().dm.on = on;
        h.group(group(8, &BOTH, &[(5, "T-乙"), (7, "T-乙")]));
        h.core.pull("startup", T0 + 1).await;
        assert_eq!(h.said().len(), 2);
        let mut h = h.reopened(T0 + 60_000).await;
        h.sink.down.store(true, Ordering::SeqCst);
        h.core.pull("startup", T0 + 60_000).await;
        assert!(h.said().is_empty());
        h.sink.down.store(false, Ordering::SeqCst);
        for i in 1..=3 {
            h.core.pull("poll", T0 + 60_000 + i).await;
        }
        assert_eq!((times(&h.said(), "\n序號：#5\n"), times(&h.said(), "\n序號：#7\n")), (1, 1), "帳本 {on}：{:?}", h.said());
    }
}

const BOTH: [&str; 2] = ["T~T-甲", "T~T-乙"];

#[tokio::test]
async fn _5162_本機帳本從中間開始_群組前文照樣是完整的那幾則() {
    let (mut old, mut new) = (harness(&TWO).await, harness(&TWO).await);
    for (h, on) in [(&mut old, false), (&mut new, true)] {
        h.fr.st.lock().unwrap().dm.on = on;
        let mut g = group(30, &["T~T-乙"], &[(22, "T-乙")]);
        g["mine"] = json!([{ "member": "T~T-乙", "read_seq": 20 }]);
        h.group(g);
        h.core.pull("startup", T0 + 1).await;
        assert_eq!(h.said().len(), 1);
    }
    assert!(new.texts() == old.texts(), "走帳本的\n{}\n舊路的\n{}", new.texts().join("\n"), old.texts().join("\n"));
}

#[tokio::test]
async fn _5162_同一輪裡後面那封剛好被夥伴自己領走_收發室就不再交() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.fr.say(2, letter(2, json!({})));
    let ledger = Ledger::at(&h.work.path().join("ledger-home"));
    acting(&h, move |n| {
        if n == 1 {
            assert_eq!(ledger_take(&ledger, &json!({ "room": ROOM }), HER, 2, "herself", T0 as i64 + 2)["ok"], true);
        }
    });
    h.core.pull_mail("bell-mail", T0 + 2).await;
    h.core.pull("poll", T0 + 3).await;
    let said = h.said();
    assert_eq!((times(&said, &uid(1)), times(&said, &uid(2))), (1, 0), "{said:?}");
}

#[tokio::test]
async fn _5162_做完了還沒報到後台_那個對話又讀不到_退回信箱也不再交一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    h.fr.st.lock().unwrap().dm.fail = vec!["room_ack".into(), "room_read".into()];
    worker_ok(&mut h.core, &uid(1), T0 + 2).await;
    h.fr.say(2, letter(2, json!({})));
    h.core.pull("poll", T0 + 3).await;
    assert!(h.core.log.has("not usable, its mail comes from the inbox"));
    assert_eq!((times(&h.said(), &format!("id={} ", uid(1))), times(&h.said(), &format!("id={} ", uid(2)))), (1, 1), "{:?}", h.said());
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    assert_eq!(times(&h.said(), &format!("id={} ", uid(1))), 0, "重開後也一樣：{:?}", h.said());
}

#[tokio::test]
async fn _5162_本機記不進做完_改走原本的確認_好了也不再交() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    let (file, aside) = (h.ledger().join("rooms").join(format!("{ROOM}.ledger.jsonl")), h.work.path().join("aside"));
    swap(&file, &aside);
    worker_ok(&mut h.core, &uid(1), T0 + 2).await;
    assert_eq!(h.fr.st.lock().unwrap().acked, [uid(1)]);
    put_back(&file, &aside);
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    h.core.pull("poll", T0 + 60_001).await;
    assert!(h.said().is_empty(), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_群組點名交了_本機一時記不進做完_下一輪補記_不再交一次() {
    let mut h = harness(&TWO).await;
    h.fr.st.lock().unwrap().dm.on = true;
    h.group(group(6, &BOTH, &[(5, "T-乙")]));
    let (file, aside) = (h.ledger().join("rooms").join(format!("{GROUP}.ledger.jsonl")), h.work.path().join("aside"));
    let (at, to) = (file.clone(), aside.clone());
    acting(&h, move |_| swap(&at, &to));
    h.core.pull("startup", T0 + 1).await;
    assert!(h.core.log.has("cannot be marked done in the ledger"));
    put_back(&file, &aside);
    worker_ok(&mut h.core, &room_uuid(GROUP, 5, "T~T-乙"), T0 + 2).await;
    h.core.pull("poll", T0 + 3).await;
    h.core.pull("poll", T0 + 4).await;
    assert_eq!(times(&h.said(), "群組第 5 則"), 1);
    assert!(std::fs::read_to_string(&file).unwrap().contains("\"done\""));
}

#[tokio::test]
async fn _5162_群組點名交了_本機一直記不進做完_後台也讀不到_等回覆等到逾時以後_下一輪和重開都不再交() {
    let mut h = harness(&TWO).await;
    h.fr.st.lock().unwrap().dm.on = true;
    h.group(group(6, &["T~T-乙"], &[(5, "T-乙")]));
    let (file, aside) = (h.ledger().join("rooms").join(format!("{GROUP}.ledger.jsonl")), h.work.path().join("aside"));
    let (at, to, st) = (file.clone(), aside.clone(), h.fr.st.clone());
    acting(&h, move |n| {
        if n == 1 {
            swap(&at, &to);
            st.lock().unwrap().dm.fail = vec!["room_read".into()];
        }
    });
    h.core.pull("startup", T0 + 1).await;
    worker_ok(&mut h.core, &room_uuid(GROUP, 5, "T~T-乙"), T0 + 2).await;
    (h.core.cfg.reply_timeout_ms, h.core.cfg.late_keep_ms) = (1_000, 1_000);
    h.core.tick(T0 + 5_000).await;
    h.core.tick(T0 + 10_000).await;
    assert!(!std::fs::read_to_string(h.work.path().join("pending.json")).unwrap_or_default().contains(&room_uuid(GROUP, 5, "T~T-乙")));
    put_back(&file, &aside);
    h.fr.st.lock().unwrap().dm.fail.clear();
    h.core.pull("poll", T0 + 11_000).await;
    h.core.pull("poll", T0 + 12_000).await;
    assert_eq!(times(&h.said(), "群組第 5 則"), 1);
    let mut h = h.reopened(T0 + 60_000).await;
    h.core.pull("startup", T0 + 60_000).await;
    h.core.pull("poll", T0 + 61_000).await;
    assert!(h.said().is_empty(), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_做完了還沒報到後台_帳本檔又壞了_退回信箱也不再交一次() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({ "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    h.fr.st.lock().unwrap().dm.fail = vec!["room_ack".into(), "room_read".into()];
    worker_ok(&mut h.core, &uid(1), T0 + 3).await;
    assert_eq!(h.events().last().unwrap(), &("done".to_string(), 1));
    let file = h.ledger().join("rooms").join(format!("{ROOM}.ledger.jsonl"));
    swap(&file, &h.work.path().join("aside"));
    h.fr.say(2, letter(2, json!({ "expects_reply": false })));
    h.core.pull("poll", T0 + 4).await;
    h.core.pull("poll", T0 + 5).await;
    assert!(h.core.log.has("not usable, its mail comes from the inbox"));
    assert_eq!((times(&h.said(), &format!("id={} ", uid(1))), times(&h.said(), &format!("id={} ", uid(2)))), (1, 1), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_從第三則起才看得到的夥伴_一登記就記著_帳本不露出更早的信() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    for n in 1..=4 {
        h.fr.say(n, letter(n as u32, json!({})));
    }
    {
        let mut st = h.fr.st.lock().unwrap();
        let her = st.dm.rooms.get_mut(ROOM).unwrap().seats.get_mut(HER).unwrap();
        *her = DmSeat { label: "T-乙".into(), from: 2, read: 4, delivered: 4, done: vec![1, 2, 3, 4] };
    }
    h.core.pull("startup", T0 + 1).await;
    assert_eq!((h.state()["written_seq"].as_u64(), h.state()["seats"][HER]["visible_from_seq"].as_u64()), (Some(4), Some(2)), "已經是最新，一頁都不用讀");
    h.fr.st.lock().unwrap().dm.rooms.get_mut(ROOM).unwrap().seats.insert(HIM.into(), DmSeat { label: "T-甲".into(), ..Default::default() });
    h.core.pull("poll", T0 + 2).await;
    let ledger = Ledger::at(&h.work.path().join("ledger-home"));
    let seen = |who: &str| ledger_read(&ledger, &json!({ "room": ROOM }), who, &json!({ "from": 1, "to": 4 }))["messages"].as_array().unwrap().iter().filter_map(|m| m["seq"].as_u64()).collect::<Vec<_>>();
    assert_eq!((seen(HIM), seen(HER)), (vec![1, 2, 3, 4], vec![3, 4]));
}

#[tokio::test]
async fn _5162_看不到的前文裡_寄給他的信和點名都不會被交出() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    for n in 1..=3 {
        h.fr.say(n, letter(n as u32, json!({})));
    }
    h.fr.st.lock().unwrap().dm.rooms.get_mut(ROOM).unwrap().seats.get_mut(HER).unwrap().from = 2;
    let mut g = group(8, &["T~T-乙"], &[(3, "T-乙"), (7, "T-乙")]);
    g["mine"][0]["from"] = json!(4);
    h.group(g);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(4, letter(4, json!({})));
    h.core.pull("poll", T0 + 2).await;
    let handed: Vec<usize> = (1..=4).map(|n| times(&h.said(), &format!("id={} ", uid(n)))).collect();
    assert_eq!((handed, times(&h.said(), "\n序號：#3\n"), times(&h.said(), "\n序號：#7\n")), (vec![0, 0, 1, 1], 0, 1), "{:?}", h.said());
    assert!(!h.core.log.has("not usable"));
}

#[tokio::test]
async fn _5162_一輪完只跟後台講處理完_不多講一次送達() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.sink.down.store(true, Ordering::SeqCst);
    h.fr.st.lock().unwrap().dm.fail = vec!["room_delivered".into()];
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    h.sink.down.store(false, Ordering::SeqCst);
    h.core.pull("poll", T0 + 3).await;
    h.fr.st.lock().unwrap().dm.fail.clear();
    let before = h.fr.calls("room_delivered").len();
    worker_ok(&mut h.core, &uid(1), T0 + 4).await;
    assert_eq!((h.fr.calls("room_delivered").len(), h.fr.seat(HER).done), (before, vec![1]));
}

#[tokio::test]
async fn _5162_一次好幾件事_最後一件和信無關_做完的照樣馬上報() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({ "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    h.core.more_coming(true);
    h.core.on_engine_event(crate::bridge::engines::EngineEvent::Sent(uid(1)), T0 + 2).await;
    assert!(h.fr.seat(HER).done.is_empty(), "後面還有，先不報");
    h.core.more_coming(false);
    h.core.on_engine_event(crate::bridge::engines::EngineEvent::Sent(uid(99)), T0 + 3).await;
    assert_eq!(h.fr.seat(HER).done, [1]);
}

#[tokio::test]
async fn _5162_收發室自己寫的說明四次都沒交成_不再寄一封說明回去() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h.fr.say(1, letter(1, json!({ "from_agent": "W-收發室", "kind": "notice", "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    let ledger = Ledger::at(&h.work.path().join("ledger-home"));
    let mut now = T0;
    for _ in 0..4 {
        now += 11 * 60_000;
        ledger_take(&ledger, &json!({ "room": ROOM }), HER, 1, "herself", now as i64);
    }
    drop(ledger);
    h.core.ledger_tick_for_test(now + 16 * 60_000).await;
    h.core.ledger_tick_for_test(now + 32 * 60_000).await;
    assert_eq!(h.events().last().unwrap(), &("failed".to_string(), 1), "{:?}", h.events());
    assert!(h.fr.sent().iter().all(|m| m["reply_to"] != json!(uid(1))), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _5162_斜線指令的信_要執行才領_別人領走的不執行() {
    for taken in [false, true] {
        let mut h = slash_it::rig(10_000).await;
        slash_it::with_mod(&h, "sid-b");
        h.fr.pair(&[(HER, "T-乙")]);
        h.core.pull("startup", T0 + 1).await;
        h.fr.say(1, letter(1, json!({ "trust": "owner", "from_node": "T", "from_agent": ME, "sender_display": "王小明", "body": "先做這件", "expects_reply": false })));
        h.fr.say(2, letter(2, json!({ "trust": "owner", "from_node": "T", "from_agent": ME, "sender_display": "王小明", "body": "/compact", "expects_reply": false })));
        let ledger = Ledger::at(&h.work.path().join("ledger-home"));
        acting(&h, move |_| {
            if taken {
                ledger_take(&ledger, &json!({ "room": ROOM }), HER, 2, "herself", T0 as i64 + 2);
            }
        });
        h.core.pull_mail("bell-mail", T0 + 2).await;
        assert_eq!(h.said().len(), 1);
        assert!(h.events().contains(&("claimed".to_string(), 2)));
        assert_eq!(h.core.log.has("is a slash command /compact"), !taken);
    }
}

#[tokio::test]
async fn _5162_斜線指令做完了_後台那次確認失敗又重開_不再交一次() {
    let mut h = slash_it::rig(10_000).await;
    slash_it::with_mod(&h, "sid-b");
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({ "trust": "owner", "from_node": "T", "from_agent": ME, "sender_display": "王小明", "body": "/compact", "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert!(slash_it::until(|| slash_it::control_file(&h, "sid-b").is_some()).await);
    h.core.ledger_tick_for_test(T0 + 3).await;
    assert!(h.events().iter().all(|e| e.0 != "done"), "{:?}", h.events());
    h.fr.st.lock().unwrap().dm.fail = vec!["ack".into()];
    slash_it::plugin_reply(&h, "sid-b", &uid(1), true, "已壓縮");
    assert!(slash_it::until(|| h.core.log.has("slash command ack failed")).await);
    for n in 4..104 {
        h.core.ledger_tick_for_test(T0 + n).await;
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    h.fr.st.lock().unwrap().dm.fail.clear();
    let mut h = h.reopened(T0 + 200).await;
    h.core.pull("startup", T0 + 201).await;
    assert!(h.said().is_empty(), "{:?}", h.said());
    assert_eq!(h.events().iter().filter(|e| e.0 == "done").count(), 1, "{:?}", h.events());
}

#[tokio::test]
async fn _5162_同名兩個視窗一直沒關_後面那則從一開始就算起_一起說沒送到_走帳本和舊路一樣() {
    for on in [false, true] {
        let mut h = slash_it::dup::dup_rig().await;
        h.fr.st.lock().unwrap().dm.on = on;
        h.group(group(8, &["T~T-乙"], &[(5, "T-乙"), (7, "T-乙")]));
        h.core.pull("test", T0).await;
        h.core.pull("test", T0 + crate::bridge::dup_session::HOLD_MAX_MS).await;
        assert!(h.said().is_empty(), "帳本 {on}");
        for seq in [5, 7] {
            assert!(h.core.log.has(&format!("#{seq} id={} to=T-乙: still duplicate windows after waiting, gave up", room_uuid(GROUP, seq, "T~T-乙"))), "帳本 {on}，第 {seq} 則");
        }
    }
}

#[tokio::test]
async fn _5162_同名兩個視窗擋著時_排在後面又不用通知的那則_過了就不再記著等() {
    for on in [false, true] {
        let mut h = slash_it::dup::dup_rig().await;
        h.fr.st.lock().unwrap().dm.on = on;
        let mut g = group(8, &["T~T-乙"], &[(5, "T-乙"), (7, "T-乙")]);
        g["messages"][6]["wake"] = json!({ "hold": true });
        h.group(g);
        h.core.pull("test", T0).await;
        assert_eq!(h.core.dup_waiting_count(), 2, "帳本 {on}");
        std::fs::remove_file(h.sessions.path().join("5010.json")).unwrap();
        h.core.refresh_roster(T0 + 120_000).await;
        h.core.pull("test", T0 + 120_000).await;
        assert_eq!((times(&h.said(), "\n序號：#5\n"), times(&h.said(), "\n序號：#7\n"), h.core.dup_waiting_count()), (1, 0, 0), "帳本 {on}");
    }
}

#[tokio::test]
async fn _5162_同名兩個視窗_群組點名留著_只說明一次_剩一個時各交一次_走帳本和舊路一樣() {
    for on in [false, true] {
        let mut h = slash_it::dup::dup_rig().await;
        h.fr.st.lock().unwrap().dm.on = on;
        h.group(group(8, &["T~T-乙"], &[(5, "T-乙"), (7, "T-乙")]));
        h.core.pull("test", T0).await;
        h.core.pull("test", T0 + 60_000).await;
        assert!(h.said().is_empty(), "帳本 {on}");
        let notices = h.fr.st.lock().unwrap().room_posts.len();
        std::fs::remove_file(h.sessions.path().join("5010.json")).unwrap();
        h.core.refresh_roster(T0 + 120_000).await;
        h.core.pull("test", T0 + 120_000).await;
        h.core.pull("test", T0 + 120_001).await;
        assert_eq!((times(&h.said(), "\n序號：#5\n"), times(&h.said(), "\n序號：#7\n")), (1, 1), "帳本 {on}：{:?}", h.said());
        assert_eq!((notices, h.fr.st.lock().unwrap().room_posts.len()), (1, 1), "帳本 {on}");
    }
}
