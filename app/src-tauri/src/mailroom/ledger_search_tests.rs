use super::ledger_cloud::*;
use super::ledger_files::Writer;
use super::ledger_kit_tests::*;
use super::ledger_search::*;
use super::ledger_upkeep::*;
use serde_json::{json, Value};

const ME: &str = "u:11111111-1111-1111-1111-111111111111";

fn room(id: &str) -> Value {
    json!({"room": id})
}

fn said(seq: i64, body: &str, ms: i64) -> Value {
    let mut v = view_at(seq, false, ms);
    v["body"] = json!(body);
    v
}

fn fill(w: &Writer, id: &str, seats: &[(&str, i64)], list: Vec<Value>) {
    let last = list.last().map_or(0, |v| v["seq"].as_i64().unwrap());
    ok(ledger_sync(w, &room(id), &members(seats), T0));
    ok(ledger_accept(w, &room(id), &batch(json!({ME: list}), 0, last)));
}

fn found(d: &Desk, query: &str) -> Vec<(String, i64)> {
    let got = ok(ledger_search(&d.ledger, ME, query, LIMIT));
    got["hits"].as_array().unwrap().iter().map(|h| (h["room"].as_str().unwrap().to_string(), h["seq"].as_i64().unwrap())).collect()
}

fn at(id: &str, seq: i64) -> (String, i64) {
    (id.to_string(), seq)
}

fn snapshot(d: &Desk) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    let mut dirs = vec![d.ledger.root.clone()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() { dirs.push(path) } else { out.push((path.clone(), std::fs::read(path).unwrap())) }
        }
    }
    out.sort();
    out
}

