use super::super::owner_submit_it::MIN;
use super::*;

pub(super) fn told(h: &H) -> Vec<Value> {
    h.fr.calls("mail_undone_notice")
}

async fn paired() -> H {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h
}

#[tokio::test]
async fn _5162_沒領的滿三十分鐘提醒一次_合成一則_不重講() {
    let mut h = paired().await;
    h.core.cfg.one_per_turn = true;
    for seq in 1..=4 {
        h.fr.say(seq, letter(seq as u32, json!({ "sender_display": "王小明" })));
    }
    h.core.pull("poll", T0 + 2_000).await;
    assert_eq!(h.said().len(), 1, "一輪只交一封，其他的先留著");
    h.core.nudge_for_test(T0 + 29 * MIN).await;
    h.core.nudge_for_test(T0 + 30 * MIN + 3_000).await;
    assert_eq!(h.said().len(), 1, "還沒到，或三秒內先等其他的一起");
    h.core.nudge_for_test(T0 + 30 * MIN + 5_000).await;
    h.core.nudge_for_test(T0 + 90 * MIN).await;
    let said = h.said();
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[1].contains("你有 1 個對話的信等了 30 分鐘還沒領") && said[1].contains(&format!("兩人對話（asn ledger claim --room {ROOM}）：3 則還沒領，最新一則是 王小明（trust=member）說「內文-4」")), "{}", said[1]);
}

#[tokio::test]
async fn _5162_提醒沒送出去的不算提醒過_三十分鐘後再提醒_送到了才停() {
    let mut h = paired().await;
    h.core.cfg.one_per_turn = true;
    for seq in 1..=2 {
        h.fr.say(seq, letter(seq as u32, json!({})));
    }
    h.core.pull("poll", T0 + 2_000).await;
    let before = h.said().len();
    h.sink.down.store(true, std::sync::atomic::Ordering::SeqCst);
    h.core.nudge_for_test(T0 + 31 * MIN).await;
    h.sink.down.store(false, std::sync::atomic::Ordering::SeqCst);
    h.core.nudge_for_test(T0 + 32 * MIN).await;
    assert_eq!(h.said().len(), before);
    h.core.nudge_for_test(T0 + 62 * MIN).await;
    assert_eq!(h.said().len(), before + 1);
    h.core.nudge_for_test(T0 + 120 * MIN).await;
    assert_eq!(h.said().len(), before + 1, "送到了就不再講");
}

#[tokio::test]
async fn _5162_領走了就不提醒() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", T0 + 1).await;
    h.core.nudge_for_test(T0 + 40 * MIN).await;
    assert_eq!(h.said().len(), 1, "已經領走");
}

#[tokio::test]
async fn _5162_夥伴自己用指令領走的_不提醒() {
    let mut h = paired().await;
    h.core.cfg.one_per_turn = true;
    for seq in 1..=2 {
        h.fr.say(seq, letter(seq as u32, json!({})));
    }
    h.core.pull("poll", T0 + 1).await;
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    let took = crate::ledger_hand::ledger_take(&ledger, &json!({ "room": ROOM }), HER, 2, "her", (T0 + 25 * MIN) as i64);
    assert_eq!(took["ok"], true);
    h.core.pull("poll", T0 + 26 * MIN).await;
    let before = h.said().len();
    h.core.nudge_for_test(T0 + 31 * MIN).await;
    assert_eq!(h.said().len(), before);
}

#[tokio::test]
async fn _5162_四次都沒做完_通知擁有者一次_後台不通就下一輪再寄() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", T0 + 1).await;
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    let failed = crate::ledger_desk::ledger_mark(&ledger, &json!({ "room": ROOM }), HER, &json!({ "step": "failed", "by": "bridge", "seqs": [1], "final": true }), T0 as i64);
    assert_eq!(failed["gave_up"], json!([1]));
    h.fr.st.lock().unwrap().dm.undone = Some((503, json!({ "error": "gateway" })));
    h.core.ledger_tick_for_test(T0 + 16 * MIN).await;
    h.fr.st.lock().unwrap().dm.undone = Some((200, json!({ "ok": true, "notify": "rate_limited" })));
    h.core.ledger_tick_for_test(T0 + 32 * MIN).await;
    h.fr.st.lock().unwrap().dm.undone = None;
    for i in 3..8 {
        h.core.ledger_tick_for_test(T0 + i * 16 * MIN).await;
    }
    assert_eq!(told(&h), vec![json!({ "kind": "gave_up", "count": 1 }); 3], "前兩次沒寄成，第三次寄成後不再寄");
    let mut h = h.reopened(T0 + 200 * MIN).await;
    h.core.pull("startup", T0 + 200 * MIN).await;
    h.core.ledger_tick_for_test(T0 + 220 * MIN).await;
    assert_eq!(told(&h).len(), 3, "重開也記得講過了");
}

