use super::*;
use crate::bridge::engines::acp_admin::keyless_list;
use std::sync::Mutex;

/// 假設定檔：BOM、兩格縮排、單行陣列、一筆有編號、一筆沒寫、一筆空字串、一筆關著沒編號、一筆單行物件沒編號；`nl` 是換行
fn agents_text(nl: &str) -> String {
    let rows = [
        r#"    {
      "name": "有編號",
      "args": ["--a", "--b"],
      "worker_id": "0123456789abcdef0123"
    }"#,
        r#"    {
      "name": "沒寫",
      "args": ["--x"]
    }"#,
        r#"    {
      "name": "空的",
      "worker_id": "",
      "label": "中文 \"引號\""
    }"#,
        r#"    { "name": "關著", "enabled": false }"#,
        r#"    {"name":"單行"}"#,
    ];
    format!("\u{feff}{{{nl}  \"workers\": [{nl}{}{nl}  ],{nl}  \"note\": 1.50{nl}}}{nl}", rows.map(|r| r.replace("\r\n", "\n").replace('\n', nl)).join(&format!(",{nl}")))
}

fn quiet() -> impl Fn(String) {
    |_| {}
}

fn bak_files(d: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(d).unwrap().flatten().map(|e| e.path()).filter(|p| p.file_name().unwrap().to_string_lossy().starts_with(FILL_BACKUP_PREFIX)).collect()
}

// 還原驗證：把 needs_worker_id 的「已有編號就不補」拿掉，有編號那筆的編號會被換掉而紅；把補的位置改成重寫整份 JSON，逐字比對會紅
#[test]
fn _2702_只補缺的_補前補後只多編號這個鍵_其餘逐字相同() {
    for nl in ["\n", "\r\n"] {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        let before = agents_text(nl);
        std::fs::write(&f, &before).unwrap();
        let names = fill_keyless_config(&f, &quiet()).unwrap();
        assert_eq!(names, vec!["沒寫".to_string(), "空的".to_string(), "單行".to_string()], "關著的與已有編號的不補");
        let after = std::fs::read_to_string(&f).unwrap();
        let v: Value = serde_json::from_str(after.trim_start_matches('\u{feff}')).unwrap();
        let w = v["workers"].as_array().unwrap();
        assert_eq!(w[0]["worker_id"], "0123456789abcdef0123", "有編號的不動");
        assert!(w[3].get("worker_id").is_none(), "關著的不動");
        let ids: Vec<String> = [1, 2, 4].iter().map(|i| w[*i]["worker_id"].as_str().unwrap().to_string()).collect();
        assert!(ids.iter().all(|i| i.len() == 20 && i.chars().all(|c| c.is_ascii_hexdigit())), "{ids:?}");
        assert!(ids[0] != ids[1] && ids[1] != ids[2], "各筆編號不同");
        // 把新加的那幾處倒回去，必須和補前逐字相同（BOM、縮排、換行、單行陣列、數字寫法都在）
        let back = after.replace(&format!("{nl}      \"worker_id\": \"{}\",", ids[0]), "").replace(&format!("\"worker_id\": \"{}\"", ids[1]), "\"worker_id\": \"\"").replace(&format!("\"worker_id\": \"{}\",", ids[2]), "");
        assert_eq!(back, before, "倒回新加的片段後逐字相同（{nl:?}）");
        assert_ne!(after, before);
        assert!(after.starts_with('\u{feff}') && after.contains("\"note\": 1.50"));
    }
}

// 還原驗證：沒有缺的時照樣備份，這支會紅
#[test]
fn _2702_備份是改前的內容_沒有缺的不建備份_重複按不再改檔() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let full = r#"{"workers":[{"name":"甲","worker_id":"k1"}]}"#;
    std::fs::write(&f, full).unwrap();
    assert!(fill_keyless_config(&f, &quiet()).unwrap().is_empty());
    assert!(bak_files(d.path()).is_empty(), "沒有缺的不建備份");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), full);
    let before = agents_text("\n");
    std::fs::write(&f, &before).unwrap();
    assert_eq!(fill_keyless_config(&f, &quiet()).unwrap().len(), 3);
    let baks = bak_files(d.path());
    assert_eq!(baks.len(), 1);
    assert_eq!(std::fs::read_to_string(&baks[0]).unwrap(), before, "備份是改前的原文");
    let after = std::fs::read_to_string(&f).unwrap();
    assert!(fill_keyless_config(&f, &quiet()).unwrap().is_empty(), "第二次 0 筆");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), after, "檔案不再變");
    assert_eq!(bak_files(d.path()).len(), 1, "第二次不再備份");
    let none = d.path().join("acp-partners.json");
    assert!(keyless_list(&f, &none, &none).config.is_empty(), "補完後設定檔舊筆清單變空");
}

// 還原驗證：把失敗時的 restore 拿掉，檔案會留著壞內容而紅
#[test]
fn _2702_寫壞或寫失敗時還原_檔案與補前逐字相同_白話原因_log有原文() {
    let before = agents_text("\n");
    type W = Box<dyn Fn(&Path, &[u8]) -> std::io::Result<()>>;
    let bad: [(&str, W, &str); 3] = [
        ("寫出壞 JSON", Box::new(|p, _| std::fs::write(p, "{壞")), FILL_RESTORED),
        ("寫出合法但內容不對", Box::new(|p, _| std::fs::write(p, r#"{"workers":[]}"#)), FILL_RESTORED),
        ("寫到一半失敗", Box::new(|p, b| {
            std::fs::write(p, &b[..b.len() / 2])?;
            Err(std::io::Error::other("磁碟滿了"))
        }), FILL_RESTORED),
    ];
    for (label, w, screen) in bad {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        std::fs::write(&f, &before).unwrap();
        let logs = Mutex::new(vec![]);
        let e = fill_with(&f, &|m| logs.lock().unwrap().push(m), &*w).unwrap_err();
        assert_eq!(e, screen, "{label}");
        assert!(!e.contains("agents") && !e.contains(".json") && !e.contains(d.path().to_str().unwrap()), "畫面字串不含檔名：{e}");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), before, "{label}：還原後與補前逐字相同");
        let logs = logs.lock().unwrap();
        assert!(logs.len() == 1 && logs[0].contains("agents.json") && logs[0].contains("已用改前內容還原"), "{label}：{logs:?}");
        assert_eq!(bak_files(d.path()).len(), 1, "備份留著");
    }
    // 檔案本身壞掉：不動、白話、log 有原文
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, "{壞").unwrap();
    let logs = Mutex::new(vec![]);
    assert_eq!(fill_keyless_config(&f, &|m| logs.lock().unwrap().push(m)).unwrap_err(), FILL_FAILED);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "{壞");
    assert!(logs.lock().unwrap()[0].contains("不是合法的 JSON"));
    assert!(bak_files(d.path()).is_empty());
}

#[test]
fn _2702_備份只留最近幾份() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    for _ in 0..6 {
        std::fs::write(&f, r#"{"workers":[{"name":"甲"}]}"#).unwrap();
        fill_keyless_config(&f, &quiet()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
    }
    assert_eq!(bak_files(d.path()).len(), FILL_BACKUPS_KEEP);
}
