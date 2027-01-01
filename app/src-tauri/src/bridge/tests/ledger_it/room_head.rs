use super::rooms_back::{asked, old_ones, posts, refuse, say, waiting};
use super::*;

async fn say_in(h: &mut H, head: &str, text: &str) {
    say(h, &format!("[RELAY 寄信] {head}\n{text}"), T0 + 3_000).await;
}

fn waits(h: &H) -> bool {
    std::fs::read_to_string(h.work.path().join("pending.json")).is_ok_and(|t| serde_json::from_str::<Value>(&t).unwrap()["pending"].as_array().is_some_and(|p| p.iter().any(|p| p["replied"] != true)))
}

#[tokio::test]
async fn _9413_抬頭寫房間編號_回某一則_序號和信件編號都認得_當成回了那一封() {
    for re in ["7".to_string(), uid(7)] {
        let mut h = waiting(7).await;
        assert!(waits(&h));
        say_in(&mut h, &format!("room={ROOM} re={re} reply=yes"), "好的").await;
        let got = posts(&h);
        assert_eq!((got.len(), old_ones(&h).len()), (1, 0), "{re}：{got:?}");
        assert_eq!((&got[0]["room"], &got[0]["reply_to"], &got[0]["body"], &got[0]["expects_reply"]), (&json!(ROOM), &json!(7), &json!("好的"), &json!(true)));
        assert!(!waits(&h), "{re}：回過了就不再等");
    }
}

#[tokio::test]
async fn _9413_抬頭只寫房間編號_當成另一封新的信_原來那封還在等() {
    let mut h = waiting(1).await;
    say_in(&mut h, &format!("room={ROOM} reply=no"), "另外一件事").await;
    let got = posts(&h);
    assert_eq!((got.len(), old_ones(&h).len(), asked(&h, "pair_open").len()), (1, 0, 0));
    assert_eq!((&got[0]["body"], &got[0]["from_agent"], got[0].get("reply_to")), (&json!("另外一件事"), &json!("T-乙"), None));
    assert!(waits(&h));
}

#[tokio::test]
async fn _9413_引擎回某一封時抬頭寫同一個房間_就是回那一封_抬頭不寄出去() {
    for (head, forget) in [("reply=no", false), ("", false), ("reply=no", true)] {
        let mut h = waiting(1).await;
        if forget {
            h.core.forget_letter_seats_for_test();
        }
        h.core.on_reply("T-乙", &format!("[RELAY 寄信] room={ROOM} {head}\n好的"), Some(uid(1))).await;
        let got = posts(&h);
        assert_eq!((got.len(), old_ones(&h).len()), (1, 0), "{head} {forget}");
        assert_eq!((&got[0]["body"], &got[0]["reply_to"]), (&json!("好的"), &json!(1)));
    }
}

#[tokio::test]
async fn _9413_引擎回某一封時抬頭寫別的房間_不寄給那一封的寄件人() {
    let mut h = waiting(1).await;
    h.core.on_reply("T-乙", "[RELAY 寄信] room=dm-00000000000000000009 reply=no\n給別人的話", Some(uid(1))).await;
    let tried = asked(&h, "room_post");
    assert_eq!((posts(&h).len(), old_ones(&h).len(), tried.len()), (0, 0, 1));
    assert_eq!((&tried[0]["room"], &tried[0]["body"], tried[0].get("reply_to")), (&json!("dm-00000000000000000009"), &json!("給別人的話"), None));
    assert!(waits(&h), "原來那封還在等");
}

#[tokio::test]
async fn _9413_橋不記得那封了_照房間和序號從本機帳本找回來() {
    let h = waiting(3).await;
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + 10_000).await;
    h.core.pull("startup", T0 + 10_001).await;
    say_in(&mut h, &format!("room={ROOM} re=3 reply=no"), "晚點才回").await;
    let got = posts(&h);
    assert_eq!((got.len(), old_ones(&h).len()), (1, 0));
    assert_eq!(got[0]["reply_to"], json!(3));
    assert!(h.core.log.has(&format!("id={}", uid(3))), "認得是哪一封");
}

#[tokio::test]
async fn _9413_帳本裡沒有那個序號_照寫的序號寄() {
    let mut h = waiting(1).await;
    say_in(&mut h, &format!("room={ROOM} re=99 reply=no"), "好的").await;
    assert_eq!((posts(&h).len(), &posts(&h)[0]["reply_to"]), (1, &json!(99)));
}

