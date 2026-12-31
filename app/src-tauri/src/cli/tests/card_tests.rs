use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use crate::cli::card::{card_label, failure, parse_args, success_line};

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";

fn known(url: &str) -> Fx {
    let f = fx(url, Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn card_backend(reply: fn(&serde_json::Value) -> Resp) -> Fake {
    Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [
            {"id": "g1", "name": "客服群", "last_seq": 9, "mine": [{"member": "T~T-視窗甲", "read_seq": 2}]},
            {"id": "g2", "name": "別人的群", "last_seq": 3, "mine": [{"member": "T~T-別人", "read_seq": 0}]}
        ]})),
        "room_card_use" => reply(&req.json()),
        _ => Resp::json(404, json!({})),
    })
}

#[test]
fn 參數檢查() {
    let p = |a: &[&str]| parse_args(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    let ok = p(&["--room", "客服群", "--seq", "7", "--kind", "ask"]).unwrap();
    assert_eq!((ok.room.as_deref(), ok.seq, ok.kind.as_deref()), (Some("客服群"), Some(7), Some("ask")));
    assert_eq!(p(&["--room", "g", "--seq", "1", "--kind", "exec"]).unwrap().kind.as_deref(), Some("exec"));
    for (bad, re) in [
        (vec!["--seq", "7", "--kind", "ask"], "--room"),
        (vec!["--room", "g", "--kind", "ask"], "--seq"),
        (vec!["--room", "g", "--seq", "0", "--kind", "ask"], "大於 0"),
        (vec!["--room", "g", "--seq", "第七則", "--kind", "ask"], "大於 0"),
        (vec!["--room", "g", "--seq", "-3", "--kind", "ask"], "大於 0"),
        (vec!["--room", "g", "--seq", "7"], "其中之一"),
        (vec!["--room", "g", "--seq", "7", "--kind", "both"], "其中之一"),
        (vec!["--room", "g", "--seq", "7", "--kind", "ASK"], "其中之一"),
        (vec!["--room", "g", "--seq", "7", "--kind", "ask", "--to", "誰"], "不認得的參數"),
        (vec!["--room"], "缺少參數"),
    ] {
        let e = p(&bad).unwrap_err();
        assert!(e.code == 1 && e.msg.contains(re), "{bad:?} → {}", e.msg);
    }
}

#[test]
fn 成功_詢問卡_送出群組序號卡別_印剩幾張() {
    let b = card_backend(|_| Resp::ok(json!({"remaining": 4})));
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "客服群", "--seq", "7", "--kind", "ask"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("已扣 1 張詢問卡，剩 4 張"), "{out}");
    let post = b.of("room_card_use").into_iter().next().unwrap();
    let body = post.json();
    assert_eq!((body["room"].as_str(), body["partner_id"].as_str(), body["seq"].as_u64(), body["kind"].as_str()), (Some("g1"), Some(ME), Some(7), Some("ask")));
    assert_eq!(post.param("room").as_deref(), Some("g1"));
    assert!(body.get("as_agent").is_none() && body.get("member").is_none() && body.get("target").is_none(), "用夥伴編號認人，不送視窗名；扣誰由後台從發言者取，不帶");
}

#[test]
fn 成功_執行卡_字用執行卡_剩零張也是成功() {
    let b = card_backend(|_| Resp::ok(json!({"remaining": 0})));
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "12", "--kind", "exec"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("已扣 1 張執行卡，剩 0 張"), "{out}");
    assert_eq!(b.of("room_card_use").pop().unwrap().json()["kind"].as_str(), Some("exec"));
}

#[test]
fn 卡用完_結束碼_10_兩種卡各自的字() {
    for (kind, label) in [("ask", "詢問卡"), ("exec", "執行卡")] {
        let b = card_backend(|_| Resp::json(409, json!({"error": "card_empty"})));
        let f = known(&b.url());
        let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", kind], "");
        assert_eq!(c, 10, "{kind}：{err}");
        assert!(err.contains(&format!("對方的{label}用完了，請對方找這個 AI 的主人補卡")) && !out.contains("已扣"), "{kind}：{err}");
    }
}

#[test]
fn 問的人已離開群組_結束碼_11() {
    let b = card_backend(|_| Resp::json(403, json!({"error": "forbidden"})));
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", "ask"], "");
    assert_eq!(c, 11, "{err}");
    assert!(err.contains("問的人已經不在群組裡，不能扣他的卡") && !out.contains("已扣"), "{err}");
}

