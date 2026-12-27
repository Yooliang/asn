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
    let mut gates = Gates::default();
    let lines = Mutex::new(vec![]);
    tick(d.path(), d.path(), &mut gates, &AgyEnv::default(), NOW, None, &|l| lines.lock().unwrap().push(l)).await;
    assert_eq!(gates.grok, Gate::default());
    assert_eq!(gates.agy, Gate::default());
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
fn grok_login_takes_newest_and_needs_key() {
    let two = br#"{"a":{"email":"Old@x.test","key":"k-old","create_time":"2026-01-01"},"b":{"email":"new@x.test","key":"k-new","create_time":"2026-06-01"}}"#;
    assert_eq!(grok_login(two), Some(("new@x.test".into(), "k-new".into())));
    assert_eq!(grok_login(br#"{"a":{"email":"a@x.test"}}"#), None);
    assert_eq!(grok_login(br#"{"a":{"email":"a@x.test","key":""}}"#), None);
    assert_eq!(grok_login(b"nope"), None);
}

#[test]
fn grok_used_becomes_left() {
    let w = parse_grok(&json!({"config": {"creditUsagePercent": 53, "currentPeriod": {"end": "2026-11-08T00:15:00.000Z"}}}), NOW);
    assert_eq!(w.len(), 1);
    assert_eq!((w[0]["name"].as_str(), w[0]["left_pct"].as_u64()), (Some("weekly"), Some(47)));
    assert_eq!(w[0]["resets_at"], "2026-11-08T00:15:00Z");
    assert_eq!(w[0]["read_at"], iso_secs(NOW));
}

#[test]
fn grok_missing_value_is_not_zero() {
    for v in [json!({"config": {"creditUsagePercent": null}}), json!({"config": {}}), json!({}), json!({"config": {"creditUsagePercent": "53"}}), json!({"config": {"creditUsagePercent": 130}})] {
        assert!(parse_grok(&v, NOW).is_empty(), "{v}");
    }
    let no_end = parse_grok(&json!({"config": {"creditUsagePercent": 10, "currentPeriod": {"end": "壞"}}}), NOW);
    assert_eq!(no_end[0]["resets_at"], Value::Null, "重置時間壞掉不猜");
}

fn minimax_ok() -> Value {
    json!({"base_resp": {"status_code": 0}, "model_remains": [
        {"model_name": "other", "current_interval_remaining_percent": 1},
        {"model_name": "general", "current_interval_remaining_percent": 80.4, "end_time": NOW + HOUR,
         "current_weekly_status": 1, "current_weekly_remaining_percent": 60, "weekly_end_time": NOW + 24 * HOUR}]})
}

#[test]
fn minimax_reads_general() {
    let w = parse_minimax(&minimax_ok(), NOW).unwrap();
    assert_eq!(w.iter().map(|x| (x["name"].as_str().unwrap(), x["left_pct"].as_u64().unwrap())).collect::<Vec<_>>(), [("five_hour", 80), ("weekly", 60)]);
    assert_eq!(w[0]["resets_at"], iso_secs(NOW + HOUR));
}

#[test]
fn minimax_http_200_failure_is_failure() {
    for v in [json!({"base_resp": {"status_code": 1004}}), json!({}), json!({"base_resp": {"status_code": 0}}), json!({"base_resp": {"status_code": 0}, "model_remains": []})] {
        assert!(parse_minimax(&v, NOW).is_err(), "{v}");
    }
}

#[test]
fn minimax_key_無效或不是方案的_key_講得出來_而且不再重試() {
    let said = |code: i64| parse_minimax(&json!({"base_resp": {"status_code": code, "status_msg": "不該出現的原文"}}), NOW).unwrap_err();
    for code in [1004, 2049] {
        assert_eq!(said(code), Failure::Auth, "{code}：HTTP 是 200，但 key 被拒");
    }
    assert_eq!(said(2057), Failure::WrongKey);
    for code in [1002, 2062, 1033] {
        assert_eq!(said(code), Failure::Other(format!("回傳失敗狀態 {code}")), "暫時的失敗照舊會再試");
        assert_eq!(said(code).user_text(Source::MiniMax), "暫時讀不到額度，稍後會自動重試");
    }
    assert_eq!(Failure::WrongKey.user_text(Source::MiniMax), "這把 key 查不到方案額度，請移除後改用訂閱方案的 key");
    for refused in [Failure::Auth, Failure::WrongKey] {
        let mut g = Gate::default();
        assert!(g.failure(&refused, NOW, None));
        assert!(!g.due(NOW + 365 * 24 * HOUR, None), "{refused:?}：換 key 之前不再打");
    }
}

#[tokio::test]
async fn minimax_兩個地區都試_一邊收了就算數() {
    async fn read(world: Result<u8, Failure>, china: Result<u8, Failure>) -> (Result<u8, Failure>, Vec<&'static str>) {
        let asked = std::cell::RefCell::new(vec![]);
        let got = first_region(&MINIMAX_URLS, |url| {
            asked.borrow_mut().push(url);
            let answer = if url.contains("minimax.io") { world.clone() } else { china.clone() };
            async move { answer }
        })
        .await;
        (got, asked.into_inner())
    }
    let down = Failure::Other("連線失敗".into());
    assert_eq!(read(Ok(1), Ok(2)).await, (Ok(1), vec![MINIMAX_URLS[0]]), "國際版收了就不把 key 送去中國版");
    assert_eq!(read(Err(Failure::Auth), Ok(2)).await.0, Ok(2), "中國版的 key");
    assert_eq!(read(Err(down.clone()), Ok(2)).await.0, Ok(2), "國際版連不上也要試中國版");
    assert_eq!(read(Err(Failure::Auth), Err(Failure::Auth)).await.0, Err(Failure::Auth), "兩邊都拒絕才算 key 無效");
    assert_eq!(read(Err(down.clone()), Err(Failure::Auth)).await.0, Err(down.clone()), "有一邊連不上就不能說 key 無效");
    assert_eq!(read(Err(Failure::Auth), Err(down.clone())).await.0, Err(down));
    assert_eq!(read(Err(Failure::WrongKey), Err(Failure::Auth)).await.0, Err(Failure::WrongKey));
}

#[test]
fn minimax_weekly_status_and_missing() {
    let mut v = minimax_ok();
    v["model_remains"][1]["current_weekly_status"] = json!(2);
    v["model_remains"][1]["current_weekly_remaining_percent"] = json!(0);
    let w = parse_minimax(&v, NOW).unwrap();
    assert_eq!(w[1]["left_pct"], 0, "status 2 是真的用完");
    v["model_remains"][1]["current_weekly_status"] = json!(3);
    assert_eq!(parse_minimax(&v, NOW).unwrap().len(), 1, "其他狀態不採用");
    v["model_remains"][1]["current_interval_remaining_percent"] = Value::Null;
    assert!(parse_minimax(&v, NOW).unwrap().is_empty(), "缺值不補 0");
}

const AGY_OK: &str = r#"{"status":"SUCCESS","command":{"data":{"groups":[
  {"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":0.1,"reset_time":"2030-01-01T00:00:00Z"}]},
  {"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.8,"reset_time":"2030-01-01T00:00:00Z"},
    {"window":"weekly","remaining_fraction":0.5,"reset_time":"2030-01-02T00:00:00Z"},{"window":"other","remaining_fraction":0.9}]}]}}}"#;

