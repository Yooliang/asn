use super::super::*;
use super::*;
use std::path::Path;
use std::sync::Mutex;

#[test]
fn _3951_改設定檔裡的名字_沒寫cwd就釘住原名資料夾_其餘逐字不變() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let before = agents_text("\r\n");
    std::fs::write(&f, &before).unwrap();
    let key = WorkerKey::new("0123456789abcdef0123").unwrap();
    rename_config_worker(&f, &key, "新名字", &quiet()).unwrap();
    let after = std::fs::read_to_string(&f).unwrap();
    assert_eq!(after.replace("\"新名字\"", "\"有編號\"").replace("\r\n      \"cwd\": \"workers/有編號\",", ""), before, "只有那一列的 name 值變了並多釘 cwd，BOM／縮排／換行／其他列逐字相同");
    assert_eq!(read_config_rows(&f).unwrap()[0], ("新名字".to_string(), "0123456789abcdef0123".to_string()), "重讀設定檔是新名、固定編號不變");
    let parsed: Value = serde_json::from_str(after.trim_start_matches('\u{feff}')).unwrap();
    let (cfg, _) = super::super::super::super::acp_config::normalize_worker(&parsed["workers"][0], d.path(), 0).unwrap();
    assert_eq!(cfg.cwd, d.path().join("workers").join("有編號"), "重啟後工作資料夾仍是改名前那一個，不跟著新名換");
    assert_eq!(bak_files(d.path()).len(), 1, "改前備份留一份");
}

#[test]
fn _3951_改設定檔裡的名字_cwd空的也釘住_已寫的cwd不動() {
    for (cwd, want) in [(serde_json::json!(""), "workers/甲"), (serde_json::json!("  "), "workers/甲"), (serde_json::Value::Null, "workers/甲"), (serde_json::json!("自訂/資料夾"), "自訂/資料夾")] {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        let before = serde_json::json!({ "workers": [{ "name": "甲", "engine": "acp", "command": "x", "worker_id": "k1", "cwd": cwd }] }).to_string();
        std::fs::write(&f, &before).unwrap();
        rename_config_worker(&f, &WorkerKey::new("k1").unwrap(), "乙", &quiet()).unwrap();
        let parsed: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(parsed["workers"][0]["cwd"], want, "cwd={cwd}");
        let (cfg, _) = super::super::super::super::acp_config::normalize_worker(&parsed["workers"][0], d.path(), 0).unwrap();
        assert_eq!(cfg.cwd, d.path().join(want), "cwd={cwd}");
    }
}

#[test]
fn _3951_改設定檔的名字寫壞或寫失敗_還原原檔_畫面說已恢復_細節進記錄() {
    for (what, w) in [
        ("寫出壞 JSON", Box::new(|p: &Path, _: &[u8]| std::fs::write(p, "{壞")) as Box<dyn Fn(&Path, &[u8]) -> std::io::Result<()>>),
        ("寫出合法但內容不對", Box::new(|p: &Path, _: &[u8]| std::fs::write(p, r#"{"workers":[]}"#))),
        ("寫入失敗且原檔被動過", Box::new(|p: &Path, _: &[u8]| {
            std::fs::write(p, "動過了").unwrap();
            Err(std::io::Error::other("磁碟滿了"))
        })),
    ] {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        let before = agents_text("\n");
        std::fs::write(&f, &before).unwrap();
        let key = WorkerKey::new("0123456789abcdef0123").unwrap();
        let logs = Mutex::new(Vec::<String>::new());
        let e = rename_with(&f, &key, "新名字", &|m| logs.lock().unwrap().push(m), &*w, &backup_agents).unwrap_err();
        assert_eq!(e, RENAME_CONFIG_FAILED, "{what}");
        assert!(logs.lock().unwrap().iter().any(|l| l.contains("已用改前內容還原")), "{what}：{:?}", logs.lock().unwrap());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), before, "{what}：原檔還原");
    }
}

#[test]
fn _3951_改設定檔寫壞還原也失敗_畫面說有檔案沒改回_不說已恢復() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, agents_text("\n")).unwrap();
    let key = WorkerKey::new("0123456789abcdef0123").unwrap();
    let logs = Mutex::new(Vec::<String>::new());
    let w = |p: &Path, _: &[u8]| {
        std::fs::remove_file(p).unwrap();
        std::fs::create_dir(p).unwrap();
        Err(std::io::Error::other("磁碟滿了"))
    };
    let e = rename_with(&f, &key, "新名字", &|m| logs.lock().unwrap().push(m), &w, &backup_agents).unwrap_err();
    assert_eq!(e, RENAME_CONFIG_HALF);
    assert!(logs.lock().unwrap().iter().any(|l| l.contains("還原也失敗")), "{:?}", logs.lock().unwrap());
}

#[test]
fn _3951_改設定檔備份後被別人改過_不寫入_畫面請再按一次() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, agents_text("\n")).unwrap();
    let key = WorkerKey::new("0123456789abcdef0123").unwrap();
    let backup = |p: &Path, text: &str| {
        let bak = backup_agents(p, text)?;
        std::fs::write(p, r#"{"workers":[]}"#).unwrap();
        Ok(bak)
    };
    let e = rename_with(&f, &key, "新名字", &quiet(), &real_write, &backup).unwrap_err();
    assert_eq!(e, RENAME_CONFIG_CHANGED);
    assert!(e.chars().count() <= 20, "{e}");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), r#"{"workers":[]}"#, "別人的改動不被蓋掉");
}

#[test]
fn _3951_設定檔裡沒有這一筆或同一把鍵兩筆_不改檔不留備份() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let before = serde_json::json!({ "workers": [
        { "name": "甲", "engine": "acp", "command": "x", "worker_id": "k1" },
        { "name": "乙", "engine": "acp", "command": "x", "worker_id": "k1" },
    ] }).to_string();
    std::fs::write(&f, &before).unwrap();
    let logs = Mutex::new(Vec::<String>::new());
    let log = |m: String| logs.lock().unwrap().push(m);
    assert_eq!(rename_config_worker(&f, &WorkerKey::new("k9").unwrap(), "丙", &log).unwrap_err(), RENAME_CONFIG_FAILED);
    assert_eq!(rename_config_worker(&f, &WorkerKey::new("k1").unwrap(), "丙", &log).unwrap_err(), RENAME_CONFIG_FAILED);
    assert!(logs.lock().unwrap().iter().any(|l| l.contains("沒有這一筆")), "{:?}", logs.lock().unwrap());
    assert!(logs.lock().unwrap().iter().any(|l| l.contains("兩筆同一個固定編號")), "{:?}", logs.lock().unwrap());
    assert_eq!(std::fs::read_to_string(&f).unwrap(), before);
    assert!(bak_files(d.path()).is_empty(), "沒改就不留備份");
    assert_eq!(read_config_rows(&d.path().join("不存在.json")).unwrap(), Vec::<(String, String)>::new(), "沒有設定檔＝空清單");
    std::fs::write(&f, "{壞").unwrap();
    assert!(read_config_rows(&f).is_err(), "讀不懂不當空的");
}
