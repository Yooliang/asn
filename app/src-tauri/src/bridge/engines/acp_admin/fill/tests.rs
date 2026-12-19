use super::*;
use crate::bridge::engines::acp_admin::keyless_list;
use std::sync::Mutex;

/// 假設定檔（載入器接受的真實形狀）：BOM、兩格縮排、單行陣列、一筆有編號、一筆沒寫、一筆空字串、一筆關著沒編號、一筆單行物件沒編號；`nl` 是換行
fn agents_text(nl: &str) -> String {
    let rows = [
        r#"    {
      "name": "有編號",
      "engine": "acp",
      "command": "x",
      "args": ["--a", "--b"],
      "worker_id": "0123456789abcdef0123"
    }"#,
        r#"    {
      "name": "沒寫",
      "engine": "acp",
      "command": "x",
      "args": ["--x"]
    }"#,
        r#"    {
      "name": "空的",
      "engine": "acp",
      "command": "x",
      "worker_id": "",
      "label": "中文 \"引號\""
    }"#,
        r#"    { "name": "關著", "enabled": false }"#,
        r#"    {"name":"單行","engine":"acp","command":"x"}"#,
    ];
    format!("\u{feff}{{{nl}  \"workers\": [{nl}{}{nl}  ],{nl}  \"note\": 1.50{nl}}}{nl}", rows.map(|r| r.replace("\r\n", "\n").replace('\n', nl)).join(&format!(",{nl}")))
}

fn quiet() -> impl Fn(String) {
    |_| {}
}

fn none_taken(_: &str) -> bool {
    false
}

fn bak_files(d: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(d).unwrap().flatten().map(|e| e.path()).filter(|p| p.file_name().unwrap().to_string_lossy().starts_with(FILL_BACKUP_PREFIX)).collect()
}

fn real_write(p: &Path, b: &[u8]) -> std::io::Result<()> {
    crate::settings::atomic::write(p, b, crate::settings::atomic::SETTINGS)
}

// 還原驗證：把 plan_fills 的「已有編號就不補」拿掉，有編號那筆的編號會被換掉而紅；把補的位置改成重寫整份 JSON，逐字比對會紅
#[test]
fn _2702_只補缺的_補前補後只多編號這個鍵_其餘逐字相同() {
    for nl in ["\n", "\r\n"] {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        let before = agents_text(nl);
        std::fs::write(&f, &before).unwrap();
        let filled = fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap();
        assert_eq!(filled.iter().map(|n| n.0.clone()).collect::<Vec<_>>(), vec!["沒寫".to_string(), "空的".to_string(), "單行".to_string()], "關著的與已有編號的不補");
        let after = std::fs::read_to_string(&f).unwrap();
        let v: Value = serde_json::from_str(after.trim_start_matches('\u{feff}')).unwrap();
        let w = v["workers"].as_array().unwrap();
        assert_eq!(w[0]["worker_id"], "0123456789abcdef0123", "有編號的不動");
        assert!(w[3].get("worker_id").is_none(), "關著的不動");
        let ids: Vec<String> = [1, 2, 4].iter().map(|i| w[*i]["worker_id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, filled.iter().map(|n| n.1.clone()).collect::<Vec<_>>(), "回傳的編號就是寫進去的編號");
        assert!(ids.iter().all(|i| i.len() == 20 && i.chars().all(|c| c.is_ascii_hexdigit())), "{ids:?}");
        assert!(ids[0] != ids[1] && ids[1] != ids[2], "各筆編號不同");
        // 把新加的那幾處倒回去，必須和補前逐字相同（BOM、縮排、換行、單行陣列、數字寫法都在）
        let back = after.replace(&format!("{nl}      \"worker_id\": \"{}\",", ids[0]), "").replace(&format!("\"worker_id\": \"{}\"", ids[1]), "\"worker_id\": \"\"").replace(&format!("\"worker_id\": \"{}\",", ids[2]), "");
        assert_eq!(back, before, "倒回新加的片段後逐字相同（{nl:?}）");
        assert_ne!(after, before);
        assert!(after.starts_with('\u{feff}') && after.contains("\"note\": 1.50"));
    }
}

// 還原驗證：把 plan_fills 的 normalize_worker 判斷拿掉（回到只看有沒有編號），缺 command／engine 不對／名字不合規／同名重複的也會被補與計數而紅
#[test]
fn _2702_載入器不接受的條目不補_也不計數() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let text = r#"{"workers":[
  {"name":"缺指令","engine":"acp"},
  {"name":"引擎不對","engine":"codex","command":"x"},
  {"name":"-壞名","engine":"acp","command":"x"},
  {"name":"甲","engine":"acp","command":"x"},
  {"name":"甲","engine":"acp","command":"y"},
  {"name":"乙","engine":"acp","command":"x"},
  {"name":"丙","engine":"acp","command":"x","worker_id":"has-key"},
  {"name":"丙","engine":"acp","command":"y"}
]}"#;
    std::fs::write(&f, text).unwrap();
    let before: Value = serde_json::from_str(text).unwrap();
    let filled = fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap();
    assert_eq!(filled.iter().map(|n| n.0.as_str()).collect::<Vec<_>>(), vec!["甲", "乙"], "只補載入器會接受的、缺編號的；回傳數字就是 2");
    let after: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    for i in [0, 1, 2, 4, 6, 7] {
        assert_eq!(after["workers"][i], before["workers"][i], "workers[{i}] 一個字都不動");
    }
    assert_eq!(after["workers"][3]["worker_id"], filled[0].1.as_str());
    assert_eq!(after["workers"][5]["worker_id"], filled[1].1.as_str());
}

