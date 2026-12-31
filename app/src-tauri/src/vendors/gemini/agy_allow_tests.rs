use crate::vendor_agy_allow::{ensure_rule, merged, settings_dir, Outcome, BACKUP_NAME, RETIRED, RULE};
use serde_json::{json, Value};
use std::path::PathBuf;

fn pattern() -> regex::Regex {
    let body = RULE.strip_prefix("command(regex:").and_then(|r| r.strip_suffix(')')).expect("規則外殼");
    regex::Regex::new(body).expect("規則要能編譯")
}

fn home_with(text: Option<&str>) -> (tempfile::TempDir, PathBuf) {
    let home = tempfile::tempdir().unwrap();
    let dir = settings_dir(home.path());
    std::fs::create_dir_all(&dir).unwrap();
    if let Some(t) = text {
        std::fs::write(dir.join("settings.json"), t).unwrap();
    }
    (home, dir)
}

fn read(dir: &std::path::Path) -> String {
    std::fs::read_to_string(dir.join("settings.json")).unwrap()
}

fn run(dir: &std::path::Path) -> Result<Outcome, String> {
    ensure_rule(dir, RULE, RETIRED)
}

#[test]
fn _8955_放行一般寄信寫法() {
    let re = pattern();
    for cmd in [
        "asn-cli send",
        "asn-cli send --to probe --body hello",
        "asn-cli send --to PC1/win --reply-to 0f1e2d3c-0000-4000-8000-000000000000 --no-reply --body \"內文\"",
        "asn-cli send --to 'PC1/視窗 甲' --body '第一行\n第二行; & | $(x) > y `z' --reply",
        "asn-cli send --room r1 --body \"第一行\n第二行; & | > z\"",
        "asn-cli send --to probe --body '- 清單第一項'",
        "asn-cli send --body '--file' --to probe",
    ] {
        assert!(re.is_match(cmd), "應放行：{cmd}");
    }
}

#[test]
fn _8955_不放行附檔旗標() {
    let re = pattern();
    for flag in ["--file", "'--file'", "\"--file\"", "--file=a.txt", "'--file=a.txt'", "\"--file=a.txt\"", "--fil", "--f", "-f", "--body-file", "'--body-file'", "--FILE", "-–file", "--fi''le", "--fi`le", "--%"] {
        for cmd in [format!("asn-cli send --to probe {flag} a.txt"), format!("asn-cli send {flag} a.txt --to probe --body x"), format!("asn-cli send --to probe --body x --no-reply {flag}")] {
            assert!(!re.is_match(&cmd), "不該放行：{cmd}");
        }
    }
}

#[test]
fn _8955_空字串與沒列出的參數不放行() {
    let re = pattern();
    for cmd in [
        "asn-cli send --to '' --body '--file' a.txt",
        "asn-cli send --to \"\" --body \"--file\" a.txt",
        "asn-cli send --body",
        "asn-cli send probe",
        "asn-cli send --whoami",
        "asn-cli send --body -",
        "asn-cli send --to=probe",
        "asn-cli send --body x'y'",
        "asn-cli send --body 'x''y'",
    ] {
        assert!(!re.is_match(cmd), "不該放行：{cmd}");
    }
}

#[test]
fn _8955_不放行串接替換與引號花樣() {
    let re = pattern();
    for tail in [
        "; x", " ; x", " && x", " || x", " | x", " & x", "\nx", "\r\nx", " $(x)", " \"$(x)\"", " \"$env:A\"", " \"a`\"b\"", " > m.txt", " >> m.txt", " < m.txt", " 2>&1", " (x)", " {x}", " @x",
        " 'a\u{2019}; x #'", " \u{2018}a\u{2019}", " \"a\u{201D}; x #\"", " 'x y\\' --to 'z w'", " \"x y\\\" --to \"z w\"", " 'a\"b'", " x\\",
    ] {
        let cmd = format!("asn-cli send --body{tail}");
        assert!(!re.is_match(&cmd), "不該放行：{cmd:?}");
        let cmd = format!("asn-cli send --body a{tail}");
        assert!(!re.is_match(&cmd), "不該放行：{cmd:?}");
    }
    for cmd in ["x; asn-cli send", "x\nasn-cli send", " asn-cli send", "asn-cli sendx", "asn-cli attach --id 1", "asn-cli"] {
        assert!(!re.is_match(cmd), "不該放行：{cmd:?}");
    }
}