#[test]
fn agy_only_gemini_group_through_statusline_parser() {
    let line = agy_statusline(AGY_OK, "a@x.test").unwrap();
    let r = crate::gemini_quota::parse_statusline(&line, NOW).unwrap();
    assert_eq!(r.email, "a@x.test");
    assert_eq!((r.parsed.five_hour_pct, r.parsed.weekly_pct), (Some(80), Some(50)));
}

#[test]
fn agy_model_reply_is_not_quota() {
    for s in [
        r#"{"status":"SUCCESS","response":"您的額度還有 100%"}"#,
        r#"{"status":"FAILED","command":{"data":{"groups":[]}}}"#,
        r#"{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Other","buckets":[]}]}}}"#,
        "這不是 JSON",
    ] {
        assert_eq!(agy_statusline(s, "a@x.test"), None, "{s}");
    }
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
    s.grok.insert("g@x.test".into(), (w.clone(), NOW));
    s.minimax.insert("m@x.test".into(), (w, NOW));
    s
}

#[test]
fn store_drops_old_and_empty() {
    let s = with_windows();
    assert_eq!(s.grok_windows(NOW).len(), 1);
    assert_eq!(s.minimax_rows(NOW)[0]["vendor"], "minimax");
    assert!(s.grok_windows(NOW + KEEP_MS).is_empty(), "放太久不送");
    assert!(s.minimax_rows(NOW + KEEP_MS).is_empty());
    let mut empty = Store::default();
    empty.minimax.insert("m@x.test".into(), (vec![], NOW));
    assert!(empty.minimax_rows(NOW).is_empty(), "沒讀到就不送列");
}

