use super::*;
use serde_json::json;

const T0: u64 = 1_800_000_000_000; // 開窗時間（毫秒）

fn iso(ms: u64) -> String {
    crate::quota_core::iso_secs(ms as i64).replace('Z', &format!(".{:03}Z", ms % 1000))
}
fn boundary(ms: u64) -> String {
    json!({ "type": "system", "subtype": "compact_boundary", "timestamp": iso(ms), "content": "Conversation compacted" }).to_string()
}
/// 讀不到用量的視窗（沒有狀態檔）：走「壓縮完才叫」，已壓縮次數 ≥ N 才觸發（用量與輪數的規則見 tests_rounds.rs）
fn win(sid: &str, name: &str, count: u32) -> Win {
    Win { sid: sid.into(), name: name.into(), count, custom_config: false, context: None, last_compact_ms: 0, own_quota: None }
}
fn ok_quota() -> Quota {
    Quota::Known { five: 62.0, week: 55.0 }
}
fn run(t: &mut Tracker, wins: &[Win], enabled: bool, n: u32, q: &Quota, manual: &[String]) -> Vec<Act> {
    t.step(&Input { wins, enabled, n, quota_used_pct: 80, quota: q, manual, now: T0 })
}
pub(super) fn handovers(a: &[Act]) -> usize {
    a.iter().filter(|x| matches!(x, Act::Handover { .. })).count()
}

// ---------- 數 compact_boundary ----------

#[test]
fn 只數系統類的壓縮標記_其他行不算() {
    let lines = [
        boundary(T0 + 1000),
        json!({ "type": "user", "message": "compact_boundary 這句話只是聊天內容", "timestamp": iso(T0 + 2000) }).to_string(),
        json!({ "type": "system", "subtype": "other", "timestamp": iso(T0 + 3000) }).to_string(),
        json!({ "type": "assistant", "subtype": "compact_boundary", "timestamp": iso(T0 + 4000) }).to_string(),
        "不是 json compact_boundary".to_string(),
        boundary(T0 + 5000),
    ];
    assert_eq!(lines.iter().filter(|l| is_compact_line(l, T0)).count(), 2);
}

#[test]
fn 只算開窗之後_舊的壓縮和讀不出時間的都不算() {
    assert!(!is_compact_line(&boundary(T0 - 1), T0), "開窗前的壓縮不算");
    assert!(is_compact_line(&boundary(T0), T0));
    let no_ts = json!({ "type": "system", "subtype": "compact_boundary" }).to_string();
    assert!(!is_compact_line(&no_ts, T0), "沒有時間戳＝沒有證據是開窗後");
    let bad_ts = json!({ "type": "system", "subtype": "compact_boundary", "timestamp": "昨天" }).to_string();
    assert!(!is_compact_line(&bad_ts, T0));
}

#[test]
fn 對話紀錄檔只讀新增的部分_寫到一半的行下次再算() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("s.jsonl");
    std::fs::write(&p, format!("{}\n{}\n", boundary(T0 - 5000), boundary(T0 + 10))).unwrap();
    let mut pr = Progress::new(p.clone());
    assert_eq!(pr.advance(T0).unwrap(), 1);
    // 再寫一行，但沒有換行（寫到一半）
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().append(true).open(&p).unwrap();
    write!(f, "{}", boundary(T0 + 20)).unwrap();
    assert_eq!(pr.advance(T0).unwrap(), 1, "沒換行的行先不算");
    writeln!(f).unwrap();
    assert_eq!(pr.advance(T0).unwrap(), 2);
    assert_eq!(pr.last_ms, T0 + 20, "最近一筆壓縮標記的時間：用量讀數要比它新才算數");
    assert_eq!(pr.advance(T0).unwrap(), 2, "沒新增就不重複算");
    // 檔案被換成更短的：從頭數
    std::fs::write(&p, format!("{}\n", boundary(T0 + 30))).unwrap();
    assert_eq!(pr.advance(T0).unwrap(), 1);
    assert_eq!(pr.last_ms, T0 + 30, "換檔重數，時間跟著重算");
}

#[test]
fn 新視窗是新的對話紀錄檔_次數從零算() {
    let d = tempfile::tempdir().unwrap();
    let old = d.path().join("old.jsonl");
    let new = d.path().join("new.jsonl");
    std::fs::write(&old, format!("{0}\n{0}\n{0}\n", boundary(T0 + 10))).unwrap();
    std::fs::write(&new, "{\"type\":\"user\"}\n").unwrap();
    assert_eq!(Progress::new(old).advance(T0).unwrap(), 3);
    assert_eq!(Progress::new(new).advance(T0 + 100).unwrap(), 0);
}