// 還原驗證：把掃描器的字串略過（json_skip_str）或巢狀深度計算改壞、或 members 取第一個而不是最後一個 worker_id，這支會紅（讀回與預期不一致、或補到錯的位置）
#[test]
fn _2702_掃描器_字串含括號_巢狀值_非物件項_重複鍵_轉義鍵名() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let text = r#"{"note":{"workers":[{"name":"假的"}]},
 "workers":[
  1, "字串", null, [ {"name":"陣列裡"} ],
  {"name":"括號","engine":"acp","command":"x","label":"}{ ]\" [ {","permissions":{"write":{"deep":[1,{"a":"}"}]}}},
  {"name":"重鍵","engine":"acp","command":"x","worker_id":"","worker_id":""},
  {"name":"轉義","engine":"acp","command":"x","worker@KEY@id":""},
  {"name":"非字串","engine":"acp","command":"x","worker_id":5},
  {"name":"空物件的前一筆","engine":"acp","command":"x"},
  {}
 ]}"#
        .replace("@KEY@", "\\u005f"); // 轉義的鍵名：JSON 的 _ 就是底線，解出來是 worker_id（原文不能直接寫底線）
    let text = text.as_str();
    std::fs::write(&f, text).unwrap();
    let before: Value = serde_json::from_str(text).unwrap();
    let filled = fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap();
    assert_eq!(filled.iter().map(|n| n.0.as_str()).collect::<Vec<_>>(), vec!["括號", "重鍵", "轉義", "非字串", "空物件的前一筆"]);
    // 預期由補前解析的結果獨立算出：只有這五筆多了（或換了）worker_id，其餘（含第一個假的 workers、非物件項、空物件）逐筆相同
    let mut want = before.clone();
    for (i, (_, id)) in [4usize, 5, 6, 7, 8].into_iter().zip(&filled) {
        want["workers"][i]["worker_id"] = Value::String(id.clone());
    }
    let after: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert_eq!(after, want);
    // 改動只出現在那五筆裡：假的 workers 與開頭的非物件項原文逐字不動
    let now = std::fs::read_to_string(&f).unwrap();
    assert!(now.starts_with("{\"note\":{\"workers\":[{\"name\":\"假的\"}]},\n \"workers\":[\n  1, \"字串\", null, [ {\"name\":\"陣列裡\"} ],"), "{now}");
    assert!(now.ends_with("  {}\n ]}"), "{now}");
}