#[tokio::test]
async fn _5162_舊後台不認得這種通知_記一行就算了_不一直問() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({ "created_at": "2023-11-01T00:00:00.000000+00:00" })));
    h.fr.st.lock().unwrap().dm.undone = Some((404, json!({ "error": "not_found" })));
    h.core.pull("poll", T0 + 1).await;
    for i in 1..4 {
        h.core.ledger_tick_for_test(T0 + i * 16 * MIN).await;
    }
    assert_eq!(told(&h), [json!({ "kind": "behind", "count": 1, "hours": 168 })]);
}

#[tokio::test]
async fn _5162_要回的信兩小時沒回_通知擁有者一次_回過的不算() {
    let mut h = paired().await;
    for n in 1..=3 {
        h.fr.say(n, letter(n as u32, json!({ "expects_reply": n != 3 })));
    }
    h.core.pull("poll", T0 + 1).await;
    for n in 1..=3 {
        worker_ok(&mut h.core, &uid(n), T0 + 2).await;
    }
    for at in [16, 60, 119] {
        h.core.tick(T0 + at * MIN).await;
    }
    assert!(told(&h).is_empty());
    h.answered_directly(2);
    h.core.tick(T0 + 140 * MIN).await;
    h.core.tick(T0 + 160 * MIN).await;
    let said = told(&h);
    assert_eq!((said.len(), &said[0]["kind"], &said[0]["count"], &said[0]["hours"]), (1, &json!("no_reply"), &json!(1), &json!(2)));
    assert!(said[0]["partner_id"].as_str().unwrap().starts_with("p_"), "只帶夥伴編號，不帶名字與內文");
    let mut h = h.reopened(T0 + 170 * MIN).await;
    h.core.pull("startup", T0 + 170 * MIN).await;
    h.core.tick(T0 + 190 * MIN).await;
    assert_eq!(told(&h).len(), 1, "重開也記得講過了");
}

#[tokio::test]
async fn _5162_不在兩人對話裡的信_兩小時沒回照舊不通知() {
    let mut h = paired().await;
    h.fr.put(mail(9, json!({ "expects_reply": true })));
    h.core.pull("poll", T0 + 1).await;
    worker_ok(&mut h.core, &uid(9), T0 + 2).await;
    for i in 1..12 {
        h.core.tick(T0 + i * 16 * MIN).await;
    }
    assert_eq!((h.said().len(), told(&h).len()), (1, 0));
}

#[tokio::test]
async fn _5162_開關關著_兩小時沒回照舊不通知任何人() {
    let mut h = harness(&TWO).await;
    h.fr.put(mail(1, json!({ "expects_reply": true })));
    h.core.pull("startup", T0 + 1).await;
    worker_ok(&mut h.core, &uid(1), T0 + 2).await;
    for i in 1..12 {
        h.core.tick(T0 + i * 16 * MIN).await;
    }
    assert!(told(&h).is_empty() && h.fr.sent().is_empty());
}

#[tokio::test]
async fn _5162_離開很久才回來的視窗_信還沒交就不先催它() {
    let mut h = paired().await;
    h.core.cfg.one_per_turn = true;
    for seq in 1..=2 {
        h.fr.say(seq, letter(seq as u32, json!({})));
    }
    h.core.pull("poll", T0 + 2_000).await;
    let (file, away) = (h.sessions.path().join("5001.json"), h.work.path().join("away.json"));
    std::fs::rename(&file, &away).unwrap();
    h.core.refresh_roster(T0 + MIN).await;
    h.core.nudge_for_test(T0 + 120 * MIN).await;
    std::fs::rename(&away, &file).unwrap();
    h.core.refresh_roster(T0 + 121 * MIN).await;
    let before = h.said().len();
    h.core.nudge_for_test(T0 + 122 * MIN).await;
    assert_eq!(h.said().len(), before, "剛回來，信馬上會交給它");
    h.core.nudge_for_test(T0 + 151 * MIN).await;
    assert_eq!(h.said().len(), before + 1, "回來三十分鐘還沒領才催");
}

