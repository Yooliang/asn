//! 壓縮窗（#2835）：取值順序、百分比的分母、補寫設定檔。補寫一律在臨時資料夾裡做，絕不碰真的 `~/.claude`。
use super::*;
use serde_json::json;
use std::fs;

fn cfg(v: Value) -> Config {
    Config::from_value(&v)
}

fn write_settings(dir: &Path, text: &str) -> PathBuf {
    let p = settings_file(dir);
    fs::write(&p, text).unwrap();
    p
}

fn only_files(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    v.sort();
    v
}

// ---------- 取值順序 ----------

#[test]
fn 取值順序_環境變數_模型底下_頂層_預設() {
    let c = cfg(json!({ "autoCompactWindow": 300000, "modelSettings": { "claude-opus-5-5": { "autoCompactWindow": 250000 }, "claude-sonnet-5-5": { "effortLevel": "high" } } }));
    assert_eq!(resolve(Some("200k"), &c, Some("claude-opus-5-5")), (200_000, Source::Env), "環境變數最優先");
    assert_eq!(resolve(None, &c, Some("claude-opus-5-5")), (250_000, Source::Model), "這個模型底下有寫就以它為準");
    assert_eq!(resolve(None, &c, Some("claude-sonnet-5-5")), (300_000, Source::Top), "這個模型底下沒寫這個欄位：看頂層");
    assert_eq!(resolve(None, &c, None), (300_000, Source::Top), "不知道模型就不看模型那一層");
    assert_eq!(resolve(None, &Config::default(), Some("claude-opus-5-5")), (DEFAULT_WINDOW, Source::Default));
    // 官方的優先序：頂層寫了、模型底下寫的是 "auto"（用模型調好的窗）：不退回頂層
    let auto = cfg(json!({ "autoCompactWindow": 300000, "modelSettings": { "claude-opus-5-5": { "autoCompactWindow": "auto" } } }));
    assert_eq!(resolve(None, &auto, Some("claude-opus-5-5")), (DEFAULT_WINDOW, Source::Default));
}

#[test]
fn 環境變數的值_數字或_k_m_結尾_低於下限當下限_讀不懂就忽略() {
    assert_eq!(parse_env("400000"), Some(400_000));
    assert_eq!(parse_env(" 200K "), Some(200_000));
    assert_eq!(parse_env("500k"), Some(500_000));
    // M＝百萬（官方 v2.1.304 起），大小寫都收；官方沒說收的小數維持忽略
    assert_eq!(parse_env("1M"), Some(1_000_000));
    assert_eq!(parse_env("1m"), Some(1_000_000));
    assert_eq!(parse_env(" 2M "), Some(2_000_000));
    assert_eq!(parse_env("0.5M"), None);
    assert_eq!(parse_env("M"), None);
    assert_eq!(parse_env("1mk"), None);
    assert_eq!(parse_env("99999999999999M"), None, "乘起來會溢位：當讀不懂");
    assert_eq!(parse_env("50000"), Some(MIN_WINDOW));
    assert_eq!(parse_env("abc"), None);
    assert_eq!(parse_env(""), None);
    assert_eq!(parse_env("-5"), None);
    assert_eq!(parse_env("1.5m"), None);
    // 讀不懂的環境變數不算「明確設定」，取值落到下一層
    assert_eq!(resolve(Some("abc"), &cfg(json!({ "autoCompactWindow": 300000 })), None), (300_000, Source::Top));
}

#[test]
fn 設定檔的值_十萬以上的整數才採用_其餘有寫但不能用() {
    for ok in [json!(100000), json!(400000), json!(1000000)] {
        assert!(matches!(resolve(None, &cfg(json!({ "autoCompactWindow": ok })), None), (_, Source::Top)), "{ok}");
    }
    for bad in [json!("auto"), json!(99999), json!(400000.5), json!("400000"), json!(null), json!(-1)] {
        let c = cfg(json!({ "autoCompactWindow": bad }));
        assert!(c.has_explicit(), "有寫就算明確設定（不補寫）：{bad}");
        assert_eq!(resolve(None, &c, None), (DEFAULT_WINDOW, Source::Default), "不能用就用預設：{bad}");
    }
    assert!(!cfg(json!({ "modelSettings": { "claude-opus-5-5": { "effortLevel": "high" } }, "model": "sonnet" })).has_explicit());
}

// ---------- 百分比的分母 ----------