// 還原驗證：沒有缺的時照樣備份，這支會紅
#[test]
fn _2702_備份是改前的內容_沒有缺的不建備份_重複按不再改檔() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let full = r#"{"workers":[{"name":"甲","engine":"acp","command":"x","worker_id":"k1"}]}"#;
    std::fs::write(&f, full).unwrap();
    assert!(fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap().is_empty());
    assert!(bak_files(d.path()).is_empty(), "沒有缺的不建備份");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), full);
    let before = agents_text("\n");
    std::fs::write(&f, &before).unwrap();
    assert_eq!(fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap().len(), 3);
    let baks = bak_files(d.path());
    assert_eq!(baks.len(), 1);
    assert_eq!(std::fs::read_to_string(&baks[0]).unwrap(), before, "備份是改前的原文");
    let after = std::fs::read_to_string(&f).unwrap();
    assert!(fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap().is_empty(), "第二次 0 筆");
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
    let bad: [(&str, W, &str); 4] = [
        ("寫出壞 JSON", Box::new(|p, _| std::fs::write(p, "{壞")), FILL_RESTORED),
        ("寫出合法但內容不對", Box::new(|p, _| std::fs::write(p, r#"{"workers":[]}"#)), FILL_RESTORED),
        ("編號插錯位置但仍是合法 JSON", Box::new(|p, b| {
            // 把補上的編號在兩筆之間對調：JSON 合法、筆數一樣，只有「誰拿到哪個編號」不對
            let mut v: Value = serde_json::from_str(String::from_utf8_lossy(b).trim_start_matches('\u{feff}')).unwrap();
            let (a, c) = (v["workers"][1]["worker_id"].clone(), v["workers"][2]["worker_id"].clone());
            v["workers"][1]["worker_id"] = c;
            v["workers"][2]["worker_id"] = a;
            std::fs::write(p, v.to_string())
        }), FILL_RESTORED),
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
        let e = fill_with(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m), &*w, &backup_agents).unwrap_err();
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
    assert_eq!(fill_keyless_config(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m)).unwrap_err(), FILL_BAD_FORMAT);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "{壞");
    assert!(logs.lock().unwrap()[0].contains("不是合法的 JSON"));
    assert!(bak_files(d.path()).is_empty());
}

// 還原驗證：把寫入失敗分支的「原檔沒動就直接回 FILL_FAILED」拿掉（一律走還原），這支會紅：原檔沒動卻被當成「已還原」、log 也多一行還原
#[test]
fn _2702_寫入失敗但原檔沒動_回補失敗不還原() {
    let before = agents_text("\n");
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, &before).unwrap();
    let logs = Mutex::new(vec![]);
    let e = fill_with(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m), &|_, _| Err(std::io::Error::other("檔案被占用")), &backup_agents).unwrap_err();
    assert_eq!(e, FILL_FAILED);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), before);
    let logs = logs.lock().unwrap();
    assert!(logs.len() == 1 && logs[0].contains("檔案被占用") && !logs[0].contains("已用改前內容還原"), "{logs:?}");
}

// 還原驗證：把 fill_with 裡備份失敗就停的 `Err(e) => return fail(...)` 改成忽略錯誤，會寫檔而紅
#[test]
fn _2702_備份失敗就不改檔() {
    let before = agents_text("\n");
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, &before).unwrap();
    let wrote = Mutex::new(false);
    let logs = Mutex::new(vec![]);
    let w = |p: &Path, b: &[u8]| {
        *wrote.lock().unwrap() = true;
        real_write(p, b)
    };
    let e = fill_with(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m), &w, &|_, _| Err("備份寫不出來（測試）".to_string())).unwrap_err();
    assert_eq!(e, FILL_FAILED);
    assert!(!*wrote.lock().unwrap(), "備份失敗不准寫檔");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), before);
    assert!(logs.lock().unwrap()[0].contains("備份寫不出來"));
}

#[test]
fn _2702_備份只留最近幾份() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    for _ in 0..6 {
        std::fs::write(&f, r#"{"workers":[{"name":"甲","engine":"acp","command":"x"}]}"#).unwrap();
        fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
    }
    assert_eq!(bak_files(d.path()).len(), FILL_BACKUPS_KEEP);
}

