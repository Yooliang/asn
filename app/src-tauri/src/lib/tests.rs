#[test]
fn 守門_紀錄只寫機器資料夾的_ui_log_不寫_data_dir() {
    let src = crate::settings::src_scan::module_source("lib.rs");
    let code = &crate::settings::src_scan::prod_source(&src);
    for bad in ["ui_log::append(&self.data_dir", "ui_log::append(&data_dir", "ui_log::append(&app.data_dir"] {
        assert!(!code.contains(bad), "紀錄要寫到 work_dir 的 ui.log：{bad}");
    }
}

#[test]
fn 守門_截圖模式不登記_asn_協定_不改使用者的登錄檔() {
    let src = &crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("lib.rs"));
    let at = src.find("dl.register(\"asn\")").expect("有登記 asn:// 的地方");
    let before = &src[at.saturating_sub(120)..at];
    assert!(before.contains("if !is_shot"), "登記 asn:// 前要擋掉截圖模式：{before}");
}

use super::*;

#[test]
fn 訊息連結只准一般網址() {
    assert!(link_allowed("https://example.com/a?b=1&c=2#x") && link_allowed("http://example.org:8080/"));
    for bad in ["", "javascript:alert(1)", "data:text/html,<script>1</script>", "file:///C:/Windows/system32/calc.exe", "ftp://x.com/", "mailto:a@b.c",
                "https://u:p@example.com/", "https://example.com/a b", "https://example.com/\n", "//example.com", "calc.exe", "\\\\server\\share"] {
        assert!(!link_allowed(bad), "{bad:?} 不該放行");
    }
    assert!(!link_allowed(&format!("https://example.com/{}", "a".repeat(2000))));
}

#[test]
fn 視窗名規則與預設值() {
    assert_eq!(default_window_name("H"), "H-ASN");
    assert!(valid_window_name("家用-ASN"));
    assert!(!valid_window_name("") && !valid_window_name(" x") && !valid_window_name("a\nb") && !valid_window_name(&"字".repeat(61)));
}

#[test]
fn 自動產生的節點代號辨識_舊電腦手動代號不受影響() {
    for id in ["t5-ab12cd34", "t12-00000000", "n1a2b3c4d"] {
        assert!(is_auto_node_id(id), "{id}");
    }
    for id in ["H", "w02", "cloud", "t5-ab12cd3", "t5-ab12cd345", "t-ab12cd34", "t5ab12cd34", "n1a2b3c4", "t5-AB12CD34", "n1a2b3c4g", "home-pc", ""] {
        assert!(!is_auto_node_id(id), "{id}");
    }
}

#[test]
fn 視窗名預設值_新電腦用電腦名稱_不含節點代號() {
    assert_eq!(default_window_name_for("H", "PC-1"), "H-ASN", "手動代號照舊");
    assert_eq!(default_window_name_for("w02", "PC-1"), "w02-ASN");
    let n = default_window_name_for("t5-ab12cd34", "  擁有者的電腦\n");
    assert_eq!(n, "擁有者的電腦-ASN");
    assert!(!n.contains("ab12cd34") && !n.contains("t5"));
    assert!(valid_window_name(&n));
    // 電腦名稱太長或空白：視窗名仍合格
    let long = default_window_name_for("n1a2b3c4d", &"字".repeat(80));
    assert!(valid_window_name(&long) && long.chars().count() <= 40);
    assert_eq!(default_window_name_for("n1a2b3c4d", "  "), "我的電腦-ASN");
}

#[cfg(feature = "gui")]
#[test]
fn 沒取過名字的電腦換了預設名稱_舊名只多收一小時_重開不會重新算() {
    use super::window_name::start_names;
    let d = tempfile::tempdir().unwrap();
    let now = 100 * names::OLD_KEEP_MS;
    let was = |title: &str| settings::update_in::<settings::NamesDoc, _>(d.path(), |x| x.default_title = Some(title.into())).unwrap();
    let host = |h: &'static str| move |k: &str| (k == "HOSTNAME").then(|| h.to_string());
    let olds = |v: &[names::OldName]| v.iter().map(|o| o.name.clone()).collect::<Vec<_>>();
    was("我的電腦-ASN");
    let (name, old) = start_names(d.path(), "n1a2b3c4d", host("mylaptop"), now);
    assert_eq!((name.as_str(), olds(&old)), ("mylaptop-ASN", vec!["我的電腦-ASN".to_string()]));
    let again = |t: u64| olds(&start_names(d.path(), "n1a2b3c4d", host("mylaptop"), t).1);
    assert_eq!(again(now + 3500 * 1000), ["我的電腦-ASN"]);
    assert!(again(now + 3601 * 1000).is_empty() && again(now + 9000 * 1000).is_empty(), "重開多少次都不再掛回來");
    settings::update_in::<settings::NamesDoc, _>(d.path(), |x| x.window_name = Some("小明的筆電".into())).unwrap();
    assert_eq!(start_names(d.path(), "n1a2b3c4d", host("mylaptop"), now + 9000 * 1000), ("小明的筆電".to_string(), vec![]));
}

