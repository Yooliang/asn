use super::read::read;
use super::*;
use crate::bridge::roster::{cleanup_mod_status, MOD_STATUS_MAX_AGE_MS, MOD_STATUS_MAX_BYTES};
use serde_json::{json, Value};
use std::path::Path;

const SID: &str = "71450000-0000-4000-8000-000000000001";

fn doc(sid: &str) -> Value {
    json!({
        "v": 1, "sessionId": sid, "at": 1_766_480_000_000u64, "plugin": "asn@0.5.0", "hash": "9b1c2d3e4f5a6b7c",
        "commands": [{ "name": "compact", "description": "壓縮目前的對話", "source": "builtin" }, { "name": "team:release", "description": "", "source": "user" }],
        "models": ["default", "sonnet[1m]"], "dropped": 3
    })
}

fn put(dir: &Path, sid: &str, text: &str) {
    std::fs::write(dir.join(format!("{sid}.json")), text).unwrap();
}

fn with(edit: impl FnOnce(&mut Value)) -> String {
    let mut v = doc(SID);
    edit(&mut v);
    v.to_string()
}

#[test]
fn _7145_好的快照_照順序交出來_多的欄位略過() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(DIR);
    std::fs::create_dir_all(&dir).unwrap();
    put(&dir, SID, &with(|v| v["efforts"] = json!(["high"])));
    let got = read_for(&home.path().join("status"), SID).unwrap();
    assert_eq!(got.hash, "9b1c2d3e4f5a6b7c");
    assert_eq!(serde_json::to_value(&got).unwrap()["commands"], doc(SID)["commands"]);
    assert_eq!(got.models, ["default", "sonnet[1m]"]);
}

#[test]
fn _7145_每一種壞檔都當作沒有清單() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read(d.path(), SID), None, "檔不在");
    let row = |word: &str, desc: &str| json!([{ "name": word, "description": desc, "source": "builtin" }]);
    let cases: Vec<(&str, String)> = vec![
        ("寫到一半", doc(SID).to_string()[..80].to_string()),
        ("編號不符", with(|v| v["sessionId"] = json!("71450000-0000-4000-8000-000000000002"))),
        ("版本 0", with(|v| v["v"] = json!(0))),
        ("版本 2", with(|v| v["v"] = json!(2))),
        ("沒有版本", with(|v| v["v"] = Value::Null)),
        ("雜湊大寫", with(|v| v["hash"] = json!("9B1C2D3E4F5A6B7C"))),
        ("雜湊太短", with(|v| v["hash"] = json!("9b1c"))),
        ("沒有指令", with(|v| v["commands"] = json!([]))),
        ("指令太多", with(|v| v["commands"] = Value::Array((0..501).map(|i| json!({ "name": format!("c{i}"), "description": "", "source": "mcp" })).collect()))),
        ("指令名有空白", with(|v| v["commands"] = row("a b", ""))),
        ("指令名是空的", with(|v| v["commands"] = row("", ""))),
        ("指令名尾巴有空白", with(|v| v["commands"] = row("a ", ""))),
        ("指令名太長", with(|v| v["commands"] = row(&"a".repeat(65), ""))),
        ("說明太長", with(|v| v["commands"] = row("a", &"說".repeat(82)))),
        ("說明有換行", with(|v| v["commands"] = row("a", "一\n二"))),
        ("來源不認得", with(|v| v["commands"][0]["source"] = json!("skill"))),
        ("模型不合格式", with(|v| v["models"] = json!(["../x"]))),
        ("模型太多", with(|v| v["models"] = json!(vec!["opus"; 51]))),
        ("時間不是數字", with(|v| v["at"] = json!("x"))),
    ];
    for (why, text) in cases {
        put(d.path(), SID, &text);
        assert_eq!(read(d.path(), SID), None, "{why}");
    }
    put(d.path(), SID, &with(|v| v["commands"] = row("a", &format!("{}…", "說".repeat(80)))));
    assert!(read(d.path(), SID).is_some(), "80 字加刪節號是合格的");
    let inner = d.path().join("inner");
    std::fs::create_dir(&inner).unwrap();
    put(d.path(), "out", &doc("../out").to_string());
    assert_eq!(read(&inner, "../out"), None, "編號不能帶路徑");
}

#[test]
fn _7145_太大或格式太新_只記一次紀錄() {
    let d = tempfile::tempdir().unwrap();
    let (big, new) = ("71450000-0000-4000-8000-0000000000b1", "71450000-0000-4000-8000-0000000000b2");
    let mut v = doc(big);
    v["pad"] = json!("x".repeat(65_536));
    put(d.path(), big, &v.to_string());
    let mut v = doc(new);
    v["v"] = json!(2);
    put(d.path(), new, &v.to_string());
    let (_, logs) = crate::elog::capture(|| {
        for _ in 0..3 {
            assert_eq!((read(d.path(), big), read(d.path(), new)), (None, None));
        }
    });
    assert_eq!(logs.iter().filter(|l| l.contains("snapshot too large")).count(), 1, "{logs:?}");
    assert_eq!(logs.iter().filter(|l| l.contains("newer than this ASN")).count(), 1, "{logs:?}");
}

#[test]
fn _7145_剛好在大小上限內的收得下() {
    let d = tempfile::tempdir().unwrap();
    let base = with(|v| v["pad"] = json!(""));
    put(d.path(), SID, &with(|v| v["pad"] = json!("x".repeat(65_536 - base.len()))));
    assert_eq!(std::fs::metadata(d.path().join(format!("{SID}.json"))).unwrap().len(), MAX_BYTES);
    assert!(read(d.path(), SID).is_some());
}

#[test]
fn _7145_指令快照照自己的大小上限清_還在名單上的不刪() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    const NOW: u64 = 1_766_480_000_000;
    let old = NOW - MOD_STATUS_MAX_AGE_MS - 1;
    for (sid, at) in [("gone-old", old), ("live-old", old), ("gone-new", NOW - 1000)] {
        put(p, sid, &json!({ "sessionId": sid, "at": at, "pad": "x".repeat(20_000) }).to_string());
    }
    assert_eq!(cleanup_mod_status(p, &["live-old".to_string()], &[], NOW, MOD_STATUS_MAX_BYTES), 0, "狀態檔的上限照舊 16 KB");
    assert_eq!(cleanup_mod_status(p, &["live-old".to_string()], &[], NOW, MAX_BYTES), 1);
    assert!(!p.join("gone-old.json").exists() && p.join("live-old.json").exists() && p.join("gone-new.json").exists());
}