#[test]
fn store_turned_off_stops_immediately() {
    let mut s = with_windows();
    s.retain(&Settings { grok_usage: false, ..Default::default() });
    assert!(s.grok_windows(NOW).is_empty() && s.minimax_rows(NOW).is_empty());
}

#[test]
fn report_rows_unchanged_when_nothing_read() {
    let a = vec![json!({"accounts": [{"vendor": "grok", "email": "g@x.test", "plan": "", "current": true}]})];
    assert_eq!(with_reader_rows(a.clone(), &ReaderExtras::default()), a);
}

#[test]
fn report_grok_windows_go_to_matching_row() {
    let a = vec![json!({"accounts": [{"vendor": "grok", "email": "g@x.test"}, {"vendor": "grok", "email": "h@x.test"}, {"vendor": "claude", "email": "g@x.test"}]})];
    let got = with_reader_rows(a, &ReaderExtras { grok: with_windows().grok_windows(NOW), ..Default::default() });
    assert_eq!(got.len(), 1, "只有 Grok 窗不多一份：舊後台本來就丟掉");
    let rows = got[0]["accounts"].as_array().unwrap();
    assert!(rows[0].get("windows").is_some());
    assert!(rows[1].get("windows").is_none() && rows[2].get("windows").is_none());
}

#[test]
fn report_minimax_goes_first_with_fallback() {
    let a = vec![json!({"accounts": [{"vendor": "claude", "email": "a@x.test", "current": true}]}), json!({"accounts": []})];
    let got = with_reader_rows(a.clone(), &ReaderExtras { minimax: with_windows().minimax_rows(NOW), ..Default::default() });
    assert_eq!(got.len(), 3);
    assert_eq!(got[0]["accounts"][1]["vendor"], "minimax");
    assert_eq!(got[1..], a[..], "舊後台退回後照原本的順序送");
}