#[tokio::test]
async fn _9413_只寫房間的寄不進去_或抬頭寫錯_告訴寫的人_不改走舊的() {
    let other = "dm-00000000000000000009";
    for (head, code, said) in [
        (format!("room={ROOM} reply=no"), Some((403, "not_member")), "沒有寄出去（你不在這個房間裡"),
        (format!("room={ROOM} reply=no"), Some((503, "gateway")), "連線或後台暫時有問題"),
        (format!("room={other} re={} reply=no", uid(1)), None, "找不到信件"),
        ("room=G-小組 reply=no".to_string(), None, "不是一對一的房間"),
        (format!("room={ROOM} reply=no"), Some((409, "not_receivable")), "對方現在不能收信"),
        (format!("room={ROOM} reply=no"), Some((400, "bad_body")), "後台拒絕"),
        (format!("room={ROOM}"), None, "少了 reply=yes 或 reply=no"),
        (format!("room={ROOM} re=1"), None, "少了 reply=yes 或 reply=no"),
    ] {
        let mut h = waiting(1).await;
        if let Some(code) = code {
            refuse(&h, &[code]);
        }
        say_in(&mut h, &head, "第一句").await;
        assert_eq!((posts(&h).len(), old_ones(&h).len()), (0, 0), "{head}");
        let told = h.said().last().unwrap().clone();
        assert!(told.contains(said) && told.contains("第一句"), "{head}：{told}");
    }
}

#[tokio::test]
async fn _9413_回信被後台拒絕_教他重寄時寫房間編號() {
    let mut h = waiting(1).await;
    refuse(&h, &[(409, "not_receivable")]);
    say(&mut h, "好的", T0 + 3_000).await;
    let told = h.said().last().unwrap().clone();
    assert!(told.contains(&format!("[RELAY 寄信] room={ROOM} re=1 reply=no")), "{told}");
}

#[tokio::test]
async fn _9413_拿別人那封的編號寄給別人又被拒絕_教他重寄時不寫那個房間() {
    let mut h = waiting(3).await;
    {
        let mut st = h.fr.st.lock().unwrap();
        (st.send_fail_n, st.send_fail_code, st.send_fail_err) = (1, 400, "not_receivable".into());
    }
    h.core.on_worker_line(res(&reply_block("T-甲", &format!("[RELAY 寄信] to=X9/小明 re={} reply=no\n給小明的", uid(3)))), T0 + 3_000).await;
    let told = h.said().last().unwrap().clone();
    assert!(told.contains("to=X9/小明 re=") && !told.contains(ROOM), "{told}");
}

#[tokio::test]
async fn _9413_沒有內文_或開關關著_都說沒寄出去() {
    let mut h = waiting(1).await;
    say_in(&mut h, &format!("room={ROOM} reply=no"), "").await;
    assert!(h.said().last().unwrap().contains("沒有內文"));
    h.fr.st.lock().unwrap().dm.on = false;
    h.core.pull("poll", T0 + 4_000).await;
    say_in(&mut h, &format!("room={ROOM} reply=no"), "第一句").await;
    assert!(h.said().last().unwrap().contains("沒有寄出去"));
    assert_eq!((posts(&h).len(), old_ones(&h).len()), (0, 0));
}

#[tokio::test]
async fn _9413_兩個房間都有同一個序號_寫哪個房間就回哪個房間的那一則() {
    let other = "dm-00000000000000000009";
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    {
        let mut st = h.fr.st.lock().unwrap();
        let seats = st.dm.rooms[ROOM].seats.clone();
        st.dm.rooms.insert(other.into(), DmRoom { seats, ..Default::default() });
    }
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(7, letter(1, json!({})));
    {
        let mut st = h.fr.st.lock().unwrap();
        let room = st.dm.rooms.get_mut(other).unwrap();
        room.last = 7;
        room.letters.push(letter(2, json!({ "seq": 7, "seat": HER })));
    }
    h.core.pull_mail("bell-mail", T0 + 2).await;
    for room in [ROOM, other] {
        say_in(&mut h, &format!("room={room} re=7 reply=no"), room).await;
    }
    let got: Vec<_> = posts(&h).iter().map(|p| (p["room"].clone(), p["body"].clone(), p["reply_to"].clone())).collect();
    assert_eq!(got, [(json!(ROOM), json!(ROOM), json!(7)), (json!(other), json!(other), json!(7))]);
}

#[tokio::test]
async fn _9413_直接寫房間的長信分幾則寄_只有最後一則要等回信() {
    let mut h = waiting(1).await;
    say_in(&mut h, &format!("room={ROOM} reply=yes"), &"很長的一句話。\n".repeat(5_000)).await;
    let waits: Vec<_> = posts(&h).iter().map(|p| p["expects_reply"] == true).collect();
    assert_eq!(waits, [false, false, true]);
}