#[test]
fn 分母_壓縮窗_模型本身的視窗更小就用模型的() {
    assert_eq!(effective_window(400_000, Some(1_000_000.0)), 400_000, "100 萬視窗的模型：用壓縮窗，不是 100 萬");
    assert_eq!(effective_window(400_000, Some(200_000.0)), 200_000, "20 萬視窗的模型：官方不會超過模型本身的視窗");
    assert_eq!(effective_window(400_000, None), 400_000);
    assert_eq!(effective_window(400_000, Some(2_000.0)), 400_000, "不到 10 萬的 limit 是壞資料，不採用");
    assert_eq!(effective_window(400_000, Some(f64::NAN)), 400_000);
}

#[test]
fn 真資料的百分比_實測壓縮點對四十萬窗() {
    // 109 次自動壓縮的實測：最小 359,288、中位數 367,552、最大 383,290（占 40 萬窗的 89.8%、91.9%、95.8%）
    let at = |n: f64| percent_of(n, DEFAULT_WINDOW);
    assert_eq!(at(359_288.0).round(), 90.0);
    assert_eq!(at(367_552.0).round(), 92.0);
    assert_eq!(at(383_290.0).round(), 96.0);
    // 外掛真的寫出來的一份：198009 對 100 萬是 20%（修之前），對壓縮窗是 50%
    assert_eq!(percent_of(198_009.0, 1_000_000).round(), 20.0);
    assert_eq!(at(198_009.0).round(), 50.0);
    assert!(percent_of(1.0, 0).is_finite(), "窗是 0 也不爆");
}

#[test]
fn 設定資料夾_自己設的就是那個_逗號分隔多個沒有答案_沒設是家目錄的_claude() {
    let home = Path::new("/h");
    assert_eq!(config_dir_from(None, home), Some(PathBuf::from("/h/.claude")));
    assert_eq!(config_dir_from(Some("".into()), home), Some(PathBuf::from("/h/.claude")));
    assert_eq!(config_dir_from(Some("/x/cfg".into()), home), Some(PathBuf::from("/x/cfg")));
    assert_eq!(config_dir_from(Some("/a,/b".into()), home), None);
}

// ---------- 補寫 ----------

#[test]
fn 補寫_沒有檔_資料夾在就建檔_資料夾不在不建() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(ensure_written(&d.path().join("沒有這個資料夾"), None).unwrap(), Outcome::NoDir);
    assert!(!d.path().join("沒有這個資料夾").exists(), "不建資料夾");
    assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written);
    let v: Value = serde_json::from_str(&fs::read_to_string(settings_file(d.path())).unwrap()).unwrap();
    assert_eq!(v, json!({ "autoCompactWindow": 400000 }));
    assert_eq!(only_files(d.path()), ["settings.json"], "新檔沒有東西可備份，也不留暫存檔");
}

#[test]
fn 補寫_空檔與只有空白的檔_當成空物件() {
    for blank in ["", "  \n\t "] {
        let d = tempfile::tempdir().unwrap();
        write_settings(d.path(), blank);
        assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written, "{blank:?}");
        let v: Value = serde_json::from_str(&fs::read_to_string(settings_file(d.path())).unwrap()).unwrap();
        assert_eq!(v, json!({ "autoCompactWindow": 400000 }));
        assert!(!d.path().join(BACKUP_NAME).exists(), "原本沒內容，不用備份");
    }
}

#[test]
fn 補寫_已有值一律不碰_位元組不變_沒有備份() {
    let cases = [
        r#"{"autoCompactWindow": 300000, "model": "sonnet"}"#,
        r#"{"autoCompactWindow": "auto"}"#,
        r#"{"autoCompactWindow": 50000}"#,
        r#"{"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": 250000}}}"#,
        r#"{"modelSettings": {"claude-opus-5-5": {"autoCompactWindow": "auto"}}, "x": 1}"#,
    ];
    for text in cases {
        let d = tempfile::tempdir().unwrap();
        let p = write_settings(d.path(), text);
        assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Explicit, "{text}");
        assert_eq!(fs::read_to_string(&p).unwrap(), text, "{text}");
        assert_eq!(only_files(d.path()), ["settings.json"], "{text}");
    }
}

