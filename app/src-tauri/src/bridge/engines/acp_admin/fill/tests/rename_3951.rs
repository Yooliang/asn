use super::super::*;
use super::*;
use std::path::Path;

#[test]
fn _3951_改設定檔裡的名字_只換那一列的name_固定編號與其餘逐字不變() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let before = agents_text("\r\n");
    std::fs::write(&f, &before).unwrap();
    let key = WorkerKey::new("0123456789abcdef0123").unwrap();
    rename_config_worker(&f, &key, "新名字", &quiet()).unwrap();
    let after = std::fs::read_to_string(&f).unwrap();
    assert_eq!(after.replace("\"新名字\"", "\"有編號\""), before, "只有那一列的 name 值變了，BOM／縮排／換行／其他列逐字相同");
    assert_eq!(read_config_rows(&f).unwrap()[0], ("新名字".to_string(), "0123456789abcdef0123".to_string()), "重讀設定檔是新名、固定編號不變");
    assert_eq!(bak_files(d.path()).len(), 1, "改前備份留一份");
}

#[test]
fn _3951_改設定檔的名字寫壞或寫失敗_還原原檔() {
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
        let e = rename_with(&f, &key, "新名字", &quiet(), &*w, &backup_agents).unwrap_err();
        assert!(e.contains("已用改前內容還原"), "{what}：{e}");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), before, "{what}：原檔還原");
    }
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
    assert!(rename_config_worker(&f, &WorkerKey::new("k9").unwrap(), "丙", &quiet()).unwrap_err().contains("沒有這一筆"));
    assert!(rename_config_worker(&f, &WorkerKey::new("k1").unwrap(), "丙", &quiet()).unwrap_err().contains("兩筆同一個固定編號"));
    assert_eq!(std::fs::read_to_string(&f).unwrap(), before);
    assert!(bak_files(d.path()).is_empty(), "沒改就不留備份");
    assert_eq!(read_config_rows(&d.path().join("不存在.json")).unwrap(), Vec::<(String, String)>::new(), "沒有設定檔＝空清單");
    std::fs::write(&f, "{壞").unwrap();
    assert!(read_config_rows(&f).is_err(), "讀不懂不當空的");
}