#[tokio::test]
async fn _5162_已經不在的對話_不拿舊信去通知擁有者() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({ "created_at": "2023-11-01T00:00:00.000000+00:00" })));
    h.core.pull("poll", T0 + 1).await;
    let mut h = h.reopened(T0 + MIN).await;
    h.fr.st.lock().unwrap().dm.rooms.clear();
    h.core.pull("startup", T0 + MIN).await;
    h.core.ledger_tick_for_test(T0 + 30 * MIN).await;
    assert!(told(&h).is_empty(), "{:?}", told(&h));
}

#[tokio::test]
async fn _5162_帳號暫時不給用_之後再講_夥伴編號不認得就不帶編號再講() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({ "expects_reply": true })));
    h.core.pull("poll", T0 + 1).await;
    worker_ok(&mut h.core, &uid(1), T0 + 2).await;
    for status in [401, 403, 429] {
        h.fr.st.lock().unwrap().dm.undone = Some((status, json!({ "error": "forbidden" })));
        h.core.unanswered_for_test(T0 + 121 * MIN).await;
    }
    assert_eq!(told(&h).len(), 3, "都不算講過");
    h.fr.st.lock().unwrap().dm.undone = Some((400, json!({ "error": "not_found" })));
    for _ in 0..2 {
        h.core.unanswered_for_test(T0 + 137 * MIN).await;
    }
    let said = told(&h);
    assert_eq!((said.len(), said[3]["partner_id"].is_string(), &said[4]), (5, true, &json!({ "kind": "no_reply", "count": 1, "hours": 2 })));
}

#[tokio::test]
async fn _5162_不用回的信還沒轉交完_也不說兩小時沒回() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({ "expects_reply": false })));
    h.core.pull("poll", T0 + 1).await;
    for p in &mut h.core.pending {
        p.state = State::Waiting;
    }
    h.core.unanswered_for_test(T0 + 180 * MIN).await;
    assert_eq!((h.core.pending.len(), told(&h).len()), (1, 0));
}

#[tokio::test]
async fn _5162_講過了可是記不下來_存得進去以前不再講() {
    let mut h = paired().await;
    h.fr.say(1, letter(1, json!({ "created_at": "2023-11-01T00:00:00.000000+00:00" })));
    h.core.pull("poll", T0 + 1).await;
    let file = h.ledger().join(format!("undone.json.{}.tmp", std::process::id()));
    std::fs::create_dir(&file).unwrap();
    for i in 1..4 {
        h.core.ledger_tick_for_test(T0 + i * 16 * MIN).await;
    }
    let before = told(&h).len();
    std::fs::remove_dir_all(&file).unwrap();
    for i in 4..7 {
        h.core.ledger_tick_for_test(T0 + i * 16 * MIN).await;
    }
    assert_eq!((before, told(&h).len()), (1, 1));
}

#[tokio::test]
async fn _5162_只有帳本記了回過_資料夾沒有_不提醒不逾時不通知擁有者() {
    let mut h = paired().await;
    for n in 1..=2 {
        h.fr.say(n, letter(n as u32, json!({ "expects_reply": true })));
    }
    h.core.pull("poll", T0 + 1).await;
    for n in 1..=2 {
        worker_ok(&mut h.core, &uid(n), T0 + 2).await;
    }
    h.answered_in_ledger(HER, 2, T0 + 3);
    assert!(!h.work.path().join("replied").join(uid(2)).exists());
    h.core.tick(T0 + 6 * MIN).await;
    let nudged = |h: &H, n: u32| h.said().iter().any(|t| t.contains("（收發室提醒）") && t.contains(&uid(n)));
    assert!(nudged(&h, 1) && !nudged(&h, 2), "{:?}", h.said());
    for at in [16, 60, 119, 140, 160] {
        h.core.tick(T0 + at * MIN).await;
    }
    let said = told(&h);
    assert_eq!((said.len(), &said[0]["count"]), (1, &json!(1)), "只有第 1 封算沒回：{said:?}");
    assert!(!nudged(&h, 2), "{:?}", h.said());
}

