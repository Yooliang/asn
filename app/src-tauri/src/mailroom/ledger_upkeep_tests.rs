use super::inbox_ledger::seq_of;
use super::ledger_cloud::*;
use super::ledger_desk::*;
use super::ledger_files::{Access, Ledger};
use super::ledger_kit_tests::*;
use super::ledger_process_tests::{all_ok, child, numbers};
use super::ledger_upkeep::*;
use serde_json::{json, Value};

#[cfg(unix)]
#[test]
fn 歸檔_資料夾只有本人進得去_檔只有本人讀得到() {
    use std::os::unix::fs::PermissionsExt;
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view_at(1, false, T0 - 9 * DAY), view(2, false)]}), 0, 2)));
    ok(d.claim(A, "w1", T0));
    ok(ledger_trim(&w, &book(), T0));
    let mode = |p: std::path::PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(d.ledger.root.join("archive")), mode(d.ledger.archive_dir("r1"))), (0o700, 0o700));
    assert_eq!(mode(d.ledger.archive_dir("r1").join("2026-12-15.jsonl")), 0o600);
}

#[test]
fn 切檔後的熱檔與歸檔_每一號只有一份() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let list: Vec<Value> = (1..=6).map(|s| view_at(s, true, T0 - (12 - s) * DAY)).collect();
    ok(ledger_accept(&w, &book(), &batch(json!({A: list}), 0, 6)));
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1, 2, 3, 4, 5, 6], T0);
    ok(ledger_trim(&w, &book(), T0));
    let room = d.ledger.room(&book(), Access::Look).ok().unwrap();
    assert_eq!((room.archives.len(), room.hot.iter().map(seq_of).collect::<Vec<_>>()), (5, vec![6]));
    assert_eq!(room.rows_after(0).unwrap().iter().map(seq_of).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5, 6]);
    assert_eq!(d.text("ledger.jsonl").lines().count(), 2, "切走又做完的事件一起拿掉，只剩第 6 則的");
}

#[test]
fn 狀態檔壞掉_寫者重建時把歸檔清單也找回來() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let list: Vec<Value> = (1..=4).map(|s| view_at(s, true, if s <= 2 { T0 - 9 * DAY } else { T0 })).collect();
    ok(ledger_accept(&w, &book(), &batch(json!({A: list}), 0, 4)));
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1, 2], T0);
    ok(ledger_trim(&w, &book(), T0));
    std::fs::write(d.file("state.json"), "{").unwrap();
    let mut cloud = members(&[(A, 0)]);
    cloud["cursors"] = json!({A: {"read_seq": 4}});
    assert_eq!(ok(ledger_sync(&w, &book(), &cloud, T0))["written_seq"], 4);
    assert_eq!(d.state()["archives"], json!([{"day": "2026-12-15", "from": 1, "to": 2}]));
    assert_eq!(d.cursor(A)["acked_seq"], 2, "還有第 3、4 則沒做完");
    assert_eq!(seqs(&ok(d.claim(A, "w2", T0 + 11 * MINUTE))["again"]), vec![3, 4]);
}

#[test]
fn 切檔_落後的人還沒處理的先留著_滿三十天照切_切走的照樣領得到() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let list: Vec<Value> = [40, 9, 8, 0].iter().zip(1..).map(|(days, s)| view_at(s, true, T0 - days * DAY)).collect();
    ok(ledger_accept(&w, &book(), &batch(json!({A: list}), 0, 4)));
    let cut = ok(ledger_trim(&w, &book(), T0));
    assert_eq!((&cut["files"], &cut["lagging"]), (&json!([{"day": "2026-11-14", "from": 1, "to": 1}]), &json!([A])));
    assert_eq!(ok(ledger_trim(&w, &book(), T0 - 100 * DAY))["files"], json!([]), "時鐘倒退不亂切");
    let got = ok(d.claim(A, "w1", T0));
    assert_eq!(seqs(&got["claimed"]), vec![1, 2, 3, 4]);
    d.done(A, "w1", &[1, 2, 3, 4], T0);
    assert_eq!(d.cursor(A)["acked_seq"], 4);
    ok(ledger_trim(&w, &book(), T0));
    assert_eq!(d.state()["archives"].as_array().unwrap().len(), 3);
    ok(ledger_accept(&w, &book(), &batch(views(A, 5..=5), 4, 5)));
    let next = ok(d.claim(A, "w2", T0));
    assert_eq!((seqs(&next["context"]), seqs(&next["fresh"])), (vec![1, 2, 3, 4], vec![5]), "上下文跨到歸檔由工具自己翻");
}

