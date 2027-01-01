use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_kit_tests::*;
use serde_json::{json, Value};

#[test]
fn 收下_寫進檔案_推已送達_說要叫醒誰() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0), (B, 0)]);
    let got = ok(ledger_accept(&w, &book(), &batch(json!({A: [view(1, true), view(3, false)], B: [view(1, false), view(3, true)]}), 0, 4)));
    assert_eq!((&got["written_seq"], &got["pull"]), (&json!(4), &json!(false)));
    assert_eq!(got["woken"], json!({A: [{"seq": 1, "wake": {"rank": 1, "total": 1}}], B: [{"seq": 3, "wake": {"rank": 1, "total": 1}}]}));
    assert_eq!(d.text("jsonl").lines().count(), 4, "兩則訊息、兩筆佔位");
    assert_eq!(d.cursor(A), json!({"delivered_seq": 4, "acked_seq": 0, "acked_ahead": []}));
    assert_eq!(d.cursor(B), json!({"delivered_seq": 4, "acked_seq": 2, "acked_ahead": []}));
    let again = ok(ledger_accept(&w, &book(), &batch(json!({A: [view(1, true), view(3, false)]}), 0, 4)));
    assert_eq!((&again["woken"], d.text("jsonl").lines().count()), (&json!({}), 4), "重複收到不寫兩次、不再叫醒");
}

#[test]
fn 收下_後台資料不對就停住_檔案一個字都不動() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    let before = (d.text("jsonl"), d.text("state.json"));
    assert_eq!(ledger_accept(&w, &book(), &batch(json!({}), 3, 2)), json!({"error": "cloud_behind"}));
    for bad in [json!({}), json!({"views": {A: [{"body": "沒有編號"}]}, "since": 3, "seen_from": 0, "last_seq": 4}), json!({"views": {A: [view(4, true), view(4, true)]}, "since": 3, "seen_from": 0, "last_seq": 4})] {
        assert_eq!(ledger_accept(&w, &book(), &bad), json!({"error": "bad_request"}));
    }
    assert_eq!((d.text("jsonl"), d.text("state.json")), before);
}

#[test]
fn 收下_缺欄位的那一則記成佔位_不擋住整個對話_滿頁的最後一則也一樣() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let mut page = batch(json!({A: [view(1, true), {"seq": 2, "from": "~u:1"}]}), 0, 5);
    page["full"] = json!(true);
    let got = ok(ledger_accept(&w, &book(), &page));
    assert_eq!((&got["written_seq"], &got["pull"]), (&json!(2), &json!(true)));
    let mut only_bad = batch(json!({A: [{"seq": 3, "body": "沒有寄件人"}]}), 2, 5);
    only_bad["full"] = json!(true);
    assert_eq!(ok(ledger_accept(&w, &book(), &only_bad))["written_seq"], 3);
    ok(ledger_accept(&w, &book(), &batch(views(A, 4..=5), 3, 5)));
    assert_eq!(seqs(&ok(d.claim(A, "w1", T0))["claimed"]), vec![1, 4, 5]);
}

#[test]
fn 剛加入就被點名_寫者晚知道_補拉後叫得到_水位不越過去() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    ok(ledger_accept(&w, &book(), &batch(json!({A: (1..=51).map(|s| view(s, false)).collect::<Vec<_>>()}), 0, 51)));
    let synced = d.seated(&w, &[(A, 0), (B, 50)]);
    assert_eq!(synced["missing"], json!({B: [[51, 51]]}));
    assert_eq!(d.claim(B, "w1", T0), json!({"error": "need_views", "ranges": [[51, 51]]}));
    assert_eq!(d.cursor(B)["acked_seq"], 50);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view(52, false)]}), 51, 52)));
    assert_eq!(ledger_accept(&w, &book(), &fill_for(B, vec![], 49, 52)), json!({"error": "bad_request"}), "起點不早於他看得到的起點");
    let filled = ok(ledger_accept(&w, &book(), &fill_for(B, vec![view(51, true)], 50, 51)));
    assert_eq!(seqs(&filled["woken"][B]), vec![51]);
    assert_eq!((&filled["pull"], &filled["missing"]), (&json!(true), &json!({B: [[52, 52]]})), "補拉途中收下的新一則還在，也要替他補");
    ok(ledger_accept(&w, &book(), &fill_for(B, vec![view(52, false)], 51, 52)));
    let got = ok(d.claim(B, "w1", T0));
    assert_eq!((seqs(&got["claimed"]), &got["context"]), (vec![51], &json!([])), "加入以前的不給");
    let mine = ok(ledger_read(&d.ledger, &book(), A, &json!({"from": 51, "to": 52})));
    assert_eq!((seqs(&mine["messages"]), &mine["messages"][0]["own"]["for_me"]), (vec![51, 52], &json!(false)), "別人的格子不動");
}