#[test]
fn 補寫_環境變數有效就是明確設定_不建檔不改檔_讀不懂的環境變數不算() {
    let d = tempfile::tempdir().unwrap();
    for v in ["200k", "1M", "1m"] {
        assert_eq!(ensure_written(d.path(), Some(v)).unwrap(), Outcome::Explicit, "{v}");
        assert!(!settings_file(d.path()).exists(), "{v}：不建檔");
    }
    assert_eq!(resolve(Some("1M"), &Config::default(), None), (1_000_000, Source::Env), "設 1M 時 ASN 也照 100 萬算，和 Claude 一致");
    assert_eq!(ensure_written(d.path(), Some("abc")).unwrap(), Outcome::Written, "讀不懂的環境變數官方是忽略，等於沒設");
}

#[test]
fn 補寫_有別的欄位_只多一個欄位_其餘位元組不動() {
    // (原檔, 補完的檔)：兩空格、四空格、tab、CRLF、BOM、一行寫完、空物件、尾端沒換行
    let cases = [
        ("{\n  \"model\": \"sonnet\",\n  \"env\": {\n    \"A\": \"1\"\n  }\n}\n", "{\n  \"model\": \"sonnet\",\n  \"env\": {\n    \"A\": \"1\"\n  },\n  \"autoCompactWindow\": 400000\n}\n"),
        ("{\n    \"model\": \"sonnet\"\n}\n", "{\n    \"model\": \"sonnet\",\n    \"autoCompactWindow\": 400000\n}\n"),
        ("{\n\t\"model\": \"sonnet\"\n}\n", "{\n\t\"model\": \"sonnet\",\n\t\"autoCompactWindow\": 400000\n}\n"),
        ("{\r\n  \"model\": \"sonnet\"\r\n}\r\n", "{\r\n  \"model\": \"sonnet\",\r\n  \"autoCompactWindow\": 400000\r\n}\r\n"),
        ("\u{feff}{\n  \"model\": \"sonnet\"\n}\n", "\u{feff}{\n  \"model\": \"sonnet\",\n  \"autoCompactWindow\": 400000\n}\n"),
        ("{\"model\": \"sonnet\", \"env\": {\"A\": \"1\"}}", "{\"model\": \"sonnet\", \"env\": {\"A\": \"1\"}, \"autoCompactWindow\": 400000}"),
        ("{}", "{\"autoCompactWindow\": 400000}"),
        ("{\n}\n", "{\n  \"autoCompactWindow\": 400000\n}\n"),
        ("{\n  \"model\": \"sonnet\"\n}", "{\n  \"model\": \"sonnet\",\n  \"autoCompactWindow\": 400000\n}"),
    ];
    for (old, want) in cases {
        let d = tempfile::tempdir().unwrap();
        let p = write_settings(d.path(), old);
        assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written, "{old:?}");
        let got = fs::read_to_string(&p).unwrap();
        assert_eq!(got, want, "{old:?}");
        // 解析結果＝原內容＋一個欄位，排在最後，其餘欄位的值與順序都沒變
        let (o, n): (Value, Value) = (serde_json::from_str(old.trim_start_matches('\u{feff}')).unwrap(), serde_json::from_str(got.trim_start_matches('\u{feff}')).unwrap());
        let mut keys: Vec<&String> = o.as_object().unwrap().keys().collect();
        let k = KEY.to_string();
        keys.push(&k);
        assert!(n.as_object().unwrap().keys().eq(keys), "{old:?}");
        assert_eq!(fs::read_to_string(d.path().join(BACKUP_NAME)).unwrap_or_default(), if old.trim().is_empty() { "" } else { old }, "備份＝原檔：{old:?}");
        assert_eq!(only_files(d.path()), ["settings.json", BACKUP_NAME], "資料夾裡只有設定檔與備份，暫存檔已換上、不留殘渣：{old:?}");
        // 補完再跑一次：已有值，不再動
        assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Explicit);
        assert_eq!(fs::read_to_string(&p).unwrap(), got);
    }
}

#[test]
fn 補寫_模型底下只有別的設定_不算有寫_照補() {
    let d = tempfile::tempdir().unwrap();
    let old = "{\n  \"modelSettings\": {\n    \"claude-opus-5-5\": { \"effortLevel\": \"high\" }\n  }\n}\n";
    write_settings(d.path(), old);
    assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written);
    let v: Value = serde_json::from_str(&fs::read_to_string(settings_file(d.path())).unwrap()).unwrap();
    assert_eq!(v["autoCompactWindow"], 400000);
    assert_eq!(v["modelSettings"], json!({ "claude-opus-5-5": { "effortLevel": "high" } }));
}

