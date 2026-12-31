use super::*;

const HOME_BOX: &str = "T-收發室";

fn old_ones(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().sent.clone()
}

fn posts(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().dm.posts.clone()
}

fn asked(h: &H, action: &str) -> Vec<Value> {
    h.fr.st.lock().unwrap().dm.asked_rooms.iter().filter(|(a, _)| a == action).map(|(_, b)| b.clone()).collect()
}

fn refuse(h: &H, codes: &[(u16, &'static str)]) {
    h.fr.st.lock().unwrap().dm.post_code = codes.to_vec();
}

async fn waiting(n: u32) -> H {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(u64::from(n), letter(n, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    worker_ok(&mut h.core, &uid(n), T0 + 3).await;
    h
}

async fn say(h: &mut H, text: &str, now: u64) {
    h.core.on_worker_line(res(&reply_block("T-乙", text)), now).await;
}

#[tokio::test]
async fn _9413_信上有房間_回信寄進房間_掛在原來那一則下面() {
    let mut h = waiting(4).await;
    say(&mut h, "好的，已處理", T0 + 3_000).await;
    let (got, old) = (posts(&h), old_ones(&h));
    assert_eq!((got.len(), old.len()), (1, 0), "{got:?} {old:?}");
    assert_eq!((&got[0]["room"], &got[0]["reply_to"], &got[0]["from_agent"], &got[0]["body"]), (&json!(ROOM), &json!(4), &json!("T-乙"), &json!("好的，已處理")));
    assert!(got[0]["client_id"].is_string() && got[0].get("to_node").is_none(), "{}", got[0]);
}

#[tokio::test]
async fn _9413_開關關著_照舊寄_不多問後台() {
    let mut h = harness(&TWO).await;
    h.forward(mail(1, json!({})), T0).await;
    say(&mut h, "好的，已處理", T0 + 3_000).await;
    say(&mut h, "[RELAY 寄信] to=W/W-政策 reply=no\n早安", T0 + 4_000).await;
    let old = old_ones(&h);
    assert_eq!(old.len(), 2, "{old:?}");
    assert_eq!((&old[0]["to_node"], &old[0]["to_agent"], &old[0]["reply_to"]), (&json!("W"), &json!("W-政策"), &json!(uid(1))));
    assert!(asked(&h, "pair_open").is_empty() && asked(&h, "room_post").is_empty());
}

#[tokio::test]
async fn _9413_房間不收_退回舊的寄_同一個編號_記一行() {
    for why in [(403, "not_member"), (403, "unknown_agent"), (404, "not_found"), (400, "bad_agent")] {
        let mut h = waiting(1).await;
        refuse(&h, &[why]);
        say(&mut h, "好的，已處理", T0 + 3_000).await;
        let old = old_ones(&h);
        assert_eq!((posts(&h).len(), old.len()), (0, 1), "{why:?} {old:?}");
        assert_eq!((&old[0]["to_node"], &old[0]["reply_to"]), (&json!("W"), &json!(uid(1))));
        assert_eq!(old[0]["client_id"], asked(&h, "room_post")[0]["client_id"], "同一個編號，後台才認得出是同一封");
        assert!(h.core.log.has("not put in a room, sent the old way"), "{why:?}");
    }
}

#[tokio::test]
async fn _9413_房間暫時寄不進去_留著再寄_不改走舊的_也不重複() {
    let mut h = waiting(1).await;
    refuse(&h, &[(503, "gateway"); 3]);
    say(&mut h, "好的，已處理", T0 + 3_000).await;
    assert_eq!((posts(&h).len(), old_ones(&h).len(), h.core.outbox_ids().len()), (0, 0, 1));
    refuse(&h, &[]);
    h.core.tick(T0 + 60_000).await;
    let (got, tried) = (posts(&h), asked(&h, "room_post"));
    assert_eq!((got.len(), old_ones(&h).len(), h.core.outbox_ids().len()), (1, 0, 0));
    assert_eq!((&got[0]["client_id"], &got[0]["reply_to"]), (&tried[0]["client_id"], &json!(1)));
}

#[tokio::test]
async fn _9413_後台說不行的_不改走舊的再寄一次() {
    let mut h = waiting(1).await;
    refuse(&h, &[(409, "not_receivable")]);
    say(&mut h, "好的，已處理", T0 + 3_000).await;
    assert_eq!((posts(&h).len(), old_ones(&h).len(), h.core.outbox_ids().len()), (0, 0, 0));
    assert!(h.said().last().unwrap().contains("你剛才的回信沒有寄出去"), "{:?}", h.said());
}

#[tokio::test]
async fn _9413_橋重開後才回的信_從本機帳本找得到房間() {
    let mut h = waiting(3).await.reopened(T0 + 10_000).await;
    h.core.pull("startup", T0 + 10_001).await;
    h.core.forget_letter_seats_for_test();
    say(&mut h, &format!("[RELAY 寄信] to=W/W-政策 re={} reply=no\n晚點才回", uid(3)), T0 + 12_000).await;
    let got = posts(&h);
    assert_eq!((got.len(), old_ones(&h).len()), (1, 0), "{:?}", old_ones(&h));
    assert_eq!((&got[0]["room"], &got[0]["reply_to"], &got[0]["expects_reply"]), (&json!(ROOM), &json!(3), &json!(false)));
}

#[tokio::test]
async fn _9413_夥伴主動寄的_先開房間再寄_開不了才走舊的() {
    let mut h = waiting(1).await;
    say(&mut h, "[RELAY 寄信] to=W/W-政策 reply=yes\n早安", T0 + 3_000).await;
    let (opened, got) = (asked(&h, "pair_open"), posts(&h));
    assert_eq!(opened, vec![json!({ "node": "W", "agent": "W-政策", "from_agent": "T-乙" })]);
    assert_eq!((got.len(), old_ones(&h).len()), (1, 0));
    assert_eq!((&got[0]["room"], &got[0]["body"], &got[0]["expects_reply"], got[0].get("reply_to")), (&json!(ROOM), &json!("早安"), &json!(true), None));
    say(&mut h, "[RELAY 寄信] to=X9/別人 reply=no\n早安", T0 + 4_000).await;
    let old = old_ones(&h);
    assert_eq!((posts(&h).len(), old.len(), &old[0]["to_node"]), (1, 1, &json!("X9")));
}

#[tokio::test]
async fn _9413_後台不收通知時_轉交失敗的說明也進那個房間() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(2, letter(2, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    h.core.on_worker_line(res(&format!("FAIL {} 視窗不在", uid(2))), T0 + 3).await;
    for at in 1..8 {
        h.core.tick(T0 + at * 60_000).await;
    }
    let (got, old) = (posts(&h), old_ones(&h));
    assert!(old.is_empty() && !got.is_empty(), "{got:?} {old:?}");
    for p in &got {
        assert_eq!((&p["room"], &p["reply_to"], &p["from_agent"]), (&json!(ROOM), &json!(2), &json!("T-乙")));
    }
}

#[tokio::test]
async fn _9413_收發室自己沒有座位_提醒卡住的夥伴照舊寄_不多開房間() {
    let mut h = waiting(1).await;
    h.core.stuck_prompt_enqueue(T0 + 5_000, crate::launch::stuck_prompt::StuckPrompt { name: "T-甲".into(), excerpt: "Do you want to proceed?".into(), partner: None, switch_model: false, screen_code: None });
    h.core.stuck_prompt_send(T0 + 5_000).await;
    let old = old_ones(&h);
    assert_eq!((old.len(), &old[0]["from_agent"], &old[0]["to_agent"]), (1, &json!(HOME_BOX), &json!("T-甲")));
    assert!(asked(&h, "pair_open").is_empty() && posts(&h).is_empty());
}

#[tokio::test]
async fn _9413_斜線指令做完_結果寄回同一個房間_掛在那個指令下面_開關關了就照舊寄() {
    slash_done(true).await;
    slash_done(false).await;
}

async fn slash_done(on: bool) {
    let mut h = slash_it::rig(10_000).await;
    slash_it::with_mod(&h, "sid-b");
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(5, letter(5, json!({ "trust": "owner", "from_node": "T", "from_agent": "u:3cda66252c34", "sender_display": "王小明", "body": "/compact", "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert!(slash_it::until(|| slash_it::control_file(&h, "sid-b").is_some()).await);
    if !on {
        h.fr.st.lock().unwrap().dm.on = false;
        h.core.pull("poll", T0 + 3).await;
    }
    slash_it::plugin_reply(&h, "sid-b", &uid(5), true, "已壓縮");
    assert!(slash_it::until(|| !h.fr.sent().is_empty()).await);
    if !on {
        assert_eq!((old_ones(&h).len(), asked(&h, "room_post").len()), (1, 0));
        return;
    }
    let got = posts(&h);
    assert_eq!((&got[0]["room"], &got[0]["reply_to"], &got[0]["from_agent"], &got[0]["expects_reply"]), (&json!(ROOM), &json!(5), &json!("T-乙"), &json!(false)));
    assert!(old_ones(&h).is_empty());
}

#[tokio::test]
async fn _9413_關掉重複視窗的結果_寄回同一個房間() {
    let mut h = slash_it::dup::dup_rig().await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(5, letter(5, json!({ "trust": "owner", "from_node": "T", "from_agent": "u:3cda66252c34", "sender_display": "王小明", "body": "/asn-close-dup 5010", "expects_reply": false })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert!(slash_it::until(|| !posts(&h).is_empty() || !old_ones(&h).is_empty()).await);
    let got = posts(&h);
    assert_eq!((got.len(), old_ones(&h).len()), (1, 0));
    assert!(got[0]["body"].as_str().unwrap().starts_with("沒關掉"), "{}", got[0]);
    assert_eq!((&got[0]["reply_to"], &got[0]["from_agent"]), (&json!(5), &json!("T-乙")));
}

#[tokio::test]
async fn _9413_後台收下了但回應斷掉_重寄不會變成兩封() {
    let mut h = waiting(1).await;
    h.fr.st.lock().unwrap().dm.lose_answer = true;
    say(&mut h, "好的，已處理", T0 + 3_000).await;
    h.core.tick(T0 + 60_000).await;
    assert!(asked(&h, "room_post").len() > 1);
    assert_eq!((posts(&h).len(), old_ones(&h).len(), h.core.outbox_ids().len()), (1, 0, 0));
}

#[tokio::test]
async fn _9413_抬頭寫的收件人不是那封信的寄件人_橋不記得那封了_也不貼進那個房間() {
    let h = waiting(3).await;
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 10_000).await;
    h.core.pull("startup", T0 + 10_001).await;
    for (to, fits) in [("X9/小明", false), ("W/新名字", false), ("W/W-政策", true)] {
        let (was, before) = (posts(&h).len(), old_ones(&h).len());
        say(&mut h, &format!("[RELAY 寄信] to={to} re={} reply=no\n晚點才回", uid(3)), T0 + 12_000).await;
        assert!(h.core.log.has(&format!("id={}", uid(3))));
        assert_eq!((posts(&h).len() - was, old_ones(&h).len() - before), if fits { (1, 0) } else { (0, 1) }, "{to}");
    }
    let old = old_ones(&h);
    assert_eq!((&old[0]["to_node"], &old[0]["to_agent"]), (&json!("X9"), &json!("小明")));
    assert_eq!((&old[1]["to_agent"], &old[1]["reply_to"]), (&json!("新名字"), &json!(uid(3))), "改走舊的，還是掛在那一封下面");
}

#[tokio::test]
async fn _9413_開關開過又關掉_回之前收到的信照舊寄_不先試房間() {
    let mut h = waiting(1).await;
    h.fr.st.lock().unwrap().dm.on = false;
    h.core.pull("poll", T0 + 2_000).await;
    say(&mut h, "好的，已處理", T0 + 3_000).await;
    assert_eq!((old_ones(&h).len(), asked(&h, "room_post").len()), (1, 0));
}

#[tokio::test]
async fn _9413_收發室自己說的話_系統通知寄不出去時照舊寄_不試房間() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({ "expects_reply": true })));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    h.core.tick(T0 + 180_000).await;
    let old = old_ones(&h);
    assert_eq!((old.len(), &old[0]["from_agent"], posts(&h).len(), asked(&h, "room_post").len()), (1, &json!(HOME_BOX), 0, 0));
}

fn unplug(h: &H) {
    for (i, (name, status)) in TWO.iter().enumerate() {
        let pid = 5000 + i as u32;
        std::fs::write(h.sessions.path().join(format!("{pid}.json")), json!({ "pid": pid, "sessionId": format!("no-mod-{pid}"), "name": name, "cwd": "D:\\x", "status": status, "kind": "interactive", "entrypoint": "cli", "updatedAt": 100 }).to_string()).unwrap();
    }
}

#[tokio::test]
async fn _9414_久沒回的提醒_信上有房間就教用房間回_橋重開過也一樣() {
    for (reopened, plugin) in [(false, true), (true, true), (false, false)] {
        let mut h = waiting(4).await;
        if reopened {
            h.core.forget_letter_seats_for_test();
        }
        if !plugin {
            unplug(&h);
            h.core.refresh_roster(T0 + 4).await;
        }
        h.core.tick(T0 + 302_000).await;
        let said = h.said();
        let line = said.iter().flat_map(|t| t.lines()).find(|l| l.starts_with("（收發室提醒）")).unwrap_or_else(|| panic!("沒有提醒：{said:?}"));
        assert!(line.contains(&crate::bridge::mail::reply_room_cmd(ROOM, &uid(4))) && !line.contains("--to "), "{line}");
        assert_eq!(line.contains(&format!("asn_send（room={ROOM}、reply_to={}）", uid(4))), plugin, "{line}");
    }
}

#[tokio::test]
async fn _9414_沒載入外掛的視窗_守則不寫死哪一間_每封要回信的才寫那一間() {
    let mut h = harness(&TWO).await;
    unplug(&h);
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.refresh_roster(T0).await;
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    let said = h.said();
    let text = said.iter().find(|t| t.contains(&uid(1))).unwrap_or_else(|| panic!("沒有轉交：{said:?}"));
    let rules = text.split("[ASN_RULES]").nth(1).and_then(|t| t.split("[ASN_RULES_END]").next()).unwrap_or_else(|| panic!("沒有守則：{text}"));
    let how = rules.lines().find(|l| l.starts_with("寄信：")).unwrap_or_else(|| panic!("沒有寄信指令：{rules}"));
    assert!(how.contains("--room <信上的房間編號>") && how.contains("--to <回信位址>") && !rules.contains("dm-"), "守則隔很久才帶一次，寫死一間會寄錯人：{how}");
    assert!(text.lines().any(|l| l.starts_with("要回信：") && l.contains(&crate::bridge::mail::reply_room_cmd(ROOM, &uid(1)))), "{text}");
}