#[test]
fn 換機器搬進已經有這個對話的機器_沒做完的都補得回來() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 30)]);
    let mut first = batch(json!({A: (31..=41).map(|s| view(s, false)).collect::<Vec<_>>()}), 30, 41);
    first["seen_from"] = json!(30);
    ok(ledger_accept(&w, &book(), &first));
    ok(d.claim(A, "w1", T0));
    let mut cloud = members(&[(A, 30), (B, 0)]);
    cloud["cursors"] = json!({B: {"read_seq": 35, "delivered_seq": 41, "acked_seq": 25, "acked_ahead": [[28, 28]]}});
    let synced = ok(ledger_sync(&w, &book(), &cloud, T0));
    assert_eq!((&synced["missing"], &synced["written_seq"]), (&json!({B: [[26, 41]]}), &json!(41)));
    let theirs = vec![view(26, true), view(28, true), view(33, false), view(39, true), view(41, true)];
    let filled = ok(ledger_accept(&w, &book(), &fill_for(B, theirs, 25, 41)));
    assert_eq!((seqs(&filled["woken"][B]), &filled["missing"]), (vec![26, 39, 41], &json!({})));
    let got = ok(d.claim(B, "w2", T0));
    assert_eq!((seqs(&got["again"]), seqs(&got["fresh"])), (vec![26], vec![36, 37, 38, 39, 40, 41]));
    assert_eq!(seqs(&got["claimed"]), vec![26, 39, 41]);
}

#[test]
fn 全新的機器從後台的書籤接著收_後台做過的不重做() {
    let d = desk();
    let w = d.writer();
    let mut cloud = members(&[(A, 0)]);
    cloud["cursors"] = json!({A: {"read_seq": 60, "delivered_seq": 60, "acked_seq": 50, "acked_ahead": [[53, 54]]}});
    assert_eq!(ok(ledger_sync(&w, &book(), &cloud, T0))["written_seq"], 40, "多拉十則當上下文");
    assert_eq!(ledger_report(&w, &book())["members"], json!({}), "後台自己說的不用再回報");
    ok(ledger_accept(&w, &book(), &batch(views(A, 41..=62), 40, 62)));
    let got = ok(d.claim(A, "w1", T0));
    assert_eq!(seqs(&got["claimed"]), vec![51, 52, 55, 56, 57, 58, 59, 60, 61, 62]);
    assert_eq!(seqs(&got["context"]), vec![43, 44, 45, 46, 47, 48, 49, 50, 53, 54]);
}

#[test]
fn 對帳_後台說做過的補記一筆_本機做過的不重做_書籤只往前() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 6);
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1, 5], T0);
    let cloud = json!({"cursors": {A: {"read_seq": 2, "delivered_seq": 3, "acked_seq": 2, "acked_ahead": [[4, 4]]}}});
    let synced = ok(ledger_sync(&w, &book(), &cloud, T0));
    assert_eq!(synced["backfilled"], json!({A: [2, 4]}));
    assert_eq!(d.cursor(A), json!({"delivered_seq": 6, "acked_seq": 2, "acked_ahead": [[4, 5]]}));
    assert_eq!(d.state()["seats"][A]["read_seq"], 6, "後台的已讀比較舊，不往回撥");
    assert_eq!(ok(ledger_sync(&w, &book(), &cloud, T0))["backfilled"], json!({}), "再對一次不重複記");
    let back = json!({"cursors": {A: {"read_seq": 0, "delivered_seq": 0, "acked_seq": 0, "acked_ahead": []}}});
    ok(ledger_sync(&w, &book(), &back, T0));
    assert_eq!(d.cursor(A), json!({"delivered_seq": 6, "acked_seq": 2, "acked_ahead": [[4, 5]]}));
    assert_eq!(seqs(&ok(d.claim(A, "w2", T0 + 11 * MINUTE))["claimed"]), vec![3, 6]);
}