#[tokio::test]
async fn _5162_做完以後重開_再用命令列回信_重開後照樣認得回過了() {
    let mut h = paired().await;
    for n in 1..=2 {
        h.fr.say(n, letter(n as u32, json!({ "expects_reply": true })));
    }
    h.core.pull("poll", T0 + 1).await;
    for n in 1..=2 {
        worker_ok(&mut h.core, &uid(n), T0 + 2).await;
    }
    let mut h = h.reopened(T0 + 10 * MIN).await;
    h.core.pull("startup", T0 + 10 * MIN).await;
    h.answered_in_ledger(HER, 2, T0 + 11 * MIN);
    for at in [16, 60, 119, 140, 160] {
        h.core.tick(T0 + at * MIN).await;
    }
    let said = told(&h);
    assert_eq!((said.len(), &said[0]["count"]), (1, &json!(1)), "重開後第 2 封也認得回過了：{said:?}");
}

#[tokio::test]
async fn _5162_等回覆逾時以後才在帳本回_兩小時到了也不通知擁有者() {
    let mut h = paired().await;
    for n in 1..=2 {
        h.fr.say(n, letter(n as u32, json!({ "expects_reply": true })));
    }
    h.core.pull("poll", T0 + 1).await;
    for n in 1..=2 {
        worker_ok(&mut h.core, &uid(n), T0 + 2).await;
    }
    for at in [16, 60, 119] {
        h.core.tick(T0 + at * MIN).await;
    }
    h.answered_in_ledger(HER, 2, T0 + 120 * MIN);
    for at in [140, 160] {
        h.core.tick(T0 + at * MIN).await;
    }
    let said = told(&h);
    assert_eq!((said.len(), &said[0]["count"]), (1, &json!(1)), "{said:?}");
}

#[tokio::test]
async fn _5162_轉交失敗或轉交逾時_只有帳本記了回過_不寄失敗通知() {
    for (how, replied) in [("fail", false), ("fail", true), ("timeout", false), ("timeout", true)] {
        let mut h = paired().await;
        h.fr.say(1, letter(1, json!({ "expects_reply": true })));
        h.core.pull("poll", T0 + 1).await;
        if replied {
            h.answered_in_ledger(HER, 1, T0 + 2);
        }
        if how == "fail" {
            h.core.on_fail(&uid(1), "找不到視窗").await;
        } else {
            h.core.tick(T0 + 3 * MIN).await;
        }
        let told_sender = h.fr.sent().iter().any(|m| m["reply_to"] == json!(uid(1)));
        assert_eq!(told_sender, !replied, "{how} {replied}：{:?}", h.fr.sent());
    }
}

#[tokio::test]
async fn _5162_重開後照編號找_同一封別的座位回過_自己這封照常通知擁有者() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙"), (HIM, "T-甲")]);
    h.core.pull("startup", T0).await;
    for n in 1..=2 {
        h.fr.say(n, letter(n as u32, json!({ "expects_reply": true })));
    }
    h.fr.say_to(HIM, 3, letter(3, json!({ "expects_reply": true })));
    h.core.pull("poll", T0 + 1).await;
    for n in 1..=3 {
        worker_ok(&mut h.core, &uid(n), T0 + 2).await;
    }
    let mut h = h.reopened(T0 + 10 * MIN).await;
    h.core.pull("startup", T0 + 10 * MIN).await;
    let book = h.ledger().join("rooms").join(format!("{ROOM}.ledger.jsonl"));
    let text = std::fs::read_to_string(&book).unwrap();
    let mut ev: Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
    ev["e"] = json!("replied");
    ev["seq"] = json!(2);
    ev["m"] = json!(HIM);
    std::fs::write(&book, format!("{text}{ev}\n")).unwrap();
    for at in [16, 60, 119, 140, 160] {
        h.core.tick(T0 + at * MIN).await;
    }
    let said = told(&h);
    assert_eq!(said.iter().map(|s| s["count"].as_u64().unwrap()).sum::<u64>(), 3, "第 2 封是 T-乙 的，T-甲 回過不算：{said:?}");
}
