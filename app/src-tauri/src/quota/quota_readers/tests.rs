use super::*;
use crate::acct_remote::with_reader_rows;

pub(super) const NOW: i64 = 1_793_000_000_000;
pub(super) const HOUR: i64 = 3_600_000;

pub(super) fn write_settings(home: &Path, text: &str) {
    std::fs::create_dir_all(home.join(".asn")).unwrap();
    std::fs::write(settings_path(home), text).unwrap();
}

#[test]
fn settings_defaults() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(load_settings(d.path()), Settings::default(), "沒有檔案就用預設");
    write_settings(d.path(), "不是 JSON");
    assert_eq!(load_settings(d.path()), Settings::default(), "壞檔用預設");
    write_settings(d.path(), r#"{"grok_usage":"nope"}"#);
    assert_eq!(load_settings(d.path()), Settings::default(), "型別不對用預設");
    write_settings(d.path(), r#"{"grok_usage":false}"#);
    let s = load_settings(d.path());
    assert!(!s.grok_usage && s.agy_usage && s.extra_claude_usage && s.minimax.is_empty(), "只改有寫的那項");
}

#[test]
fn settings_minimax_cleaned_and_capped() {
    let d = tempfile::tempdir().unwrap();
    write_settings(d.path(), r#"{"minimax":["A@x.test","壞","b@x.test","c@x.test"]}"#);
    assert_eq!(load_settings(d.path()).minimax, ["a@x.test", "b@x.test"]);
}

#[tokio::test]
async fn all_off_touches_nothing() {
    let d = tempfile::tempdir().unwrap();
    write_settings(d.path(), r#"{"grok_usage":false,"agy_usage":false,"extra_claude_usage":false}"#);
    let mut gates = Seats::default();
    let lines = Mutex::new(vec![]);
    tick(d.path(), d.path(), &mut gates, NOW, None, &|l| lines.lock().unwrap().push(l)).await;
    assert_eq!(gates.len(), 0);
    assert!(lines.lock().unwrap().is_empty());
    assert_eq!(std::fs::read_dir(d.path().join(".asn")).unwrap().count(), 1, "全關時不建立任何檔案");
}

/// 外層批次檔開內層，內層一直寫檔：逾時後檔案不再變大，才算整棵都收掉
#[cfg(windows)]
#[tokio::test]
async fn timeout_kills_whole_tree() {
    let d = tempfile::tempdir().unwrap();
    let beat = d.path().join("beat.txt");
    let inner = d.path().join("inner.cmd");
    let outer = d.path().join("outer.cmd");
    let script = |lines: &[String]| lines.join("\r\n") + "\r\n";
    std::fs::write(&inner, script(&["@echo off".into(), ":loop".into(), format!("echo x>>\"{}\"", beat.display()), "ping -n 2 127.0.0.1 >NUL".into(), "goto loop".into()])).unwrap();
    std::fs::write(&outer, script(&["@echo off".into(), format!("cmd /c \"{}\"", inner.display())])).unwrap();
    let r = run_with_timeout(std::ffi::OsStr::new("cmd"), &["/c", outer.to_str().unwrap()], &[], std::time::Duration::from_secs(3)).await;
    assert_eq!(r.err().map(|cut| cut.failure), Some(Failure::Other("逾時".into())));
    assert!(beat.exists(), "內層真的有跑起來");
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let before = std::fs::metadata(&beat).unwrap().len();
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    assert_eq!(std::fs::metadata(&beat).unwrap().len(), before, "內層還在跑＝只收了外層");
}

#[test]
fn gate_success_waits_ten_minutes() {
    let mut g = Gate::default();
    assert!(g.due(NOW, None));
    g.success(NOW);
    assert!(!g.due(NOW + READ_EVERY_MS - 1, None));
    assert!(g.due(NOW + READ_EVERY_MS, None));
}

#[test]
fn gate_backs_off_and_logs_once() {
    let mut g = Gate::default();
    let f = Failure::Other("x".into());
    assert!(g.failure(&f, NOW, None), "第一次記");
    assert!(!g.due(NOW + READ_EVERY_MS - 1, None));
    assert!(!g.failure(&f, NOW, None), "之後不洗版");
    assert!(!g.due(NOW + 2 * READ_EVERY_MS - 1, None), "等待加倍");
    for _ in 0..40 {
        g.failure(&f, NOW, None);
    }
    assert!(g.due(NOW + BACKOFF_MAX_MS, None), "最多等 6 小時，次數再多也不溢位");
    g.success(NOW);
    assert!(g.failure(&f, NOW, None), "恢復後再失敗要再記");
}

#[test]
fn gate_rejected_never_retries_until_login_changes() {
    let mut g = Gate::default();
    assert!(g.failure(&Failure::Auth, NOW, Some(1)));
    assert!(!g.due(NOW + 365 * 24 * HOUR, Some(1)), "憑證沒變就一直不打");
    assert!(g.due(NOW + 1, Some(2)), "重新登入後馬上試");
    let mut g = Gate::default();
    g.failure(&Failure::Other("x".into()), NOW, None);
    assert!(g.failure(&Failure::Auth, NOW, None), "變成被拒要記一次");
    assert!(!g.due(NOW + 365 * 24 * HOUR, None), "沒有記號的來源（MiniMax）要重開或換 key 才再試");
}

#[test]
fn failure_text_has_no_response_content() {
    assert_eq!(Failure::Auth.text(), "登入失效，要重新登入");
}

fn with_windows() -> Store {
    let w = vec![json!({"name": "weekly", "left_pct": 40})];
    let mut s = Store::default();
    s.read.entry("grok").or_default().insert("g@x.test".into(), (w.clone(), NOW));
    s.read.entry("minimax").or_default().insert("m@x.test".into(), (w, NOW));
    s
}

#[test]
fn store_drops_old_and_empty() {
    let s = with_windows();
    assert_eq!(s.windows("grok", NOW).len(), 1);
    assert_eq!(s.windows("minimax", NOW).len(), 1);
    assert!(s.windows("grok", NOW + KEEP_MS).is_empty(), "放太久不送");
    assert!(s.windows("minimax", NOW + KEEP_MS).is_empty());
    let mut empty = Store::default();
    empty.read.entry("minimax").or_default().insert("m@x.test".into(), (vec![], NOW));
    assert!(empty.windows("minimax", NOW).is_empty(), "沒讀到就不送列");
}

#[test]
fn store_turned_off_stops_immediately() {
    let mut s = with_windows();
    s.retain(&Settings { grok_usage: false, ..Default::default() });
    assert!(s.windows("grok", NOW).is_empty() && s.windows("minimax", NOW).is_empty());
}

#[test]
fn report_rows_unchanged_when_nothing_read() {
    let a = vec![json!({"accounts": [{"vendor": "grok", "email": "g@x.test", "plan": "", "current": true}]})];
    assert_eq!(with_reader_rows(a.clone(), &ReadWindows::default(), "claude"), a);
}

#[test]
fn report_grok_windows_go_to_matching_row() {
    let a = vec![json!({"accounts": [{"vendor": "grok", "email": "g@x.test"}, {"vendor": "grok", "email": "h@x.test"}, {"vendor": "claude", "email": "g@x.test"}]})];
    let got = with_reader_rows(a, &ReadWindows::from([("grok", with_windows().windows("grok", NOW))]), "claude");
    assert_eq!(got.len(), 1, "只有 Grok 窗不多一份：舊後台本來就丟掉");
    let rows = got[0]["accounts"].as_array().unwrap();
    assert!(rows[0].get("windows").is_some());
    assert!(rows[1].get("windows").is_none() && rows[2].get("windows").is_none());
}

#[test]
fn report_minimax_goes_first_with_fallback() {
    let a = vec![json!({"accounts": [{"vendor": "claude", "email": "a@x.test", "current": true}]}), json!({"accounts": []})];
    let got = with_reader_rows(a.clone(), &ReadWindows::from([("minimax", with_windows().windows("minimax", NOW))]), "claude");
    assert_eq!(got.len(), 3);
    assert_eq!(got[0]["accounts"][1]["vendor"], "minimax");
    assert_eq!(got[1..], a[..], "舊後台退回後照原本的順序送");
}

#[test]
fn report_stays_within_twenty_rows() {
    let mut rows: Vec<Value> = (0..20).map(|i| json!({"vendor": "claude", "email": format!("u{i}@x.test"), "current": i == 19})).collect();
    rows[0]["vendor"] = json!("grok");
    let m = ["a@x.test", "b@x.test"].map(|email| (email.to_string(), vec![json!({ "name": "weekly", "left_pct": 40 })]));
    let got = with_reader_rows(vec![json!({ "accounts": rows })], &ReadWindows::from([("minimax", HashMap::from(m))]), "claude");
    let first = got[0]["accounts"].as_array().unwrap();
    assert_eq!(first.len(), 20);
    assert!(first.iter().any(|r| r["current"] == true), "使用中的留著");
    assert_eq!(first[0]["vendor"], "grok");
}

#[test]
fn source_never_touches_claude_home() {
    let src = include_str!("../quota_readers.rs");
    let code = src.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    assert!(!code.contains(".claude") && !code.contains("claude_home"));
    assert!(!code.contains("println!") && !code.contains("eprintln!"));
}

#[cfg(windows)]
#[test]
fn cred_round_trip() {
    let target = format!("ASN-TEST/quota-minimax-test/{}", std::process::id());
    assert_eq!(cred::read(&target), None);
    cred::write(&target, "").unwrap();
    assert_eq!(cred::read(&target), None, "空的憑證當成沒有");
    cred::write(&target, "test-value").unwrap();
    let got = cred::read(&target);
    cred::delete(&target);
    assert_eq!(got.as_deref(), Some("test-value"));
    assert_eq!(cred::read(&target), None);
}

#[test]
fn settings_round_trip_and_atomic() {
    let d = tempfile::tempdir().unwrap();
    set_source(d.path(), "grok", true).unwrap();
    assert!(load_settings(d.path()).grok_usage);
    assert!(load_settings(d.path()).agy_usage, "只動那一項");
    set_source(d.path(), "grok", false).unwrap();
    assert!(!load_settings(d.path()).grok_usage);
    assert!(set_source(d.path(), "別的", true).is_err());
    let left: Vec<_> = std::fs::read_dir(d.path().join(".asn")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(left, [std::ffi::OsString::from(FILE)], "沒有留下暫存檔");
}

#[test]
fn _9536_舊設定檔打開後四個開關各按一次_存出來的內容跟搬之前一樣() {
    let d = tempfile::tempdir().unwrap();
    write_settings(d.path(), r#"{"grok_usage":false,"extra_claude":false,"minimax":["m@x.test"],"later":7}"#);
    for (source, on, [grok, agy, extra, refresh]) in [
        ("grok", true, [true, true, true, false]),
        ("agy", false, [true, false, true, false]),
        ("extra_claude_refresh", true, [true, false, true, true]),
        ("extra_claude", false, [true, false, false, false]),
    ] {
        set_source(d.path(), source, on).unwrap();
        let saved: Value = serde_json::from_slice(&std::fs::read(settings_path(d.path())).unwrap()).unwrap();
        assert_eq!(saved, json!({ "version": 1, "grok_usage": grok, "agy_usage": agy, "minimax": ["m@x.test"], "extra_claude_usage": extra, "extra_claude_refresh": refresh, "extra_claude": false, "later": 7 }), "{source}");
    }
}

#[test]
fn view_has_no_key_and_defaults_on() {
    let d = tempfile::tempdir().unwrap();
    let v = view(d.path());
    assert_eq!(v["grok"], true);
    assert_eq!(v["agy"], true);
    assert_eq!(v["agy_account"], Value::Null);
    assert_eq!(v["minimax"], json!([]));
}

fn extras_claude(email: &str) -> ReadWindows {
    ReadWindows::from([("claude", HashMap::from([(email.to_string(), vec![json!({ "name": "weekly", "left_pct": 40 })])]))])
}

#[test]
fn extra_claude_new_account_goes_first_and_is_marked() {
    let a = vec![json!({"accounts": [{"vendor": "claude", "email": "a@x.test", "current": true}]})];
    let got = with_reader_rows(a.clone(), &extras_claude("q@x.test"), "claude");
    assert_eq!(got.len(), 2, "原本那份留著當退路");
    let row = &got[0]["accounts"][1];
    assert_eq!((row["vendor"].as_str(), row["email"].as_str(), row["extra"].as_bool(), row["current"].as_bool()), (Some("claude"), Some("q@x.test"), Some(true), Some(false)));
    assert_eq!(got[1..], a[..]);
}

#[test]
fn _9536_別家帳號用同一個信箱_claude_額外帳號照樣列() {
    let got = with_reader_rows(vec![json!({ "accounts": [{ "vendor": "codex", "email": "q@x.test", "current": true }] })], &extras_claude("q@x.test"), "claude");
    let rows: Vec<_> = got[0]["accounts"].as_array().unwrap().iter().map(|r| (r["vendor"].as_str(), r["email"].as_str())).collect();
    assert_eq!(rows, [(Some("codex"), Some("q@x.test")), (Some("claude"), Some("q@x.test"))]);
}

#[test]
fn extra_claude_known_account_only_fills_missing_windows() {
    let has = json!({"vendor": "claude", "email": "a@x.test", "current": true, "windows": [{"name": "weekly", "left_pct": 90}]});
    let got = with_reader_rows(vec![json!({ "accounts": [has.clone()] })], &extras_claude("a@x.test"), "claude");
    assert_eq!(got, vec![json!({ "accounts": [has] })], "本機已有數字就不蓋");
    let none = json!({"vendor": "claude", "email": "a@x.test", "current": true});
    let got = with_reader_rows(vec![json!({ "accounts": [none] })], &extras_claude("a@x.test"), "claude");
    assert_eq!(got.len(), 1, "帳號庫裡有的不多加一列");
    assert_eq!(got[0]["accounts"][0]["windows"][0]["left_pct"], 40);
    assert!(got[0]["accounts"][0].get("extra").is_none());
}

#[test]
fn 重置時間_各種_iso_寫法都認得_換成_utc() {
    let z = |s: &str| iso_or_none(Some(s));
    let want = Some("2026-11-08T00:15:00Z".to_string());
    for s in [
        "2026-11-08T00:15:00Z",
        "2026-11-08T00:15:00.000Z",
        "2026-11-08T00:15:00+00:00",
        "2026-11-08T08:15:00+08:00",
        "2026-11-08T08:15:00+0800",
        "2026-11-08T08:15:00+08",
        "2026-11-07T19:15:00-05:00",
        "2026-11-08T00:15Z",
        "2026-11-08T00:15+00:00",
        "2026-11-08 00:15:00Z",
        "2026-11-08 08:15:00+08:00",
        "2026-11-08T00:15:00.123456789Z",
        "2026-11-08T00:15:00.123456789+00:00",
        " 2026-11-08T00:15:00Z ",
    ] {
        assert_eq!(z(s), want, "{s}");
    }
    // 跨日、跨年
    assert_eq!(z("2027-01-01T07:30:00+08:00").as_deref(), Some("2026-12-31T23:30:00Z"));
    // 不採用：沒有時區、壞的時區、壞的時間
    for s in ["2026-11-08T00:15:00", "2026-11-08", "2026-11-08T00:15:00+8", "2026-11-08T00:15:00+08:0", "2026-11-08T00:15:00+25:00", "2026-11-08T24:15:00Z", "2026-11-08T00:15:00.Z", "2026-11-08X00:15:00Z", "壞", ""] {
        assert_eq!(z(s), None, "{s}");
    }
}

#[test]
fn 重置時間認不得時_log_只記形狀不記原值() {
    assert_eq!(iso_shape("2026-11-08T00:15:00+08:00"), "dddd-dd-ddTdd:dd:dd+dd:dd");
    assert_eq!(iso_shape("Sun Nov 08 2026"), "aaa aaa dd dddd");
}

#[cfg(windows)]
#[test]
#[should_panic(expected = "非測試前綴")]
fn cred_layer_panics_on_real_prefix_in_tests() {
    let _ = cred::read("ASN/someone@x.test");
}

#[test]
fn 其他原因寫給使用者看的字不含細節_紀錄留原本的() {
    assert_eq!(plain_other("連線失敗"), "連線失敗");
    for raw in ["HTTP 503", "結束碼不是 0", "缺少額度欄位", "回傳失敗狀態"] {
        assert_eq!(plain_other(raw), "暫時讀不到額度，稍後會自動重試", "{raw}");
        assert_eq!(Failure::Other(raw.into()).text(), raw);
    }
}

#[test]
fn 每一家的登入失效說明都看得懂_不含細節() {
    for source in SOURCES {
        let login = Login { id: "x".into(), account: "工作".into(), mark: None, ready: true };
        let t = shown(source, &login, &Failure::Auth);
        assert!(t.contains("登入已過期"), "{t}");
        for bad in ["token", "Token", "401", "403", "HTTP", "\\", "/"] {
            assert!(!t.contains(bad), "{t} 不該含 {bad}");
        }
    }
}