#[test]
fn 回報_只講還欠的_送成功才算講過() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 5);
    ok(ledger_accept(&w, &book(), &batch(json!({}), 5, 6)));
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1, 2, 4], T0);
    let owed = json!({A: {"delivered": 6, "read": 5, "upto": 2, "seqs": [4], "more": false}});
    assert_eq!(ledger_report(&w, &book())["members"], owed, "已讀挑還在的那一號送");
    assert_eq!(ledger_report(&w, &book())["members"], owed, "沒送成功就還欠著");
    ok(ledger_reported(&w, &book(), &owed));
    assert_eq!(ledger_report(&w, &book())["members"], json!({}));
    d.done(A, "w1", &[3, 5], T0);
    assert_eq!(ledger_report(&w, &book())["members"], json!({A: {"delivered": null, "read": null, "upto": 6, "seqs": [], "more": false}}));
}

#[test]
fn 回報_說送出的比本機做到的還多_只記到本機做到的那一號_之後做的照樣回報() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 3);
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1], T0);
    ok(ledger_reported(&w, &book(), &json!({A: {"delivered": 99, "read": 99, "upto": 99, "seqs": []}})));
    let told = &d.state()["seats"][A]["reported"];
    assert_eq!((&told["delivered_seq"], &told["read_seq"], &told["acked_seq"]), (&json!(3), &json!(3), &json!(1)));
    d.done(A, "w1", &[2, 3], T0);
    assert_eq!(ledger_report(&w, &book())["members"], json!({A: {"delivered": null, "read": null, "upto": 3, "seqs": [], "more": false}}));
}

#[test]
fn 名單_拿不到不等於退出_全部退出就停收() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    assert_eq!(ok(ledger_sync(&w, &book(), &json!({"members": null}), T0))["live"], 1);
    ok(d.claim(A, "w1", T0));
    assert_eq!(d.seated(&w, &[])["live"], 0);
    assert_eq!(ledger_accept(&w, &book(), &batch(views(A, 3..=3), 2, 3)), json!({"error": "not_member"}));
    let unknown = json!({"members": [{"id": B}]});
    assert_eq!(ok(ledger_sync(&w, &book(), &unknown, T0))["unplaced"], json!([B]), "不知道他從哪一號看得到就不排位子，免得給他看加入以前的");
    assert_eq!(d.claim(B, "w1", T0), json!({"error": "not_member"}));
}

#[test]
fn 退出後又加入_後台沒給從哪一號看得到就先不復位_不在的那段不給看() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0), (B, 0)]);
    let both = |seq| json!({A: [view(seq, true)], B: [view(seq, true)]});
    ok(ledger_accept(&w, &book(), &batch(both(1), 0, 1)));
    d.seated(&w, &[(B, 0)]);
    ok(ledger_accept(&w, &book(), &batch(json!({B: [view(2, true)]}), 1, 2)));
    let unknown = json!({"members": [{"id": A}, {"id": B}]});
    let synced = ok(ledger_sync(&w, &book(), &unknown, T0));
    assert_eq!((&synced["unplaced"], &synced["live"]), (&json!([A]), &json!(1)), "一直都在的不受影響");
    let read = || ledger_read(&d.ledger, &book(), A, &json!({"from": 1, "to": 9}));
    assert_eq!(read(), json!({"error": "not_member"}));
    d.seated(&w, &[(A, 2), (B, 0)]);
    assert_eq!(ok(read())["messages"], json!([]), "知道起點之後才復位");
}
