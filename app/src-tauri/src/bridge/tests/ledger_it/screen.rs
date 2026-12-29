use super::*;
use crate::ledger_screen::ScreenBook;

const ME: &str = "u:11111111-1111-4111-8111-111111111111";

fn page(messages: Vec<Value>, since: u64, last: u64) -> Value {
    json!({ "since": since, "messages": messages, "last_seq": last, "full": false, "key": format!("~{ME}"), "seen": true })
}

fn talk(l: &Value, seq: u64) -> Value {
    json!({ "seq": seq, "legacy_id": l["id"], "dir": "them", "from": "u:me", "from_node": l["from_node"], "body": l["body"], "at": l["created_at"] })
}

impl H {
    fn screen(&self) -> ScreenBook {
        ScreenBook::at(&self.work.path().join("ledger-home"))
    }

    fn row(&self, room: &str, seq: u64) -> Value {
        let text = std::fs::read_to_string(self.ledger().join("rooms").join(format!("{room}.jsonl"))).unwrap();
        text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).find(|r| r["seq"] == seq).unwrap()
    }
}

fn kept(book: &ScreenBook, room: &str, to: u64) -> Vec<u64> {
    let got = book.read(ME, room, &json!({ "from": 1, "to": to }));
    got["messages"].as_array().unwrap().iter().map(|m| m["seq"].as_u64().unwrap()).collect()
}

fn put(book: &ScreenBook, room: &str, page: Value) {
    assert_eq!(book.take(&|| true, ME, room, &page), json!({ "ok": true }));
}

fn sorted(h: &H) -> Vec<String> {
    let mut t = h.texts();
    t.sort();
    t
}

#[tokio::test]
async fn _5162_畫面比橋先存好的對話_夥伴的信一封不少_全文和沒有畫面時逐字相同() {
    let kinds = [json!({}), json!({ "expects_reply": true }), json!({ "voice": true }), json!({ "trust": "owner", "from_agent": "u:0123456789ab", "sender_display": "王小明" }), json!({ "attachments": [{ "id": uid(77), "name": "圖.png", "mime": "image/png", "bytes": 12 }] })];
    let (mut plain, mut seen) = (harness(&TWO).await, harness(&TWO).await);
    let mut rows = Vec::new();
    for (i, extra) in kinds.into_iter().enumerate() {
        let seq = i as u64 + 1;
        let l = letter(seq as u32, extra);
        rows.push(talk(&l, seq));
        for h in [&plain, &seen] {
            if seq == 1 {
                h.fr.pair(&[(HER, "T-乙")]);
            }
            h.fr.say(seq, l.clone());
        }
    }
    let book = seen.screen();
    put(&book, ROOM, page(rows.clone(), 0, 5));
    for h in [&mut plain, &mut seen] {
        h.core.pull("startup", T0 + 1).await;
        h.core.pull("poll", T0 + 2).await;
    }
    assert_eq!(plain.said().len(), 5);
    assert!(sorted(&seen) == sorted(&plain), "畫面先存的\n{}\n沒有畫面的\n{}", sorted(&seen).join("\n"), sorted(&plain).join("\n"));
    assert_eq!(seen.row(ROOM, 2)["msg"], plain.row(ROOM, 2)["msg"], "共用的那一半以橋拿到的為準");
    put(&book, ROOM, page(rows, 0, 5));
    assert_eq!(kept(&book, ROOM, 5), [1, 2, 3, 4, 5], "本人那一格下次讀到就補回來");
}

#[tokio::test]
async fn _5162_畫面先存好的群組_夥伴拿到的全文和前文都和沒有畫面時相同() {
    for (from, read) in [(0, 1), (6, 1), (0, 7), (6, 7)] {
        let (mut plain, mut seen) = (harness(&TWO).await, harness(&TWO).await);
        let mut g = group(9, &["T~T-甲", "T~T-乙"], &[(5, "T-乙"), (8, "T-甲"), (8, "T-乙")]);
        for m in g["mine"].as_array_mut().unwrap() {
            m["read_seq"] = json!(read);
        }
        let rows = g["messages"].as_array().unwrap().iter().filter(|m| m["seq"].as_u64().unwrap() > from).cloned().collect();
        for h in [&plain, &seen] {
            h.fr.st.lock().unwrap().dm.on = true;
            h.group(g.clone());
        }
        put(&seen.screen(), GROUP, page(rows, from, 9));
        for h in [&mut plain, &mut seen] {
            h.core.pull("startup", T0 + 1).await;
            h.core.pull("poll", T0 + 2).await;
        }
        assert_eq!(seen.core.log.count("not usable"), 0);
        assert_eq!(plain.said().len(), if read == 1 { 3 } else { 2 });
        assert!(sorted(&seen) == sorted(&plain), "已讀到 {read}，畫面從第 {from} 號起先存的\n{}\n沒有畫面的\n{}", sorted(&seen).join("\n"), sorted(&plain).join("\n"));
    }
}