#[test]
fn 後台查不到主人_不說成離開群組_結束碼_13() {
    let b = card_backend(|_| Resp::json(409, json!({"error": "no_owner"})));
    let f = known(&b.url());
    for kind in ["ask", "exec"] {
        let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", kind], "");
        assert_eq!(c, 13, "{kind}：{err}");
        assert!(err.contains("後台查不到這台電腦的主人，扣不了卡") && !err.contains("已經不在群組裡") && !out.contains("已扣"), "{kind}：{err}");
    }
}

#[test]
fn 狀態碼不同也認錯誤代碼_找不到那則訊息與其他後端錯誤各有結束碼() {
    for status in [400, 403, 409, 422] {
        assert_eq!(failure("ask", &format!("room_card_use HTTP {status} card_empty")).code, 10, "{status}");
        assert_eq!(failure("ask", &format!("room_card_use HTTP {status} forbidden")).code, 11, "{status}");
    }
    assert_eq!(failure("ask", "room_card_use HTTP 403 not_member").code, 3, "not_member 與 forbidden 是兩回事");
    assert_eq!(failure("ask", "room_card_use HTTP 403").code, 4, "沒有代碼不亂猜");
    assert_eq!(failure("exec", "room_card_use HTTP 409 no_cards").code, 4, "no_cards 後台已拿掉，不再有專屬結束碼");
    assert_eq!(failure("ask", "room_card_use HTTP 404 not_found").code, 3);
    assert_eq!(failure("ask", "room_card_use HTTP 500 boom").code, 4);
    assert_eq!(failure("ask", "room_card_use 連不上").code, 4);
}

#[test]
fn 後台沒回剩幾張_當作後端錯誤_不假裝成功() {
    assert_eq!(success_line("ask", &json!({"remaining": 2})).unwrap(), "已扣 1 張詢問卡，剩 2 張");
    assert_eq!(success_line("exec", &json!({"remaining": 3, "repeat": true})).unwrap(), "這一則已經扣過了，執行卡剩 3 張");
    assert_eq!(success_line("ask", &json!({"remaining": 3, "repeat": false})).unwrap(), "已扣 1 張詢問卡，剩 3 張");
    for bad in [json!({}), json!({"remaining": "2"}), json!({"remaining": -1}), json!(null)] {
        let e = success_line("ask", &bad).unwrap_err();
        assert_eq!(e.code, 4, "{bad}");
        assert!(e.msg.contains("同一個 --seq 再扣一次") && !e.msg.contains("room-read"), "{bad}：{}", e.msg);
    }
    assert_eq!((card_label("ask"), card_label("exec")), ("詢問卡", "執行卡"));
}

#[test]
fn 不在的群組被擋_不送扣卡() {
    let b = card_backend(|_| Resp::ok(json!({"remaining": 1})));
    let f = known(&b.url());
    let (c, _, err) = go(&f.env, &["room", "card-use", "--room", "別人的群", "--seq", "7", "--kind", "ask"], "");
    assert_eq!(c, 3, "{err}");
    assert!(err.contains("不在這個群組"), "{err}");
    assert!(b.of("room_card_use").is_empty(), "不在群組就不送扣卡");
}

#[test]
fn 參數不合法_不連後台() {
    let b = card_backend(|_| Resp::ok(json!({"remaining": 1})));
    let f = known(&b.url());
    let (c, _, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", "both"], "");
    assert_eq!(c, 1, "{err}");
    assert!(b.of("room_card_use").is_empty() && b.of("room_list").is_empty());
}

#[test]
fn 認不出夥伴編號_不連後台_結束碼_3() {
    let b = card_backend(|_| Resp::ok(json!({"remaining": 1})));
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", "ask"], "");
    assert_eq!(c, 3, "{err}");
    assert!(err.contains("認不出你是哪一位夥伴") && !out.contains("已扣"), "{err}");
    assert!(b.of("room_card_use").is_empty() && b.of("room_list").is_empty());
}

#[test]
fn 同一則重扣印已扣過_問的人是主人免扣() {
    let b = card_backend(|_| Resp::ok(json!({"remaining": 2, "repeat": true})));
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", "ask"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("這一則已經扣過了，詢問卡剩 2 張") && !out.contains("已扣 1 張"), "{out}");
    let b = card_backend(|_| Resp::ok(json!({"free": true})));
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["room", "card-use", "--room", "g1", "--seq", "7", "--kind", "exec"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("問的人是你的主人，不用扣卡") && !out.contains("已扣"), "{out}");
}