// ---------- 設定 ----------

#[test]
fn 次數夾在二到十_缺值是三() {
    assert_eq!(clamp_n(None), 3);
    assert_eq!(clamp_n(Some(1)), 2);
    assert_eq!(clamp_n(Some(2)), 2);
    assert_eq!(clamp_n(Some(10)), 10);
    assert_eq!(clamp_n(Some(99)), 10);
    assert_eq!(clamp_n(Some(-5)), 2);
}

// ---------- 額度 ----------

fn view(status: &str, five: f64, week: f64, read_ms: i64) -> Value {
    json!({ "email": "a@x.test", "status": status, "read_at": crate::quota_core::iso_secs(read_ms), "windows": [
        { "name": "five_hour", "left_pct": five }, { "name": "weekly", "left_pct": week } ] })
}
const NOW: i64 = 1_800_000_000_000;

#[test]
fn 額度讀數的各種不確定都回_unknown() {
    assert_eq!(quota_from_view(&view("ok", 62.0, 55.0, NOW), false, NOW), Quota::Known { five: 62.0, week: 55.0 });
    assert_eq!(quota_from_view(&view("unavailable", 62.0, 55.0, NOW), false, NOW), Quota::Unknown, "讀取失敗");
    assert_eq!(quota_from_view(&view("login_expired", 62.0, 55.0, NOW), false, NOW), Quota::Unknown);
    assert_eq!(quota_from_view(&view("ok", 62.0, 55.0, NOW - 31 * 60_000), false, NOW), Quota::Unknown, "讀數太舊");
    let only_five = json!({ "status": "ok", "read_at": crate::quota_core::iso_secs(NOW), "windows": [{ "name": "five_hour", "left_pct": 62.0 }] });
    assert_eq!(quota_from_view(&only_five, false, NOW), Quota::Unknown, "缺每週");
    assert_eq!(quota_from_view(&json!({ "status": "none", "windows": [] }), false, NOW), Quota::Unknown);
}

#[test]
fn 有設自訂設定資料夾一律當讀不到() {
    assert_eq!(quota_from_view(&view("ok", 90.0, 90.0, NOW), true, NOW), Quota::Unknown);
}

#[test]
fn 門檻照設定_用到八十以前兩個窗都要剩二十以上() {
    assert_eq!(judge(true, &Quota::Known { five: 20.0, week: 20.0 }, 80), Ok(Some(20)));
    assert_eq!(judge(true, &Quota::Known { five: 19.9, week: 80.0 }, 80), Err(Why::Quota { which: "5 小時", pct: 19, limit: 80 }));
    assert_eq!(judge(true, &Quota::Known { five: 80.0, week: 8.0 }, 80), Err(Why::Quota { which: "每週", pct: 8, limit: 80 }));
    assert_eq!(judge(true, &Quota::Unknown, 80), Err(Why::Unknown));
    assert_eq!(judge(false, &ok_quota(), 80), Err(Why::Off), "設定沒勾就只提醒，不看額度");
}

#[test]
fn _3915_額度門檻改值後行為跟著變_用到九十八以前仍自動交接() {
    assert_eq!(judge(true, &Quota::Known { five: 5.0, week: 5.0 }, 98), Ok(Some(5)), "剩 5%：用到 95%，98% 以前照常自動交接");
    assert_eq!(judge(true, &Quota::Known { five: 5.0, week: 5.0 }, 80), Err(Why::Quota { which: "5 小時", pct: 5, limit: 80 }), "同一個剩餘量，門檻 80% 就只提醒");
    assert_eq!(judge(true, &Quota::Known { five: 2.0, week: 2.0 }, 98), Ok(Some(2)), "剛好用到 98% 仍自動交接");
    assert_eq!(judge(true, &Quota::Known { five: 1.9, week: 50.0 }, 98), Err(Why::Quota { which: "5 小時", pct: 1, limit: 98 }), "用到超過 98% 只提醒");
    assert_eq!(judge(true, &Quota::WeeklyOnly { week: 5.0 }, 98), Ok(None), "只有每週窗也照設定");
    assert_eq!(clamp_quota_used(None), 98, "沒存過＝擁有者要的 98%");
    assert_eq!(clamp_quota_used(Some(100)), 99);
    assert_eq!(clamp_quota_used(Some(10)), 50);
}