// 還原驗證：把 prune_old_backups 的篩選改回只認前綴（拿掉 is_own_backup_name 的位數與數字檢查），使用者自取名的備份會被算進份數而紅
#[test]
fn _2702_清舊備份只認時間戳格式_使用者自取名的不碰() {
    let d = tempfile::tempdir().unwrap();
    let mine = d.path().join(format!("{FILL_BACKUP_PREFIX}我的備份"));
    let short = d.path().join(format!("{FILL_BACKUP_PREFIX}123"));
    std::fs::write(&mine, "我的").unwrap();
    std::fs::write(&short, "短").unwrap();
    for i in 1..=4u32 {
        std::fs::write(d.path().join(format!("{FILL_BACKUP_PREFIX}{i:016}")), "舊").unwrap();
    }
    prune_old_backups(d.path(), &quiet());
    assert!(mine.exists() && short.exists(), "不合規的名字一律不碰");
    let mut left: Vec<String> = bak_files(d.path()).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).filter(|n| is_own_backup_name(n)).collect();
    left.sort();
    assert_eq!(left, (2..=4u32).map(|i| format!("{FILL_BACKUP_PREFIX}{i:016}")).collect::<Vec<_>>(), "合規的只剩最近 3 份");
}

// 還原驗證：把清舊備份裡的 log 拿掉（回到 let _ = / 吞錯），這支會紅
#[test]
fn _2702_清舊備份失敗與讀不了資料夾都寫進log() {
    let d = tempfile::tempdir().unwrap();
    // 名字合規但其實是資料夾：remove_file 一定失敗
    for i in 1..=4u32 {
        std::fs::create_dir(d.path().join(format!("{FILL_BACKUP_PREFIX}{i:016}"))).unwrap();
    }
    let logs = Mutex::new(vec![]);
    prune_old_backups(d.path(), &|m| logs.lock().unwrap().push(m));
    assert!(logs.lock().unwrap().iter().any(|m| m.contains("清舊備份失敗")), "{:?}", logs.lock().unwrap());
    let logs = Mutex::new(vec![]);
    prune_old_backups(&d.path().join("不存在"), &|m| logs.lock().unwrap().push(m));
    assert!(logs.lock().unwrap().iter().any(|m| m.contains("讀不了資料夾")));
}

// 還原驗證：把寫入前的「再讀一次比對」拿掉，備份之後被改的檔會被蓋掉而紅
#[test]
fn _2702_備份後寫入前原檔被改過_放棄不蓋掉() {
    let before = agents_text("\n");
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, &before).unwrap();
    let theirs = r#"{"workers":[{"name":"別人剛改的","engine":"acp","command":"x"}]}"#;
    let wrote = Mutex::new(false);
    let logs = Mutex::new(vec![]);
    let w = |p: &Path, b: &[u8]| {
        *wrote.lock().unwrap() = true;
        real_write(p, b)
    };
    // 備份做完的瞬間（讀檔之後、寫入之前）原檔被別人改掉
    let bk = |p: &Path, t: &str| {
        let r = backup_agents(p, t);
        std::fs::write(p, theirs).unwrap();
        r
    };
    let e = fill_with(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m), &w, &bk).unwrap_err();
    assert_eq!(e, FILL_CHANGED);
    assert!(!e.contains("agents") && !e.contains(".json"), "不出現檔名：{e}");
    assert!(!*wrote.lock().unwrap(), "不准寫檔");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), theirs, "對方的修改還在");
    assert!(bak_files(d.path()).is_empty(), "放棄後不留沒用的備份");
    assert!(logs.lock().unwrap()[0].contains("被改過"));
}

// 還原驗證：把壞檔的畫面字串改回 FILL_FAILED（「請稍後再試」），這支會紅
#[test]
fn _2702_設定檔格式壞了_回能做的事_不叫人稍後再試() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    for (label, content) in [("非 JSON", b"{\xe5\xa3\x9e".to_vec()), ("非 UTF-8", vec![0xff, 0xfe, 0x00]), ("含註解", b"{\"workers\":[] // x\n}".to_vec()), ("尾逗號", b"{\"workers\":[],}".to_vec()), ("缺 workers 陣列", b"{\"note\":1}".to_vec())] {
        std::fs::write(&f, &content).unwrap();
        let e = fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap_err();
        assert_eq!(e, FILL_BAD_FORMAT, "{label}");
        assert!(!e.contains("稍後") && !e.contains("agents") && !e.contains(".json"), "{label}：{e}");
        assert_eq!(std::fs::read(&f).unwrap(), content, "{label}：不動原檔");
    }
}