#[test]
fn 歸檔滿九十天才清_書籤不倒退_沒處理的那段當成後台沒有() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view_at(1, true, T0 - 31 * DAY), view_at(2, true, T0)]}), 0, 2)));
    ok(ledger_trim(&w, &book(), T0));
    let days = || std::fs::read_dir(d.ledger.archive_dir("r1")).unwrap().count();
    assert_eq!((ok(ledger_purge(&w, T0 + 59 * DAY))["rooms"].clone(), days()), (json!({}), 1));
    assert_eq!((ok(ledger_purge(&w, T0 + 60 * DAY))["rooms"].clone(), days()), (json!({"r1": ["2026-11-23"]}), 0));
    let got = ok(d.claim(A, "w1", T0 + 60 * DAY));
    assert_eq!((seqs(&got["claimed"]), &d.cursor(A)["acked_seq"]), (vec![2], &json!(1)));
    assert_eq!(ok(ledger_read(&d.ledger, &book(), A, &json!({"from": 1, "to": 1}))), json!({"ok": true, "messages": [], "missing": []}));
}

#[test]
fn 保底掃描_四次都沒做完的記終局_只講一次() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 2);
    let mut now = T0;
    for i in 0..4 {
        assert_eq!(seqs(&ok(d.claim(A, &format!("w{i}"), now))["claimed"]), vec![1, 2]);
        now += 11 * MINUTE;
    }
    assert_eq!(ok(ledger_sweep(&w, now - 5 * MINUTE))["rooms"], json!({}), "還在期限內不動");
    assert_eq!(ok(d.claim(A, "w9", now))["claimed"], json!([]));
    assert_eq!(ok(ledger_sweep(&w, now))["rooms"], json!({"r1": {A: [1, 2]}}));
    assert_eq!(ok(ledger_sweep(&w, now))["rooms"], json!({}));
    assert_eq!(d.cursor(A)["acked_seq"], 2);
}

#[test]
fn _8809_時間往回調_第四次還在做的那封_保底掃描先不收() {
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    let fast = T0 + 8 * 60 * MINUTE;
    for i in 0..4 {
        ok(d.claim(A, &format!("w{i}"), fast + i * 11 * MINUTE));
    }
    assert_eq!(ok(ledger_sweep(&w, T0 + 15 * MINUTE))["rooms"], json!({}));
    d.done(A, "w3", &[1], T0 + 16 * MINUTE);
    assert_eq!(d.cursor(A)["acked_seq"], 1);
}

#[cfg(unix)]
#[test]
fn 清除_鎖檔要是原來那一個_不能刪掉重建() {
    use std::os::unix::fs::MetadataExt;
    let d = desk();
    let w = d.writer();
    d.with_letters(&w, 1);
    let held = std::fs::File::open(d.file("lock")).unwrap();
    ok(ledger_wipe(&w));
    assert_eq!(std::fs::metadata(d.file("lock")).unwrap().ino(), held.metadata().unwrap().ino());
}

#[test]
fn 清除_整台清到只剩鎖檔_只清本人就別人照舊() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0), ("u:me", 0)]);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [view_at(1, true, T0 - 9 * DAY), view(2, true)], "u:me": [view_at(1, false, T0 - 9 * DAY), view(2, false)]}), 0, 2)));
    ok(d.claim(A, "w1", T0));
    d.done(A, "w1", &[1], T0);
    ok(ledger_mark_read(&d.ledger, &book(), "u:me", 2));
    assert_eq!(ok(ledger_trim(&w, &book(), T0))["files"][0]["to"], 1);
    std::fs::write(d.ledger.root.join("accounts.json"), "{}").unwrap();
    ok(ledger_forget(&d.ledger));
    assert!(!d.ledger.root.join("accounts.json").exists());
    assert_eq!(ledger_mark_read(&d.ledger, &book(), "u:me", 2), json!({"error": "not_member"}));
    assert_eq!(seqs(&ok(d.claim(A, "w1", T0 + MINUTE))["again"]), vec![2], "夥伴領著的照舊");
    std::fs::write(d.file("jsonl.99.tmp"), "寫到一半的內文").unwrap();
    ok(ledger_wipe(&w));
    let names: Vec<_> = std::fs::read_dir(d.ledger.root.join("rooms")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, vec![std::ffi::OsString::from("r1.lock")]);
    assert_eq!(std::fs::read_dir(d.ledger.root.join("archive")).unwrap().count(), 0);
    assert_eq!(ok(ledger_boot(&w))["rooms"], json!({}));
}