#[test]
fn 自訂設定資料夾的判斷_任何一個來源看得到就算() {
    assert!(!window_custom_config(false, &["claude.exe -n 小悠".into()], None));
    assert!(window_custom_config(true, &[], None), "ASN 自己的環境有設");
    assert!(window_custom_config(false, &["cmd /c set CLAUDE_CONFIG_DIR=D:\\c&& claude".into()], None), "外殼命令列有寫");
    assert!(window_custom_config(false, &[], Some(b"PATH=x\0CLAUDE_CONFIG_DIR=/home/a/.c\0")), "Linux 視窗自己的環境");
    assert!(!window_custom_config(false, &[], Some(b"PATH=x\0CLAUDE_CONFIG_DIR=\0")), "設成空的等於沒設");
    assert!(!window_custom_config(false, &[], Some(b"PATH=x\0MY_CLAUDE_CONFIG_DIR=/a\0")), "只認完整名字");
}

// ---------- 守門：額度讀不到卻照樣自動交接 ----------

#[test]
fn 守門_視窗用自訂設定資料夾_額度再夠也只提醒() {
    let mut t = Tracker::default();
    let mut w = win("s1", "小悠", 3);
    w.custom_config = true;
    let a = run(&mut t, &[w, win("s2", "西川", 3)], true, 3, &ok_quota(), &[]);
    assert_eq!(handovers(&a), 1, "沒設自訂資料夾的視窗照常自動交接");
    assert!(matches!(&a[0], Act::Mail { sid, kind: MailKind::Remind(Why::Unknown), .. } if sid == "s1"), "{a:?}");
}

#[test]
fn 守門_額度讀不到絕不自動交接_只提醒一次() {
    let mut t = Tracker::default();
    let w = [win("s1", "調查員", 4)];
    let a = run(&mut t, &w, true, 3, &Quota::Unknown, &[]);
    assert_eq!(handovers(&a), 0, "讀不到額度不能自動交接");
    assert_eq!(a, vec![Act::Mail { sid: "s1".into(), name: "調查員".into(), count: 4, kind: MailKind::Remind(Why::Unknown), n: 3 }, Act::Hold { sid: "s1".into(), name: "調查員".into(), count: 4, why: Why::Unknown }]);
    let a2 = run(&mut t, &w, true, 3, &Quota::Unknown, &[]);
    assert!(a2.is_empty(), "同一個視窗不重複寄信");
    assert_eq!(t.view()["s1"].state, "remind");
}

#[test]
fn 守門_額度不夠和設定沒勾都不自動交接() {
    let mut t = Tracker::default();
    let w = [win("s1", "a", 3), win("s2", "b", 3)];
    let low = Quota::Known { five: 8.0, week: 90.0 };
    let a = run(&mut t, &w[..1], true, 3, &low, &[]);
    assert_eq!(handovers(&a), 0);
    let a = run(&mut t, &w[1..], false, 3, &ok_quota(), &[]);
    assert_eq!(handovers(&a), 0);
}

#[test]
fn 額度恢復後才自動交接() {
    let mut t = Tracker::default();
    let w = [win("s1", "a", 3)];
    assert_eq!(run(&mut t, &w, true, 3, &Quota::Unknown, &[]).iter().filter(|a| matches!(a, Act::Mail { .. })).count(), 1);
    let a = run(&mut t, &w, true, 3, &ok_quota(), &[]);
    assert_eq!(handovers(&a), 1, "恢復後自動交接");
    assert_eq!(t.view()["s1"].state, "handing");
}

#[test]
fn 還沒到次數什麼都不做() {
    let mut t = Tracker::default();
    assert!(run(&mut t, &[win("s1", "a", 2)], true, 3, &ok_quota(), &[]).is_empty());
    assert_eq!(t.view()["s1"].state, "count");
}

// ---------- 守門：次數沒歸零重複觸發 ----------