#[cfg(feature = "gui")]
#[test]
fn 本來就用電腦名稱的_和手動取代號的_不多收舊名() {
    use super::window_name::start_names;
    let now = 100 * names::OLD_KEEP_MS;
    for (key, node, want) in [("COMPUTERNAME", "n1a2b3c4d", "H-PC-ASN"), ("HOSTNAME", "n1a2b3c4d", "H-PC-ASN"), ("COMPUTERNAME", "H", "H-ASN")] {
        let d = tempfile::tempdir().unwrap();
        for t in [now, now + 60_000] {
            assert_eq!(start_names(d.path(), node, |k| (k == key).then(|| "H-PC".to_string()), t), (want.to_string(), vec![]), "{key} {node}");
        }
    }
}

#[cfg(all(feature = "gui", target_os = "linux"))]
#[test]
fn linux_更新後第一次開_原本叫我的電腦的_舊名收一小時() {
    use super::window_name::start_names;
    let d = tempfile::tempdir().unwrap();
    let now = 100 * names::OLD_KEEP_MS;
    let (name, old) = start_names(d.path(), "n1a2b3c4d", |_| None, now);
    let real = account::computer_name(|_| None);
    assert_eq!(name, format!("{real}-ASN"));
    assert_eq!(old.iter().map(|o| o.name.as_str()).collect::<Vec<_>>().contains(&"我的電腦-ASN"), real != account::DEVICE_FALLBACK);
}

#[test]
fn 設定檔讀寫_壞檔或不合格就當沒設() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read_settings_name(d.path()), None);
    crate::settings::atomic::write(&d.path().join("settings.json"), r#"{"window_name":"我的ASN"}"#.as_bytes(), crate::settings::atomic::STATE).unwrap();
    assert_eq!(read_settings_name(d.path()).as_deref(), Some("我的ASN"));
    crate::settings::atomic::write(&d.path().join("settings.json"), r#"{"window_name":" bad"}"#.as_bytes(), crate::settings::atomic::STATE).unwrap();
    assert_eq!(read_settings_name(d.path()), None);
    crate::settings::atomic::write(&d.path().join("settings.json"), "{壞掉".as_bytes(), crate::settings::atomic::STATE).unwrap();
    assert_eq!(read_settings_name(d.path()), None);
}

#[test]
fn machine_log_dir_只准_relay_home_底下的_machine_節點() {
    let root = tempfile::tempdir().unwrap();
    let relay = root.path().join("relay-home");
    std::fs::create_dir_all(relay.join("machine-H")).unwrap();
    let ok = relay.join("machine-H");
    assert_eq!(machine_log_dir_for(&ok, &relay).unwrap(), ok);
    assert!(machine_log_dir_for(root.path().join("etc/passwd").as_path(), &relay).is_err());
    assert!(machine_log_dir_for(&relay.join("machine-../etc"), &relay).is_err());
    assert!(machine_log_dir_for(&relay.join("machine-bad!"), &relay).is_err());
    assert!(machine_log_dir_for(&relay.join("other-H"), &relay).is_err());
}

#[cfg(feature = "gui")]
#[cfg(desktop)]
#[test]
fn 正在被看的事件_帶夥伴代號給畫面認人_舊列沒有就是_null() {
    let pid: partner::id::PartnerId = format!("p_{}", "a".repeat(20)).parse().expect("格式對的夥伴代號");
    let stop = || Arc::new(std::sync::atomic::AtomicBool::new(false));
    let row = view_backend::being_viewed_row("v1", &("30家用（指紋 1a2b3c4d）".to_string(), "asn西川".to_string(), stop(), true, Some(pid.clone())));
    assert_eq!(row, serde_json::json!({ "id": "v1", "who": "30家用（指紋 1a2b3c4d）", "window": "asn西川", "input": true, "partnerId": pid.to_string() }), "partnerId 是代號字串，其餘欄位照舊");
    let old = view_backend::being_viewed_row("v2", &("筆電".to_string(), "小文".to_string(), stop(), false, None));
    assert_eq!(old["partnerId"], serde_json::Value::Null, "後台沒帶夥伴代號的舊列是 null，畫面照「沒有夥伴」處理");
    let mut keys: Vec<&str> = old.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["id", "input", "partnerId", "who", "window"], "事件的欄位與 rust-events.mjs 記的一致");
}

#[test]
fn 守門_set_foreground_指令把前景狀態交給_relay() {
    let src = crate::settings::src_scan::prod_source_of("lib/settings_cmds.rs", crate::settings::src_scan::module_source("lib/settings_cmds.rs"));
    let at = src.find("fn set_foreground(").expect("要有 set_foreground 指令");
    let body = &src[at..];
    let body = &body[..body.find("\n}").expect("指令要有結尾")];
    assert!(body.contains("relay_of(&app)?"), "指令要取得這台的 relay：{body}");
    assert!(body.contains("relay.set_foreground(foreground);"), "指令要把前景狀態交給 relay，在線回報才帶得出 foreground：{body}");
}

#[test]
fn 交給檔案總管的路徑一律加引號_逗號和等號不會把路徑切斷() {
    use super::system_cmds::explorer_arg;
    for p in [r"C:\Users\amy\Downloads\報價,最終.pdf", r"D:\a=b", r"D:\有 空白\x.txt"] {
        assert_eq!(explorer_arg(Path::new(p)).to_str().unwrap(), format!("\"{p}\""));
    }
    let src = crate::settings::src_scan::prod_source(include_str!("system_cmds.rs"));
    assert!(src.contains(".raw_arg(explorer_arg(path))"), "要用原樣傳，標準庫只有遇到空白才加引號");
}