// 還原驗證：在任一句裡加回「設定檔」，這支會紅（三句口徑一致）
#[test]
fn _2702_三句畫面句不出現設定檔與檔名() {
    for s in [FILL_BAD_FORMAT, FILL_CHANGED, FILL_HALF, FILL_FAILED, FILL_RESTORED] {
        for bad in ["設定檔", "agents", ".json", "編號", "名冊"] {
            assert!(!s.contains(bad), "{bad}：{s}");
        }
    }
}

// 還原驗證：把「再讀比對」的 Err 分支併回「被改過」（回 FILL_CHANGED），這支會紅
#[test]
fn _2702_備份後寫入前讀不到原檔_不說被改動過() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, agents_text("\n")).unwrap();
    let logs = Mutex::new(vec![]);
    let bk = |p: &Path, t: &str| {
        let r = backup_agents(p, t);
        std::fs::remove_file(p).unwrap();
        r
    };
    let e = fill_with(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m), &real_write, &bk).unwrap_err();
    assert_eq!(e, FILL_FAILED);
    assert!(logs.lock().unwrap().iter().any(|m| m.contains("讀不到")), "{:?}", logs.lock().unwrap());
    assert!(!f.exists(), "前提：原檔真的不見了");
    // 原檔不見（NotFound）時，剛留的備份是唯一一份原文，不能刪；log 要有備份路徑（路徑只進 log）
    let baks = bak_files(d.path());
    assert_eq!(baks.len(), 1, "{baks:?}");
    assert!(logs.lock().unwrap().iter().any(|m| m.contains(&baks[0].display().to_string())), "log 要有備份路徑：{:?}", logs.lock().unwrap());
    assert_eq!(std::fs::read_to_string(&baks[0]).unwrap(), agents_text("\n"));
}

// 程式行為是「只有 NotFound（檔案真的不見）才留備份」；讀不到但檔案還在（這裡用「原檔位置變成資料夾」造出，
// 讀取失敗但 metadata 查得到）照原本流程：備份拿掉、畫面講沒補成功。
// 還原驗證：把留備份的條件改成「讀取失敗就留」，這支會紅（備份沒被拿掉）
#[test]
fn _2702_原檔讀不到但檔案還在_不留備份() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, agents_text("\n")).unwrap();
    let logs = Mutex::new(vec![]);
    let bk = |p: &Path, t: &str| {
        let r = backup_agents(p, t);
        std::fs::remove_file(p).unwrap();
        std::fs::create_dir(p).unwrap();
        r
    };
    let e = fill_with(&f, d.path(), &none_taken, &|m| logs.lock().unwrap().push(m), &real_write, &bk).unwrap_err();
    assert_eq!(e, FILL_FAILED);
    assert!(logs.lock().unwrap()[0].contains("讀不到"), "{:?}", logs.lock().unwrap());
    assert!(f.exists(), "前提：原位置還在（不是 NotFound）");
    assert!(bak_files(d.path()).is_empty(), "檔案還在：備份拿掉，不是留著");
}

// 還原驗證：把 is_own_backup_name 的「全數字」檢查拿掉，這個 16 字元的名字（15 個 0 加 `!`，ASCII 的 `!` 小於 `0`，排在所有數字備份之前）
// 會被算進份數、排最前而第一個被刪，odd.exists() 就紅
#[test]
fn _2702_十六個非數字字元的備份名不算份數也不刪() {
    let d = tempfile::tempdir().unwrap();
    let odd_name = format!("{FILL_BACKUP_PREFIX}!{}", "0".repeat(15));
    let odd = d.path().join(&odd_name);
    std::fs::write(&odd, "別人的").unwrap();
    for i in 1..=4u32 {
        std::fs::write(d.path().join(format!("{FILL_BACKUP_PREFIX}{i:016}")), "舊").unwrap();
    }
    assert!(!is_own_backup_name(&odd_name));
    prune_old_backups(d.path(), &quiet());
    assert!(odd.exists(), "不是全數字的不碰");
    // 注意：下面的 mine 用被測的 is_own_backup_name 計數，是循環的，只當輔助；真正有鑑別力的是上一行的 odd.exists()
    let mine = bak_files(d.path()).iter().filter(|p| is_own_backup_name(&p.file_name().unwrap().to_string_lossy())).count();
    assert_eq!(mine, FILL_BACKUPS_KEEP, "只算全數字的");
}