#[test]
fn 守門_交接後不重複觸發_舊視窗閃回來和新視窗從零都不會再觸發() {
    let mut t = Tracker::default();
    let old = [win("old", "小悠", 3)];
    assert_eq!(handovers(&run(&mut t, &old, true, 3, &ok_quota(), &[])), 1);
    // 交接進行中，下一輪舊視窗仍在、次數仍是 3：不能再觸發
    assert_eq!(handovers(&run(&mut t, &old, true, 3, &ok_quota(), &[])), 0, "交接中不重複觸發");
    // 交接成功：寄「已自動交接」信
    let m = t.finish("old", true, T0).unwrap();
    assert!(matches!(m, Act::Mail { kind: MailKind::Auto { pct5: Some(62) }, n: 3, .. }), "信裡帶設定的次數，不是實際壓縮的次數：{m:?}");
    // 新視窗同名、新 session、次數 0：不觸發；名單閃一下舊視窗又出現：也不觸發
    let both = [win("old", "小悠", 3), win("new", "小悠", 0)];
    assert!(run(&mut t, &both, true, 3, &ok_quota(), &[]).is_empty(), "已交接過的 session 不再觸發；新視窗次數 0 不觸發");
    assert!(run(&mut t, &[win("new", "小悠", 0)], true, 3, &ok_quota(), &[]).is_empty());
    assert!(run(&mut t, &both, true, 3, &ok_quota(), &[]).is_empty(), "舊視窗之後又出現也不觸發");
}

#[test]
fn 守門_狀態用_session_當鍵_同名新視窗不繼承舊視窗的請交接() {
    let mut t = Tracker::default();
    run(&mut t, &[win("old", "小悠", 3)], true, 3, &Quota::Unknown, &[]);
    run(&mut t, &[win("new", "小悠", 0)], true, 3, &Quota::Unknown, &[]);
    assert_eq!(t.view()["new"].state, "count", "新視窗從 0 次算起，不繼承舊視窗的請交接");
    let a = run(&mut t, &[win("new", "小悠", 3)], true, 3, &Quota::Unknown, &[]);
    assert_eq!(a.iter().filter(|x| matches!(x, Act::Mail { .. })).count(), 1, "新視窗自己壓縮到 N 次，照樣會提醒一次");
}

#[test]
fn 自動交接失敗_同一輪不重試_畫面請交接並寄一次信_人按交接隨時可以再來() {
    // 失敗後下一輪什麼時候再叫見 tests_retry.rs；這裡只釘「失敗當下」與手動
    let mut t = Tracker::default();
    let w = [win("s1", "a", 3)];
    run(&mut t, &w, true, 3, &ok_quota(), &[]);
    let m = t.finish("s1", false, T0).unwrap();
    assert!(matches!(m, Act::Mail { kind: MailKind::FailedRetry, .. }), "{m:?}");
    assert_eq!(handovers(&run(&mut t, &w, true, 3, &ok_quota(), &[])), 0, "同樣的次數、同一刻，不會馬上又試");
    assert_eq!(t.view()["s1"].state, "remind");
    // 但人按「交接」可以再來，而且不寄信
    let man = ["s1".to_string()];
    let a = run(&mut t, &w, true, 3, &ok_quota(), &man);
    assert_eq!(a, vec![Act::Handover { sid: "s1".into(), name: "a".into(), count: 3, auto: false, pct5: None, ctx_pct: None }]);
    assert_eq!(t.finish("s1", true, T0), None, "手動交接不寄信");
}

#[test]
fn 手動交接不查額度也不管設定() {
    let mut t = Tracker::default();
    let man = ["s1".to_string()];
    let a = run(&mut t, &[win("s1", "a", 4)], false, 3, &Quota::Unknown, &man);
    assert_eq!(handovers(&a), 1);
    assert!(!a.iter().any(|x| matches!(x, Act::Mail { .. })));
}

/// 名字根治 S5：手動交接認對話編號。同名的兩個視窗，按了哪個就只交接哪個；名字一樣但編號沒被按的不動
#[test]
fn 手動交接認對話編號_同名的兩個視窗只交接按的那一個() {
    let mut t = Tracker::default();
    let wins = [win("s1", "同名", 1), win("s2", "同名", 1)];
    let a = run(&mut t, &wins, false, 3, &Quota::Unknown, &["s2".to_string()]);
    assert_eq!(a, vec![Act::Handover { sid: "s2".into(), name: "同名".into(), count: 1, auto: false, pct5: None, ctx_pct: None }]);
    assert_eq!(t.view()["s1"].state, "count", "同名但沒被按的那個不動");
    // 拿名字當編號送進來也對不上任何視窗（不拿名字猜）
    let mut t = Tracker::default();
    assert_eq!(handovers(&run(&mut t, &wins, false, 3, &Quota::Unknown, &["同名".to_string()])), 0);
}