#[test]
fn 搜尋_規則和共用測試資料一致() {
    let v: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/ledger-search.json")).expect("vectors parse");
    assert_eq!((v["limits"]["limit"].as_u64(), v["limits"]["per_room"].as_u64()), (Some(LIMIT as u64), Some(PER_ROOM as u64)));
    let cases = v["cases"].as_array().expect("cases");
    assert!(cases.len() >= 30);
    let wrong: Vec<String> = cases
        .iter()
        .filter_map(|c| {
            let got = if c["fn"] == "top" { ledger_top(&c["in"]) } else { ledger_match(&c["in"]) };
            (got != c["out"]).then(|| format!("{}\n  got  {}\n  want {}", c["name"], got, c["out"]))
        })
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn 搜尋_這台沒有帳本要分得出來_不是空清單_也不順手建檔() {
    let d = desk();
    assert_eq!(ledger_search(&d.ledger, ME, "開會", LIMIT), json!({"error": "no_ledger"}));
    assert!(!d.ledger.root.exists());
}

#[test]
fn 搜尋_群組和一對一都找得到_新的在前() {
    let d = desk();
    let w = d.writer();
    let mut own = said(3, "會後再說", T0 + 1500);
    own["from"] = json!(format!("~{ME}"));
    fill(&w, "r1", &[(ME, 0)], vec![said(1, "早安", T0), said(2, "明天開會", T0 + 1000), own]);
    let mut pair = members(&[(ME, 0)]);
    pair["kind"] = json!("pair");
    let talk = |seq: i64, from: &str, body: &str, ms: i64| {
        let mut v = said(seq, body, ms);
        v["from"] = json!(from);
        v["from_node"] = json!("家裡");
        v["legacy_id"] = json!(format!("m{seq}"));
        v
    };
    ok(ledger_sync(&w, &room("dm-1"), &pair, T0));
    ok(ledger_accept(&w, &room("dm-1"), &batch(json!({ME: [talk(1, "p:佩佩", "好的", T0), talk(2, ME, "開會前先看報價", T0 + 2000)]}), 0, 2)));
    let got = ok(ledger_search(&d.ledger, ME, "開會", LIMIT));
    assert_eq!(found(&d, "開會"), vec![at("dm-1", 2), at("r1", 2)]);
    let (mine, theirs) = (&got["hits"][0], &got["hits"][1]);
    assert_eq!((&mine["mine"], &mine["kind"], &mine["legacy_id"], &mine["after"]), (&json!(true), &json!("pair"), &json!("m2"), &json!("前先看報價")));
    assert_eq!(mine["peer"], json!({"id": "p:佩佩", "node": "家裡", "name": "王小明"}));
    assert_eq!((&theirs["mine"], &theirs["from_name"], &theirs["before"], &theirs["at_ms"]), (&json!(false), &json!("王小明"), &json!("明天"), &json!(T0 + 1000)));
    assert_eq!((&got["more"], &got["unread"]), (&json!(false), &json!(0)));
    assert_eq!(ok(ledger_search(&d.ledger, ME, "會後", LIMIT))["hits"][0]["mine"], true, "群組裡本人的成員代號前面多一個波浪號");
}

#[test]
fn 搜尋_切進歸檔的也找得到_每一則只出現一次() {
    let d = desk();
    let w = d.writer();
    let list = (1..=6).map(|s| said(s, "週會記錄", T0 - (40 - s) * DAY)).chain([said(7, "週會記錄", T0)]).collect();
    fill(&w, "r1", &[(ME, 0)], list);
    let days = ok(ledger_trim(&w, &room("r1"), T0))["files"].as_array().unwrap().len();
    assert_eq!(days, 6);
    assert_eq!(found(&d, "週會"), (1..=7).rev().map(|s| at("r1", s)).collect::<Vec<_>>());
}

#[test]
fn 搜尋_加入以前的不給_退出的整段不給_不是自己的也不給() {
    let d = desk();
    let w = d.writer();
    fill(&w, "late", &[(ME, 2)], vec![said(1, "密碼本放哪", T0), said(2, "密碼本放哪", T0), said(3, "密碼本在櫃子", T0)]);
    fill(&w, "left", &[(ME, 0)], vec![said(1, "密碼本換了", T0)]);
    ok(ledger_sync(&w, &room("left"), &members(&[]), T0));
    ok(ledger_sync(&w, &room("other"), &members(&[(A, 0)]), T0));
    ok(ledger_accept(&w, &room("other"), &batch(json!({A: [said(1, "密碼本是別人的", T0)]}), 0, 1)));
    assert_eq!(found(&d, "密碼本"), vec![at("late", 3)]);
    assert_eq!(ledger_search(&d.ledger, "u:2222", "密碼本", LIMIT), json!({"error": "not_member"}));
}

#[test]
fn 搜尋_加入以前的那幾則切進歸檔後也不給() {
    let d = desk();
    let w = d.writer();
    fill(&w, "r1", &[(ME, 2)], (1..=4).map(|s| said(s, "舊文件", T0 - 40 * DAY)).chain([said(5, "舊文件", T0)]).collect());
    ok(ledger_trim(&w, &room("r1"), T0));
    assert_eq!(found(&d, "舊文件"), vec![at("r1", 5), at("r1", 4), at("r1", 3)]);
}

#[test]
fn 搜尋_只讀_拿著寫者鎖也搜得到_一個檔都不動() {
    let d = desk();
    let w = d.writer();
    fill(&w, "r1", &[(ME, 0)], vec![said(1, "明天開會", T0 - 40 * DAY), said(2, "明天開會", T0)]);
    ok(ledger_trim(&w, &room("r1"), T0));
    let before = snapshot(&d);
    assert_eq!(found(&d, "開會").len(), 2);
    assert_eq!(snapshot(&d), before);
}

#[test]
fn 搜尋_壞行跳過_狀態檔壞掉的那段說讀不到() {
    let d = desk();
    let w = d.writer();
    fill(&w, "r1", &[(ME, 0)], vec![said(1, "明天開會", T0), said(2, "後天開會", T0 + 1)]);
    fill(&w, "r2", &[(ME, 0)], vec![said(1, "開會取消", T0)]);
    let hot = d.text("jsonl");
    std::fs::write(d.file("jsonl"), format!("{{壞掉\n{hot}")).unwrap();
    std::fs::write(d.ledger.file("r2", "state.json"), "{").unwrap();
    let got = ok(ledger_search(&d.ledger, ME, "開會", LIMIT));
    assert_eq!((found(&d, "開會"), &got["unread"]), (vec![at("r1", 2), at("r1", 1)], &json!(1)));
}

#[test]
fn 搜尋_系統說明不算訊息() {
    let d = desk();
    let w = d.writer();
    let mut joined = said(1, "佩佩加入群組", T0);
    joined["from_kind"] = json!("system");
    let mut topic = said(2, "佩佩改了名字", T0);
    topic["sys_topic"] = json!("sys:rename");
    fill(&w, "r1", &[(ME, 0)], vec![joined, topic, said(3, "佩佩你好", T0)]);
    assert_eq!(found(&d, "佩佩"), vec![at("r1", 3)]);
}

#[test]
fn 搜尋_空白的搜尋字回空清單_一段對話太多則就說還有() {
    let d = desk();
    let w = d.writer();
    fill(&w, "r1", &[(ME, 0)], (1..=25).map(|s| said(s, "報價", T0 + s)).collect());
    fill(&w, "r2", &[(ME, 0)], vec![said(1, "報價", T0 - 1)]);
    assert_eq!(ledger_search(&d.ledger, ME, " \u{3000}", LIMIT), json!({"ok": true, "hits": [], "more": false, "unread": 0}));
    let got = ok(ledger_search(&d.ledger, ME, "報價", LIMIT));
    assert_eq!((got["hits"].as_array().unwrap().len(), &got["more"]), (21, &json!(true)));
    assert_eq!((&got["hits"][0]["seq"], &got["hits"][20]["room"]), (&json!(25), &json!("r2")));
}