#[test]
fn _8955_保留使用者原有設定與規則() {
    let old = "{\r\n  \"theme\": \"dark\",\r\n  \"permissions\": {\r\n    \"deny\": [\"command(rm)\"],\r\n    \"allow\": [\"command(git status)\", \"command(regex:^asn-cli send( .*)?$)\"],\r\n    \"ask\": []\r\n  },\r\n  \"nested\": { \"z\": 1, \"a\": [true, null] }\r\n}\r\n";
    let (_home, dir) = home_with(Some(old));
    assert_eq!(run(&dir), Ok(Outcome::Written));
    let text = read(&dir);
    let new: Value = serde_json::from_str(&text).unwrap();
    let mut want: Value = serde_json::from_str(old).unwrap();
    want["permissions"]["allow"].as_array_mut().unwrap().push(json!(RULE));
    assert_eq!(new, want);
    assert_eq!(new.as_object().unwrap().keys().collect::<Vec<_>>(), ["theme", "permissions", "nested"]);
    assert!(text.ends_with("}\r\n") && !text.replace("\r\n", "").contains('\n'), "換行樣式要照舊");
    assert_eq!(std::fs::read_to_string(dir.join(BACKUP_NAME)).unwrap(), old);
}

#[test]
fn _8955_已有同一條就不重寫() {
    let old = json!({ "permissions": { "allow": [RULE] } }).to_string();
    let (_home, dir) = home_with(Some(&old));
    assert_eq!(run(&dir), Ok(Outcome::Present));
    assert_eq!(read(&dir), old);
    assert!(!dir.join(BACKUP_NAME).exists());
    let (_home, dir) = home_with(None);
    assert_eq!(run(&dir), Ok(Outcome::Written));
    let first = read(&dir);
    assert_eq!(run(&dir), Ok(Outcome::Present));
    assert_eq!(read(&dir), first);
}

#[test]
fn _8955_升版只換掉自己寫過的那條() {
    let retired = ["command(regex:舊版)"];
    let old = json!({ "permissions": { "allow": ["command(a)", "command(regex:舊版)", "command(regex:舊版 使用者改過)"] } });
    let new = merged(&old, RULE, &retired).unwrap().unwrap();
    assert_eq!(new["permissions"]["allow"], json!(["command(a)", RULE, "command(regex:舊版 使用者改過)"]));
    let both = json!({ "permissions": { "allow": ["command(regex:舊版)", RULE] } });
    assert_eq!(merged(&both, RULE, &retired).unwrap().unwrap()["permissions"]["allow"], json!([RULE]));
    assert_eq!(merged(&new, RULE, &retired), Ok(None));
}

#[test]
fn _8955_解析失敗或型別不符就不動檔() {
    for bad in ["{", "// c\n{}", "{\"a\":1,}", "[]", "1", "null", "{\"permissions\":[]}", "{\"permissions\":null}", "{\"permissions\":{\"allow\":\"x\"}}", "{\"permissions\":{\"allow\":{}}}", "{\"permissions\":{\"allow\":[1]}}"] {
        let (_home, dir) = home_with(Some(bad));
        assert!(run(&dir).is_err(), "應拒絕：{bad}");
        assert_eq!(read(&dir), bad);
        assert!(!dir.join(BACKUP_NAME).exists(), "{bad}");
    }
}

#[test]
fn _8955_唯讀檔不動() {
    let (_home, dir) = home_with(Some("{}"));
    let path = dir.join("settings.json");
    let original = std::fs::metadata(&path).unwrap().permissions();
    let mut locked = original.clone();
    locked.set_readonly(true);
    std::fs::set_permissions(&path, locked).unwrap();
    let got = run(&dir);
    std::fs::set_permissions(&path, original).unwrap();
    assert!(got.is_err_and(|e| e.contains("唯讀")));
    assert_eq!(read(&dir), "{}");
    assert!(!dir.join(BACKUP_NAME).exists());
}

#[cfg(unix)]
#[test]
fn _8955_連結檔不動() {
    let (home, dir) = home_with(None);
    let target = home.path().join("real.txt");
    std::fs::write(&target, "{}").unwrap();
    std::os::unix::fs::symlink(&target, dir.join("settings.json")).unwrap();
    assert!(run(&dir).is_err_and(|e| e.contains("連結檔")));
    assert!(std::fs::symlink_metadata(dir.join("settings.json")).unwrap().file_type().is_symlink());
    assert_eq!(std::fs::read_to_string(target).unwrap(), "{}");
}

#[test]
fn _8955_沒有設定資料夾就不建_空檔照寫() {
    let home = tempfile::tempdir().unwrap();
    assert_eq!(run(&settings_dir(home.path())), Ok(Outcome::NoDir));
    assert!(!home.path().join(".gemini").exists());
    let (_home, dir) = home_with(Some(""));
    assert_eq!(run(&dir), Ok(Outcome::Written));
    assert_eq!(serde_json::from_str::<Value>(&read(&dir)).unwrap(), json!({ "permissions": { "allow": [RULE] } }));
}