#[test]
fn 信的欄位對得上後台() {
    assert_eq!(mail_fields(&MailKind::Auto { pct5: Some(62) }), ("auto", None, Some(62)));
    assert_eq!(mail_fields(&MailKind::Remind(Why::Quota { which: "每週", pct: 8, limit: 80 })), ("remind_quota", Some("每週"), Some(8)));
    assert_eq!(mail_fields(&MailKind::Remind(Why::Unknown)).0, "remind_unknown");
    assert_eq!(mail_fields(&MailKind::Remind(Why::Off)).0, "remind_off");
    assert_eq!(mail_fields(&MailKind::Remind(Why::Failed)).0, "remind_failed", "舊橋寄的種類，後台仍認得");
    assert_eq!(mail_fields(&MailKind::FailedRetry), ("remind_failed_retry", None, None));
}

#[test]
fn 一輪最多自動交接一個視窗_其餘達標的留到下一輪() {
    let mut t = Tracker::default();
    let wins = [win("s1", "小悠", 3), win("s2", "西川", 4)];
    let a = run(&mut t, &wins, true, 3, &ok_quota(), &[]);
    assert_eq!(handovers(&a), 1, "兩個都達標，只交接第一個：{a:?}");
    assert!(matches!(&a[0], Act::Handover { sid, auto: true, .. } if sid == "s1"), "{a:?}");
    assert_eq!(t.view()["s2"].state, "count", "沒輪到的不能標成交接中");
    // 下一輪：第一個還在交接中，輪到第二個
    let a = run(&mut t, &wins, true, 3, &ok_quota(), &[]);
    assert_eq!(handovers(&a), 1, "{a:?}");
    assert!(matches!(&a[0], Act::Handover { sid, .. } if sid == "s2"), "{a:?}");
    // 只寄提醒的路不受上限影響：額度讀不到時兩個都各寄一封
    let mut t = Tracker::default();
    let a = run(&mut t, &wins, true, 3, &Quota::Unknown, &[]);
    assert_eq!((handovers(&a), a.iter().filter(|x| matches!(x, Act::Mail { .. })).count()), (0, 2), "{a:?}");
}

// ---------- #2409 第 2 步：額度資料沒有 5 小時窗，只看每週 ----------

/// 只有每週窗的額度讀數（five_hour 是 null 的帳號）：整份 read_at 與每週窗自己的 read_at 都是 `read_ms`（同一次讀到）
fn weekly_only_view(week: f64, read_ms: i64) -> Value {
    let t = crate::quota_core::iso_secs(read_ms);
    json!({ "email": "a@x.test", "status": "ok", "read_at": t, "windows": [{ "name": "weekly", "left_pct": week, "read_at": t }] })
}

#[test]
fn 只有每週窗且資料夠新_壓縮三次就自動交接_不寄讀不到的信() {
    let v = weekly_only_view(55.0, NOW - 60_000);
    let (q, why) = quota_with_reason(&v, None, None, NOW);
    assert_eq!(q, Quota::WeeklyOnly { week: 55.0 });
    assert_eq!(why.as_deref(), Some("no_five_hour_window_weekly_only"));
    let mut t = Tracker::default();
    let a = run(&mut t, &[win("s1", "a", 3)], true, 3, &q, &[]);
    assert_eq!(a, vec![Act::Handover { sid: "s1".into(), name: "a".into(), count: 3, auto: true, pct5: None, ctx_pct: None }], "{a:?}");
    assert!(!a.iter().any(|x| matches!(x, Act::Mail { .. })), "不能寄讀不到的信");
    // 門檻跟原本一樣：每週剩 20% 以上才自動交接，不夠就是額度不夠的提醒（不是讀不到）
    assert_eq!(judge(true, &Quota::WeeklyOnly { week: 20.0 }, 80), Ok(None));
    assert_eq!(judge(true, &Quota::WeeklyOnly { week: 19.9 }, 80), Err(Why::Quota { which: "每週", pct: 19, limit: 80 }));
    assert_eq!(judge(false, &q, 80), Err(Why::Off), "設定沒勾就只提醒");
    // 交接成功後寄「已自動交接」信，沒有 5 小時剩餘就不帶
    assert!(matches!(t.finish("s1", true, T0), Some(Act::Mail { kind: MailKind::Auto { pct5: None }, .. })));
}