#[test]
fn 搬進個人資料夾之後_舊位置留的那份跟著清_別人的那份不碰() {
    let d = desk();
    d.with_letters(&d.writer(), 1);
    std::fs::write(d.ledger.root.join("accounts.json"), "{}").unwrap();
    let at = |node: &str| crate::person::Person::of(d.home.path(), node);
    assert_eq!(at("w01").move_in(1).len(), 1);
    let (mine, other) = (Ledger::at(&at("w01").home_of("ledger")), Ledger::at(&at("w02").home_of("ledger")));
    let left = |ledger: &Ledger| (ledger.root.join("accounts.json").exists(), ledger.file("r1", "jsonl").exists());
    assert!(mine.root != d.ledger.root && other.root != d.ledger.root);
    ok(ledger_forget(&other));
    ok(other.write_once(|w| Ok(ledger_wipe(w))).ok().unwrap());
    assert_eq!([left(&mine), left(&d.ledger)], [(true, true), (true, true)]);
    ok(ledger_forget(&mine));
    assert_eq!([left(&mine), left(&d.ledger)], [(false, true), (false, true)], "登出只清帳號清單");
    ok(mine.write_once(|w| Ok(ledger_wipe(w))).ok().unwrap());
    assert_eq!([left(&mine), left(&d.ledger)], [(false, false), (false, false)], "這台被移除就整份清掉");
}

#[test]
fn 只登出_程式還拿著寫者鎖也清得掉() {
    let d = desk();
    let _w = d.writer();
    std::fs::write(d.ledger.root.join("accounts.json"), "{}").unwrap();
    ok(ledger_forget(&d.ledger));
    assert!(!d.ledger.root.join("accounts.json").exists());
}

#[test]
fn 換機器搬進來_沒做完的已經切進歸檔也補得回來() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 30)]);
    let mut first = batch(json!({A: (31..=40).map(|s| view_at(s, false, T0 - 9 * DAY)).chain([view(41, false)]).collect::<Vec<_>>()}), 30, 41);
    first["seen_from"] = json!(30);
    ok(ledger_accept(&w, &book(), &first));
    ok(d.claim(A, "w1", T0));
    ok(ledger_trim(&w, &book(), T0));
    assert_eq!(d.state()["archives"], json!([{"day": "2026-12-15", "from": 1, "to": 40}]));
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
fn 一邊收一邊切檔_同時讀與領都不漏不重() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let children = vec![child(d.home.path(), "read", ""), child(d.home.path(), "claim", "a"), child(d.home.path(), "claim", "b")];
    std::fs::write(d.home.path().join("go"), "").unwrap();
    for i in 0..30 {
        let since = i * 5;
        let list: Vec<Value> = (since + 1..=since + 5).map(|s| view_at(s, true, T0 - (40 - i) * DAY)).collect();
        ok(ledger_accept(&w, &book(), &batch(json!({ A: list }), since, since + 5)));
        ok(ledger_trim(&w, &book(), T0));
    }
    std::fs::write(d.home.path().join("stop"), "").unwrap();
    all_ok(children);
    let mut all: Vec<i64> = ["a", "b"].iter().flat_map(|n| numbers(&d.home.path().join(format!("claimed-{n}")))).collect();
    all.sort_unstable();
    assert_eq!(all, (1..=150).collect::<Vec<_>>());
    ok(ledger_trim(&w, &book(), T0));
    assert_eq!((d.state()["archives"].as_array().unwrap().len(), d.text("jsonl").as_str(), d.text("ledger.jsonl").as_str()), (30, "", ""));
}

#[test]
fn 歸檔壞一行_不當成沒有_補拉後補回那個歸檔() {
    let d = desk();
    let w = d.writer();
    d.seated(&w, &[(A, 0)]);
    let old = |s| view_at(s, true, T0 - 31 * DAY);
    ok(ledger_accept(&w, &book(), &batch(json!({A: [old(1), old(2), old(3), view(4, true)]}), 0, 4)));
    ok(ledger_trim(&w, &book(), T0));
    let file = d.ledger.archive_dir("r1").join("2026-11-23.jsonl");
    let good = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, good.replacen("\"seq\":2", "\"seq\":\"二\"", 1)).unwrap();
    assert_eq!(d.claim(A, "w1", T0), json!({"error": "need_views", "ranges": [[2, 2]]}));
    assert_eq!(ok(ledger_read(&d.ledger, &book(), A, &json!({"from": 1, "to": 4})))["missing"], json!([[2, 2]]));
    ok(ledger_accept(&w, &book(), &fill_for(A, vec![old(2)], 1, 2)));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), good);
    assert_eq!(seqs(&ok(d.claim(A, "w1", T0))["claimed"]), vec![1, 2, 3, 4]);
}