#[tokio::test]
async fn _5162_橋開著時畫面照樣存_新的先等橋收_橋收了再補上() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("startup", T0 + 1).await;
    let book = h.screen();
    let l = letter(2, json!({ "expects_reply": true }));
    let rows = vec![talk(&letter(1, json!({})), 1), talk(&l, 2)];
    put(&book, ROOM, page(rows.clone(), 0, 2));
    assert_eq!((kept(&book, ROOM, 2), h.state()["written_seq"].clone()), (vec![1], json!(1)), "橋還沒收到的不能替它記成收過");
    h.fr.say(2, l);
    h.core.pull_mail("bell-mail", T0 + 2).await;
    assert_eq!(h.said().len(), 2);
    put(&book, ROOM, page(rows, 0, 2));
    assert_eq!((kept(&book, ROOM, 2), h.state()["kind"].clone()), (vec![1, 2], json!("pair")));
    worker_ok(&mut h.core, &uid(2), T0 + 3).await;
    assert_eq!(h.fr.seat(HER).done, [2]);
    assert_eq!(h.core.log.count("cannot write here"), 0);
}

#[tokio::test]
async fn _5162_畫面那一頁中間有缺號_夥伴還沒做的那幾封照樣收得到_前文也完整() {
    let (mut plain, mut seen) = (harness(&TWO).await, harness(&TWO).await);
    for h in [&plain, &seen] {
        h.fr.pair(&[(HER, "T-乙")]);
        for seq in 1..=30u64 {
            h.fr.say(seq, letter(seq as u32, json!({ "expects_reply": false })));
        }
        h.fr.st.lock().unwrap().dm.rooms.get_mut(ROOM).unwrap().seats.get_mut(HER).unwrap().done = (1..=24).collect();
    }
    let rows = (1..=30u64).filter(|s| !(25..=27).contains(s)).map(|s| talk(&letter(s as u32, json!({})), s)).collect();
    put(&seen.screen(), ROOM, page(rows, 0, 30));
    for h in [&mut plain, &mut seen] {
        h.core.pull("startup", T0 + 1).await;
        h.core.pull("poll", T0 + 2).await;
    }
    assert_eq!(plain.said().len(), 6);
    assert!(sorted(&seen) == sorted(&plain), "畫面先存的\n{}\n沒有畫面的\n{}", sorted(&seen).join("\n"), sorted(&plain).join("\n"));
    let around = |h: &H| {
        let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
        let got = crate::ledger_desk::ledger_read(&ledger, &json!({ "room": ROOM }), HER, &json!({ "from": 15, "to": 30 }));
        got["messages"].as_array().unwrap().iter().map(|m| m["msg"].clone()).collect::<Vec<_>>()
    };
    assert_eq!(around(&plain).len(), 16);
    assert_eq!(around(&seen), around(&plain), "夥伴自己領信時看到的前文，寄件人不能少");
}

#[tokio::test]
async fn _5162_最後一位夥伴離開群組_本人還在_之後由畫面自己往下存_關掉重開也一樣() {
    for (restart, failed) in [(false, false), (true, false), (false, true)] {
        let mut h = harness(&TWO).await;
        h.fr.st.lock().unwrap().dm.on = true;
        h.group(group(6, &["T~T-乙"], &[(5, "T-乙")]));
        h.core.pull("startup", T0 + 1).await;
        if failed {
            h.group(group(7, &["T~T-乙"], &[(7, "T-乙")]));
            h.fr.st.lock().unwrap().dm.fail = vec!["room_read".into()];
            h.core.pull("poll", T0 + 2).await;
            h.fr.st.lock().unwrap().dm.fail.clear();
        }
        let mut g = group(9, &["~u:0123456789ab"], &[]);
        let rows = g["messages"].as_array().unwrap().clone();
        g["mine"][0]["read_seq"] = json!(9);
        h.group(g);
        if restart {
            h = h.reopened(T0 + 60_000).await;
        }
        h.core.pull("startup", T0 + 60_001).await;
        let book = h.screen();
        put(&book, GROUP, page(rows, 0, 9));
        assert_eq!(kept(&book, GROUP, 9), (1..=9).collect::<Vec<u64>>(), "重開 {restart}，離開前那次沒拉成 {failed}");
    }
}