#[test]
fn 只有每週窗但資料過期_照樣讀不到() {
    let v = weekly_only_view(55.0, NOW - 31 * 60_000);
    assert_eq!(quota_with_reason(&v, None, None, NOW), (Quota::Unknown, Some("stale:31m".to_string())));
    let mut t = Tracker::default();
    let a = run(&mut t, &[win("s1", "a", 3)], true, 3, &quota_from_view(&v, false, NOW), &[]);
    assert!(matches!(&a[0], Act::Mail { kind: MailKind::Remind(Why::Unknown), .. }), "{a:?}");
    assert_eq!(handovers(&a), 0);
    // 沒有讀取時間也一樣
    let mut no_time = weekly_only_view(55.0, NOW);
    no_time.as_object_mut().unwrap().remove("read_at");
    assert_eq!(quota_with_reason(&no_time, None, None, NOW).0, Quota::Unknown);
}

#[test]
fn 只有每週窗但不是同一次讀到_或五小時窗在清單裡_不走只看每週() {
    // 每週窗自己的讀取時間比整份舊（不是同一次讀到）
    let mut v = weekly_only_view(55.0, NOW);
    v["windows"][0]["read_at"] = json!(crate::quota_core::iso_secs(NOW - 10 * 60_000));
    assert_eq!(quota_with_reason(&v, None, None, NOW), (Quota::Unknown, Some("missing_window:five_hour".to_string())));
    // 每週窗沒有自己的讀取時間
    let mut v = weekly_only_view(55.0, NOW);
    v["windows"][0].as_object_mut().unwrap().remove("read_at");
    assert_eq!(quota_with_reason(&v, None, None, NOW).0, Quota::Unknown);
    // 清單裡有 five_hour 這個窗、但數字讀不出來：不是「沒有這個窗」
    let mut v = weekly_only_view(55.0, NOW);
    v["windows"].as_array_mut().unwrap().push(json!({ "name": "five_hour", "left_pct": "abc", "read_at": crate::quota_core::iso_secs(NOW) }));
    assert_eq!(quota_with_reason(&v, None, None, NOW), (Quota::Unknown, Some("missing_window:five_hour".to_string())));
    // 自訂設定資料夾照樣優先當讀不到
    assert_eq!(quota_with_reason(&weekly_only_view(55.0, NOW), Some("custom_config_dir"), None, NOW).0, Quota::Unknown);
}

// ---------- #2409 第 1 步：讀不到額度的原因代碼（只記代碼，判斷不變） ----------

fn why(v: &Value, custom: Option<&str>, view_why: Option<&str>, now: i64) -> String {
    quota_with_reason(v, custom, view_why, now).1.unwrap_or_default()
}

#[test]
fn 原因代碼_每一種讀不到各有自己的代碼() {
    assert_eq!(why(&view("ok", 90.0, 90.0, NOW), Some("custom_config_dir:asn_env"), None, NOW), "custom_config_dir:asn_env");
    assert_eq!(why(&view("unavailable", 62.0, 55.0, NOW), None, None, NOW), "view_not_ok");
    assert_eq!(why(&view("login_expired", 62.0, 55.0, NOW), None, None, NOW), "view_not_ok");
    // 讀數屬於別的帳號／還沒讀過／沒登入：由 state_view_why 給代碼，狀態不是 ok 時採用
    let none = json!({ "status": "none", "windows": [] });
    assert_eq!(why(&none, None, Some("account_mismatch"), NOW), "account_mismatch");
    assert_eq!(why(&none, None, Some("never_read"), NOW), "never_read");
    assert_eq!(why(&none, None, Some("no_login"), NOW), "no_login");
    assert_eq!(why(&none, None, None, NOW), "view_not_ok", "沒給代碼時退回通用的");
    assert_eq!(why(&view("ok", 62.0, 55.0, NOW - 31 * 60_000), None, None, NOW), "stale:31m");
    let no_time = json!({ "status": "ok", "windows": [] });
    assert_eq!(why(&no_time, None, None, NOW), "stale");
    let t = crate::quota_core::iso_secs(NOW);
    let only_five = json!({ "status": "ok", "read_at": t, "windows": [{ "name": "five_hour", "left_pct": 62.0 }] });
    assert_eq!(why(&only_five, None, None, NOW), "missing_window:weekly");
    let only_week = json!({ "status": "ok", "read_at": t, "windows": [{ "name": "weekly", "left_pct": 62.0 }] });
    assert_eq!(why(&only_week, None, None, NOW), "missing_window:five_hour");
    let neither = json!({ "status": "ok", "read_at": t, "windows": [] });
    assert_eq!(why(&neither, None, None, NOW), "missing_window:five_hour+weekly");
    // 讀得到就沒有原因
    assert_eq!(quota_with_reason(&view("ok", 62.0, 55.0, NOW), None, None, NOW), (Quota::Known { five: 62.0, week: 55.0 }, None));
}

