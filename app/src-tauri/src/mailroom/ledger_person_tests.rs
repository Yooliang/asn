use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_files::{Access, Writer};
use super::ledger_kit_tests::*;
use super::ledger_upkeep::{ledger_sweep, ledger_trim};
use super::ledger_rooms::LedgerRooms;
use super::ledger_undone::ledger_undone;
use serde_json::{json, Value};

const ME: &str = "u:7";
const HOUR: i64 = 3_600_000;

fn landed(w: &Writer, d: &Desk, n: i64) {
    d.seated(w, &[(A, 0), (ME, 0)]);
    ok(ledger_accept(w, &book(), &batch(views(A, 1..=n), 0, n)));
    let mine = (1..=n).map(|s| view(s, true)).collect();
    let filled = ok(ledger_accept(w, &book(), &fill_for(ME, mine, 0, n)));
    assert_eq!(filled["woken"], json!({}), "本人自己會看，不叫醒");
}

fn names(of: &Value) -> Vec<String> {
    of.as_object().unwrap().keys().cloned().collect()
}

fn mine(d: &Desk, to: i64) -> Vec<i64> {
    let got = ok(ledger_read(&d.ledger, &book(), ME, &json!({"from": 1, "to": to})));
    seqs(&got["messages"])
}

#[test]
fn 橋對帳的名單沒有本人_本人那一格留著_夥伴照舊算退出() {
    let d = desk();
    let w = d.writer();
    landed(&w, &d, 3);
    d.seated(&w, &[(B, 3)]);
    assert_eq!(d.state()["seats"][A]["left_at_seq"], 3);
    assert_eq!(d.state()["seats"][ME]["left_at_seq"], Value::Null);
    assert_eq!(mine(&d, 3), [1, 2, 3]);
}

#[test]
fn 本人那一格缺的不叫橋補_也不替本人回報_不算沒做完的人() {
    let d = desk();
    let w = d.writer();
    landed(&w, &d, 2);
    let got = ok(ledger_accept(&w, &book(), &batch(views(A, 3..=4), 2, 4)));
    assert_eq!(got["missing"], json!({}));
    let again = ok(ledger_sync(&w, &book(), &members(&[(A, 0)]), T0));
    assert_eq!((&again["missing"], &again["live"]), (&json!({}), &json!(1)));
    ok(ledger_mark_read(&d.ledger, &book(), ME, 2));
    let owed = ok(ledger_report(&w, &book()))["members"].clone();
    assert_eq!(names(&owed), [A]);
    assert_eq!(names(&ok(ledger_undone(&w, T0 + 8 * DAY))["rooms"]["r1"]), [A]);
}

#[test]
fn 只剩本人的對話_橋當成沒有人在收() {
    let d = desk();
    let w = d.writer();
    landed(&w, &d, 2);
    let got = d.seated(&w, &[]);
    assert_eq!(got["live"], 0);
    assert_eq!(ledger_accept(&w, &book(), &batch(views(A, 3..=3), 2, 3))["error"], "not_member");
    assert_eq!(mine(&d, 2), [1, 2]);
    assert_eq!(ok(ledger_boot(&w))["rooms"]["r1"]["live"], 0);
    drop(w);
    let mut rooms = LedgerRooms::at(d.home.path());
    crate::rt::block_on(async {
        assert!(rooms.follow(&json!({"dm_rooms": true}), T0 as u64, &|_| {}).await);
        rooms.remember().await;
    });
    assert_eq!(rooms.kind("r1"), None, "橋以為是自己在收，這個對話的信就沒有人交");
}

#[test]
fn 還沒收過信的對話_從夥伴做到哪接著拉_不因為本人在就從頭拉() {
    let d = desk();
    let w = d.writer();
    let mut said = members(&[(A, 0), (ME, 0)]);
    said["cursors"] = json!({ A: {"read_seq": 50, "delivered_seq": 50, "acked_seq": 50, "acked_ahead": []} });
    assert_eq!(ok(ledger_sync(&w, &book(), &said, T0))["written_seq"], 40);
}

#[test]
fn 本人一直沒看_不拖住夥伴做完的那幾則搬進歸檔() {
    let d = desk();
    let w = d.writer();
    landed(&w, &d, 2);
    d.claim(A, "asn", T0);
    d.done(A, "asn", &[1, 2], T0);
    let got = ok(ledger_trim(&w, &book(), T0 + 8 * DAY));
    assert_eq!((got["files"].as_array().unwrap().len(), &got["lagging"]), (1, &json!([])));
    assert_eq!(mine(&d, 2), [1, 2]);
}

#[test]
fn 只有本人那一格的檔_手機就是這樣_沒看完照舊不急著搬走() {
    let d = desk();
    let w = d.writer();
    landed(&w, &d, 2);
    d.seated(&w, &[]);
    assert_eq!(ok(ledger_trim(&w, &book(), T0 + 8 * DAY))["files"], json!([]));
}

#[test]
fn 橋要交的信和保底掃描_都只算夥伴的_不碰本人那一格() {
    let d = desk();
    let w = d.writer();
    landed(&w, &d, 2);
    let letters = ok(ledger_letters_in(&d.ledger, "r1", T0, false))["letters"].clone();
    let whose: Vec<(&str, i64)> = letters.as_array().unwrap().iter().map(|l| (l["member"].as_str().unwrap(), l["seq"].as_i64().unwrap())).collect();
    assert_eq!(whose, [(A, 1), (A, 2)]);
    let tried = |who: &str| (1..=4).map(|i| json!({"v": 1, "e": "claimed", "seq": 1, "m": who, "at": T0 + i * HOUR, "by": format!("w{i}"), "until": T0 + i * HOUR + 1})).collect::<Vec<_>>();
    let mut room = w.ledger.room(&book(), Access::Change).ok().unwrap();
    room.add_events([tried(A), tried(ME)].concat()).ok().unwrap();
    room.save().ok().unwrap();
    drop(room);
    assert_eq!(ok(ledger_sweep(&w, T0 + 9 * HOUR))["rooms"], json!({"r1": {A: [1]}}));
}