#[test]
fn 補寫_壞檔不動_有註解_尾逗號_不是物件_不是文字() {
    let bad: [&[u8]; 5] = [b"{ // \xe8\xa8\xbb\xe8\xa7\xa3\n \"model\": \"sonnet\" }", b"{\"model\": \"sonnet\",}", b"[1, 2]", b"\"abc\"", b"{\"a\": \xff\xfe}"];
    for text in bad {
        let d = tempfile::tempdir().unwrap();
        let p = settings_file(d.path());
        fs::write(&p, text).unwrap();
        assert!(ensure_written(d.path(), None).is_err(), "{:?}", String::from_utf8_lossy(text));
        assert_eq!(fs::read(&p).unwrap(), text, "位元組不變");
        assert_eq!(only_files(d.path()), ["settings.json"], "沒有備份、沒有暫存檔");
    }
}

#[test]
fn 補寫_唯讀檔不動_沒有備份沒有暫存檔() {
    let d = tempfile::tempdir().unwrap();
    let old = "{\n  \"model\": \"sonnet\"\n}\n";
    let p = write_settings(d.path(), old);
    let mut perm = fs::metadata(&p).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(&p, perm.clone()).unwrap();
    let out = ensure_written(d.path(), None);
    perm.set_readonly(false);
    fs::set_permissions(&p, perm).unwrap();
    assert!(out.is_err());
    assert_eq!(fs::read_to_string(&p).unwrap(), old);
    assert_eq!(only_files(d.path()), ["settings.json"]);
}

#[test]
fn 補寫_是換上暫存檔不是原地改寫_硬連結的另一端還是舊內容() {
    let d = tempfile::tempdir().unwrap();
    let old = "{\n  \"model\": \"sonnet\"\n}\n";
    let p = write_settings(d.path(), old);
    let other = d.path().join("另一個名字.json");
    fs::hard_link(&p, &other).unwrap();
    assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written);
    assert!(fs::read_to_string(&p).unwrap().contains(KEY));
    assert_eq!(fs::read_to_string(&other).unwrap(), old, "原地改寫的話連結的另一端也會變；換上暫存檔則舊檔原封不動");
}

#[cfg(unix)]
#[test]
fn 補寫_保留原檔權限_只有本人能讀的補完還是只有本人能讀() {
    use std::os::unix::fs::PermissionsExt;
    let mode_of = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o7777;
    for mode in [0o600, 0o640, 0o644, 0o664] {
        let d = tempfile::tempdir().unwrap();
        let p = write_settings(d.path(), "{\n  \"model\": \"sonnet\"\n}\n");
        fs::set_permissions(&p, fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written, "{mode:o}");
        assert_eq!(mode_of(&p), mode, "補寫後權限和原檔一樣：{mode:o}");
        assert_eq!(mode_of(&d.path().join(BACKUP_NAME)), mode, "備份的權限也一樣：{mode:o}");
    }
    // 原檔不存在、新建：只有本人能讀寫
    let d = tempfile::tempdir().unwrap();
    assert_eq!(ensure_written(d.path(), None).unwrap(), Outcome::Written);
    assert_eq!(mode_of(&settings_file(d.path())), 0o600, "新建的設定檔是 0600");
}

#[cfg(unix)]
#[test]
fn 補寫_設定檔是連結就不動_連結與目標都不變() {
    let d = tempfile::tempdir().unwrap();
    let real = d.path().join("真正的檔.json");
    let old = "{\n  \"model\": \"sonnet\"\n}\n";
    fs::write(&real, old).unwrap();
    let link = settings_file(d.path());
    std::os::unix::fs::symlink(&real, &link).unwrap();
    assert!(ensure_written(d.path(), None).is_err());
    assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "連結還是連結");
    assert_eq!(fs::read_to_string(&real).unwrap(), old);
    assert!(!d.path().join(BACKUP_NAME).exists());
}

#[test]
fn 讀設定檔_壞檔與沒有檔都是空的_好檔讀得到模型與頂層() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(load_config(d.path()), Config::default());
    write_settings(d.path(), "{ 壞的");
    assert_eq!(load_config(d.path()), Config::default());
    write_settings(d.path(), "\u{feff}{\"autoCompactWindow\": 300000, \"modelSettings\": {\"claude-opus-5-5\": {\"autoCompactWindow\": 250000}}}");
    let c = load_config(d.path());
    assert_eq!(resolve(None, &c, Some("claude-opus-5-5")).0, 250_000);
    assert_eq!(resolve(None, &c, None).0, 300_000);
}