// 還原驗證：把備份與主檔改走一般權限的寫入（SETTINGS），這支會紅
#[cfg(unix)]
#[test]
fn _2702_補完後主檔與備份都是_0600() {
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    std::fs::write(&f, agents_text("\n")).unwrap();
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o644)).unwrap();
    fill_keyless_config(&f, d.path(), &none_taken, &quiet()).unwrap();
    assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
    let baks = bak_files(d.path());
    assert!(!baks.is_empty(), "前提：有留備份，下面的迴圈才不會空跑");
    for b in baks {
        assert_eq!(std::fs::metadata(&b).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

// 還原驗證：把 FILL_HALF 改回舊句（「請看這台電腦的記錄」），這支會紅（還原也失敗很難造，改鎖句子內容）
#[test]
fn _2702_補設定做到一半的畫面句子_是使用者做得了的事() {
    assert!(!FILL_HALF.is_empty());
    for bad in ["記錄", "檔", "設定檔", "agents.json", "備份", "log"] {
        assert!(!FILL_HALF.contains(bad), "{bad}：{FILL_HALF}");
    }
    assert!(FILL_HALF.contains("重新開啟 ASN") && FILL_BAD_FORMAT.contains("把設定改對"), "{FILL_HALF}");
}

#[test]
fn _2717_載入器與補編號用同一份可接受判斷_兩邊認的名字一樣() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let text = r#"{"workers":[
  {"name":"缺指令","engine":"acp"},
  {"name":"引擎不對","engine":"codex","command":"x"},
  {"name":"-壞名","engine":"acp","command":"x"},
  {"name":"關著","engine":"acp","command":"x","enabled":false},
  {"name":"Gem","engine":"acp","command":"x"},
  {"name":"gem","engine":"acp","command":"y"},
  {"name":"乙","engine":"acp","command":"x"}
]}"#;
    std::fs::write(&f, text).unwrap();
    let loaded: Vec<String> = crate::bridge::engines::acp_config::load_workers_config(&f, d.path()).workers.into_iter().map(|w| w.name).collect();
    let parsed: Value = serde_json::from_str(text).unwrap();
    let planned: Vec<String> = plan_fills(&parsed, d.path(), &none_taken, || "k".into()).unwrap().fills.into_iter().map(|p| p.1).collect();
    assert_eq!(loaded, vec!["Gem", "乙"]);
    assert_eq!(planned, loaded, "補編號要補的就是載入器會接受的那幾位");
}

#[test]
fn _2717_補編號遇到和現有夥伴同名的_不補不動它_log寫出名字() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let text = r#"{"workers":[
  {"name":"甲","engine":"acp","command":"x"},
  {"name":"乙","engine":"acp","command":"x"}
]}"#;
    std::fs::write(&f, text).unwrap();
    let logs = Mutex::new(vec![]);
    let filled = fill_keyless_config(&f, d.path(), &|n| n.to_lowercase() == "甲", &|m| logs.lock().unwrap().push(m)).unwrap();
    assert_eq!(filled.iter().map(|n| n.0.as_str()).collect::<Vec<_>>(), vec!["乙"]);
    let after: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    assert!(after["workers"][0].get("worker_id").is_none(), "同名那筆一個字都不動");
    assert!(logs.lock().unwrap().iter().any(|l| l.contains("同名") && l.contains("甲")), "{:?}", logs.lock().unwrap());
}

#[test]
fn _2717_缺編號的全都和現有夥伴同名_不建備份也不動檔() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("agents.json");
    let text = r#"{"workers":[{"name":"甲","engine":"acp","command":"x"}]}"#;
    std::fs::write(&f, text).unwrap();
    assert!(fill_keyless_config(&f, d.path(), &|_| true, &quiet()).unwrap().is_empty());
    assert_eq!(std::fs::read_to_string(&f).unwrap(), text);
    assert!(bak_files(d.path()).is_empty());
}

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