#[test]
fn 原因代碼_不改判斷_額度結果和舊函式逐項相同() {
    let t = crate::quota_core::iso_secs(NOW);
    let cases = vec![
        view("ok", 62.0, 55.0, NOW),
        view("unavailable", 62.0, 55.0, NOW),
        view("ok", 62.0, 55.0, NOW - 31 * 60_000),
        view("ok", 62.0, 55.0, NOW + 10 * 60_000),
        json!({ "status": "ok", "read_at": t, "windows": [{ "name": "five_hour", "left_pct": 62.0 }] }),
        json!({ "status": "none", "windows": [] }),
    ];
    for v in &cases {
        for custom in [false, true] {
            let new = quota_with_reason(v, custom.then_some("custom_config_dir"), Some("never_read"), NOW).0;
            assert_eq!(quota_from_view(v, custom, NOW), new, "{v} custom={custom}");
        }
    }
}

#[test]
fn 原因代碼_視窗自訂設定資料夾只記來源和層數() {
    assert_eq!(window_custom_reason(true, [(0, "claude.exe")], None).as_deref(), Some("custom_config_dir:asn_env"));
    assert_eq!(window_custom_reason(false, [(0, "cmd /c set CLAUDE_CONFIG_DIR=X&& claude")], None).as_deref(), Some("custom_config_dir:window_cmd"));
    assert_eq!(window_custom_reason(false, [(0, "claude.exe"), (1, "pwsh"), (3, "cmd /c set CLAUDE_CONFIG_DIR=X&& claude")], None).as_deref(), Some("custom_config_dir:parent_3"));
    assert_eq!(window_custom_reason(false, [(0, "claude.exe")], Some(b"CLAUDE_CONFIG_DIR=/a\0")).as_deref(), Some("custom_config_dir:window_environ"));
    assert_eq!(window_custom_reason(false, [(0, "claude.exe")], None), None);
}

#[test]
fn 守門_log_那一行不含_email_路徑_命令列() {
    // 帶假的 email、假的路徑與命令列走完每一條原因，再組出 log 那一行
    let secret_cmd = "cmd /c set CLAUDE_CONFIG_DIR=D:\\secret\\dir&& claude --token sk-fake-123";
    let leaky_view = json!({ "email": "leak@fake.test", "status": "none", "read_at": null, "windows": [], "path": "C:\\Users\\leak\\.claude.json" });
    let mut reasons = vec![
        window_custom_reason(false, [(0, "claude.exe"), (2, secret_cmd)], Some(b"HOME=/home/leak\0")).unwrap(),
        window_custom_reason(false, [], Some(b"CLAUDE_CONFIG_DIR=/home/leak/.c\0")).unwrap(),
        why(&leaky_view, None, Some("account_mismatch"), NOW),
        why(&leaky_view, None, None, NOW),
        why(&view("ok", 1.0, 1.0, NOW - 99 * 60_000), None, None, NOW),
    ];
    reasons.push(why(&json!({ "email": "leak@fake.test", "status": "ok", "read_at": crate::quota_core::iso_secs(NOW), "windows": [] }), None, None, NOW));
    for r in reasons {
        let line = notice_line("小悠", "remind_unknown", "sent", Some(&r));
        for bad in ["@", "leak", "secret", "fake", "sk-", "\\", "/", "CLAUDE_CONFIG_DIR", "claude --", ".json"] {
            assert!(!line.contains(bad), "log 行不該含「{bad}」：{line}");
        }
        assert!(line.starts_with("compact-notice window=小悠 kind=remind_unknown notify=sent reason="), "{line}");
    }
    // 沒有原因時和原本那一行逐字相同
    assert_eq!(notice_line("小悠", "remind_unknown", "sent", None), "compact-notice window=小悠 kind=remind_unknown notify=sent");
}