#[test]
fn report_stays_within_twenty_rows() {
    let mut rows: Vec<Value> = (0..20).map(|i| json!({"vendor": "claude", "email": format!("u{i}@x.test"), "current": i == 19})).collect();
    rows[0]["vendor"] = json!("grok");
    let m = vec![json!({"vendor": "minimax"}), json!({"vendor": "minimax"})];
    let got = with_reader_rows(vec![json!({ "accounts": rows })], &ReaderExtras { minimax: m, ..Default::default() });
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
fn key_format_checked() {
    assert_eq!(clean_key(" k "), Some("k"));
    assert_eq!(clean_key(""), None);
    assert_eq!(clean_key("   "), None);
    assert_eq!(clean_key("a\nb"), None);
    assert_eq!(clean_key(&"x".repeat(513)), None);
}

#[test]
fn view_has_no_key_and_defaults_on() {
    let d = tempfile::tempdir().unwrap();
    let v = view_with(d.path(), true, |_| panic!("沒有帳號不用查 key"));
    assert_eq!(v["grok"], true);
    assert_eq!(v["agy"], true);
    assert_eq!(v["agy_account"], Value::Null);
    assert_eq!(v["minimax"], json!([]));
    write_settings(d.path(), r#"{"minimax":["m@x.test"]}"#);
    let v = view_with(d.path(), true, |e| e == "m@x.test");
    assert_eq!(v["minimax"], json!([{ "email": "m@x.test", "has_key": true }]));
    assert!(!std::fs::read_to_string(settings_path(d.path())).unwrap().contains("key"));
}

#[test]
fn failure_shown_then_cleared() {
    let who = "minimax:failure-test@x.test";
    set_failure(who, Some("連線失敗".into()));
    let d = tempfile::tempdir().unwrap();
    write_settings(d.path(), r#"{"minimax":["failure-test@x.test"]}"#);
    assert_eq!(view_with(d.path(), true, |_| true)["status"]["minimax"]["failure-test@x.test"], "連線失敗");
    set_failure(who, None);
    assert_eq!(view_with(d.path(), true, |_| true)["status"]["minimax"].get("failure-test@x.test"), None);
}

#[cfg(windows)]
#[test]
fn minimax_add_and_remove_keep_key_out_of_files() {
    let d = tempfile::tempdir().unwrap();
    let email = format!("t{}@quota-test.invalid", std::process::id());
    add_minimax(d.path(), &email, "test-value").unwrap();
    assert_eq!(minimax_key(&email).as_deref(), Some("test-value"));
    assert!(!std::fs::read_to_string(settings_path(d.path())).unwrap().contains("test-value"));
    assert!(!view(d.path()).to_string().contains("test-value"));
    remove_minimax(d.path(), &email).unwrap();
    assert_eq!(minimax_key(&email), None);
    assert!(load_settings(d.path()).minimax.is_empty());
}

#[test]
fn minimax_limit_and_bad_input() {
    let d = tempfile::tempdir().unwrap();
    write_settings(d.path(), r#"{"minimax":["a@x.test","b@x.test"]}"#);
    assert!(add_minimax(d.path(), "c@x.test", "k").is_err(), "滿了");
    assert!(add_minimax(d.path(), "壞", "k").is_err());
    assert!(add_minimax(d.path(), "a@x.test", "").is_err());
    assert_eq!(load_settings(d.path()).minimax.len(), 2);
}

fn extras_claude(email: &str) -> ReaderExtras {
    ReaderExtras { extra_claude: HashMap::from([(email.to_string(), vec![json!({ "name": "weekly", "left_pct": 40 })])]), ..Default::default() }
}

#[test]
fn extra_claude_new_account_goes_first_and_is_marked() {
    let a = vec![json!({"accounts": [{"vendor": "claude", "email": "a@x.test", "current": true}]})];
    let got = with_reader_rows(a.clone(), &extras_claude("q@x.test"));
    assert_eq!(got.len(), 2, "原本那份留著當退路");
    let row = &got[0]["accounts"][1];
    assert_eq!((row["vendor"].as_str(), row["email"].as_str(), row["extra"].as_bool(), row["current"].as_bool()), (Some("claude"), Some("q@x.test"), Some(true), Some(false)));
    assert_eq!(got[1..], a[..]);
}

#[test]
fn extra_claude_known_account_only_fills_missing_windows() {
    let has = json!({"vendor": "claude", "email": "a@x.test", "current": true, "windows": [{"name": "weekly", "left_pct": 90}]});
    let got = with_reader_rows(vec![json!({ "accounts": [has.clone()] })], &extras_claude("a@x.test"));
    assert_eq!(got, vec![json!({ "accounts": [has] })], "本機已有數字就不蓋");
    let none = json!({"vendor": "claude", "email": "a@x.test", "current": true});
    let got = with_reader_rows(vec![json!({ "accounts": [none] })], &extras_claude("a@x.test"));
    assert_eq!(got.len(), 1, "帳號庫裡有的不多加一列");
    assert_eq!(got[0]["accounts"][0]["windows"][0]["left_pct"], 40);
    assert!(got[0]["accounts"][0].get("extra").is_none());
}

#[test]
fn extra_claude_refresh_needs_read_on() {
    let d = tempfile::tempdir().unwrap();
    set_source(d.path(), "extra_claude", false).unwrap();
    assert!(set_source(d.path(), "extra_claude_refresh", true).is_err());
    assert!(!load_settings(d.path()).extra_claude_refresh);
    set_source(d.path(), "extra_claude", true).unwrap();
    set_source(d.path(), "extra_claude_refresh", true).unwrap();
    assert!(load_settings(d.path()).extra_claude_refresh);
    set_source(d.path(), "extra_claude", false).unwrap();
    assert!(!load_settings(d.path()).extra_claude_refresh, "關讀取就連換新一起關");
    write_settings(d.path(), r#"{"extra_claude_usage":false,"extra_claude_refresh":true}"#);
    assert!(!load_settings(d.path()).extra_claude_refresh, "手改檔案也不能只開換新");
}

#[test]
fn extra_claude_default_on_refresh_off_in_view() {
    let d = tempfile::tempdir().unwrap();
    let v = view_with(d.path(), true, |_| true);
    assert_eq!((v["extra_claude"].as_bool(), v["extra_claude_refresh"].as_bool()), (Some(true), Some(false)));
    assert_eq!(v["extra_claude_dirs"], json!([]));
}

#[test]
fn 登入失效時畫面文字各家一句_不含細節_log_文字不變() {
    let a = Failure::Auth;
    assert_eq!(a.user_text(Source::Grok), "Grok 登入已過期，請在這台開一次 Grok 或重新登入");
    assert_eq!(a.user_text(Source::Gemini), "Gemini 登入已過期，請在這台開一次 agy 或重新登入");
    assert_eq!(a.user_text(Source::MiniMax), "MiniMax 不接受這把 key，請移除後重新加入");
    assert_eq!(a.user_text(Source::ClaudeExtra("工作")), "Claude（工作）登入已過期，請重新登入這個帳號");
    for who in [Source::Grok, Source::Gemini, Source::MiniMax, Source::ClaudeExtra("工作")] {
        let t = a.user_text(who);
        for bad in ["token", "Token", "401", "403", "HTTP", "\\", "/"] {
            assert!(!t.contains(bad), "{t} 不該含 {bad}");
        }
    }
    assert_eq!(a.text(), "登入失效，要重新登入", "log 用的文字不變");
}

#[test]
fn 其他原因畫面文字照舊_額外帳號前面帶名字() {
    let o = Failure::Other("連線失敗".into());
    assert_eq!(o.user_text(Source::Grok), "連線失敗");
    assert_eq!(o.user_text(Source::Gemini), "連線失敗");
    assert_eq!(o.user_text(Source::MiniMax), "連線失敗");
    assert_eq!(o.user_text(Source::ClaudeExtra("工作")), "Claude（工作）：連線失敗");
    assert_eq!(o.text(), "連線失敗");
}

#[test]
fn 其他原因含狀態碼或內部細節時畫面換成通用句_log_照舊() {
    for raw in ["HTTP 503", "結束碼不是 0", "缺少額度欄位", "回傳失敗狀態"] {
        let f = Failure::Other(raw.into());
        assert_eq!(f.user_text(Source::Grok), "暫時讀不到額度，稍後會自動重試", "{raw}");
        assert_eq!(f.user_text(Source::ClaudeExtra("工作")), "Claude（工作）：暫時讀不到額度，稍後會自動重試", "{raw}");
        assert_eq!(f.text(), raw, "log 保留原內容");
    }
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
    let bad = json!({"config": {"creditUsagePercent": 10, "currentPeriod": {"end": "1762560900"}}});
    assert_eq!(grok_reset_shape(&bad).as_deref(), Some("dddddddddd"));
    let ok = json!({"config": {"creditUsagePercent": 10, "currentPeriod": {"end": "2026-11-08T08:15:00+08:00"}}});
    assert_eq!(grok_reset_shape(&ok), None);
    assert_eq!(parse_grok(&ok, NOW)[0]["resets_at"], "2026-11-08T00:15:00Z", "Grok 帶時區偏移也有重置時間");
    assert_eq!(grok_reset_shape(&json!({"config": {}})), None, "沒有這欄不算格式錯");
}

#[cfg(windows)]
#[test]
fn tests_never_reach_real_credential_store() {
    // 正式前綴與測試前綴不同，測試版的目標名稱一定是測試前綴
    assert_ne!(CRED_PREFIX, CRED_TEST_PREFIX);
    assert!(!CRED_TEST_PREFIX.starts_with("ASN/") && CRED_TEST_PREFIX.starts_with("ASN-TEST/"));
    assert!(cred_target("a@x.test").starts_with(CRED_TEST_PREFIX));
    // 走正式的寫入、刪除路徑，確認實際落在假後端、名稱是測試前綴
    let d = tempfile::tempdir().unwrap();
    add_minimax(d.path(), "guard@x.test", "test-value").unwrap();
    let keys: Vec<String> = cred::fake::STORE.with(|m| m.borrow().keys().cloned().collect());
    assert_eq!(keys, vec![format!("{CRED_TEST_PREFIX}guard@x.test")]);
    remove_minimax(d.path(), "guard@x.test").unwrap();
    assert!(cred::fake::STORE.with(|m| m.borrow().is_empty()));
}

#[cfg(windows)]
#[test]
#[should_panic(expected = "非測試前綴")]
fn cred_layer_panics_on_real_prefix_in_tests() {
    let _ = cred::read(&format!("{CRED_PREFIX}someone@x.test"));
}
