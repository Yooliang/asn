use super::*;
use std::io::Write;
use std::path::Path;

const MIN: i64 = 60_000;

#[test]
fn 重新登入的本機證據_只有新的失效判定才算() {
    let now = 1_000 * MIN;
    assert!(!verdict_says_failed(None, now), "沒判定過：不算");
    assert!(!verdict_says_failed(Some((false, now)), now), "判定沒失效：不算");
    assert!(verdict_says_failed(Some((true, now - MIN)), now));
    assert!(verdict_says_failed(Some((true, now - VERDICT_FRESH_MS)), now));
    assert!(!verdict_says_failed(Some((true, now - VERDICT_FRESH_MS - 1)), now), "太舊：不算");
    assert!(!verdict_says_failed(Some((true, now + MIN)), now), "時間在未來：不算");
}
/// 設計文件第一節那筆真實格式（時間戳另帶）
fn auth_line(ts: &str) -> String {
    format!(r#"{{"type":"assistant","isApiErrorMessage":true,"error":"authentication_failed","timestamp":"{ts}","message":{{"model":"<synthetic>","content":[{{"type":"text","text":"Login expired · Please run /login"}}]}}}}"#)
}
fn err_line(err: &str, ts: &str) -> String {
    auth_line(ts).replace("authentication_failed", err)
}
fn reply_line(ts: &str) -> String {
    format!(r#"{{"type":"assistant","timestamp":"{ts}","message":{{"id":"m1","model":"claude-opus-4-5","content":[{{"type":"text","text":"hi"}}],"usage":{{"input_tokens":1,"output_tokens":2}}}}}}"#)
}
const T0: &str = "2026-10-30T13:00:00.000Z";
fn t0() -> i64 {
    crate::usage::parse_ts_ms(T0).unwrap()
}
fn ev(kind: Kind, min: i64) -> Ev {
    Ev { kind, ts: t0() + min * MIN }
}
fn fail(min: i64) -> Ev {
    ev(Kind::LoginError, min)
}
fn reply(min: i64) -> Ev {
    ev(Kind::Reply, min)
}

#[test]
fn 設計文件那筆真實紀錄認得出登入錯誤() {
    assert_eq!(parse_line(&auth_line(T0)), Some(Ev { kind: Kind::LoginError, ts: t0() }));
    assert_eq!(parse_line(&err_line("oauth_org_not_allowed", T0)), Some(Ev { kind: Kind::LoginError, ts: t0() }));
}

#[test]
fn rate_limit_與_server_error_不算() {
    assert_eq!(parse_line(&err_line("rate_limit", T0)), None);
    assert_eq!(parse_line(&err_line("server_error", T0)), None);
    assert_eq!(parse_line(&err_line("", T0)), None);
}

#[test]
fn 真的模型回覆算回覆_合成的與沒有_usage_的不算() {
    assert_eq!(parse_line(&reply_line(T0)), Some(Ev { kind: Kind::Reply, ts: t0() }));
    assert_eq!(parse_line(&reply_line(T0).replace("claude-opus-4-5", "<synthetic>")), None);
    assert_eq!(parse_line(&reply_line(T0).replace(r#","usage":{"input_tokens":1,"output_tokens":2}"#, "")), None);
    assert_eq!(parse_line(r#"{"type":"user","timestamp":"2026-10-30T13:00:00Z","message":{"content":"isApiErrorMessage usage"}}"#), None);
    assert_eq!(parse_line("不是 json isApiErrorMessage"), None);
}

#[test]
fn 一筆不算_兩筆算() {
    let mut w = Watch::default();
    let now = t0() + 5 * MIN;
    assert_eq!(w.feed(&[fail(0)], now), None);
    assert!(!w.failed());
    let a = w.feed(&[fail(2)], now).expect("第二筆要通知");
    assert_eq!(a, Alert { kind: AlertKind::First, last_error_ms: t0() + 2 * MIN, episode_start_ms: t0() });
    assert!(w.failed());
}

#[test]
fn 兩筆相距超過十分鐘不算() {
    let mut w = Watch::default();
    assert_eq!(w.feed(&[fail(0), fail(11)], t0() + 12 * MIN), None);
    // 但後面又來一筆，和 11 分那筆相距在十分鐘內就算
    assert!(w.feed(&[fail(15)], t0() + 16 * MIN).is_some());
}

#[test]
fn 這段期間有真的模型回覆就不算() {
    let mut w = Watch::default();
    assert_eq!(w.feed(&[fail(0), reply(1), fail(2)], t0() + 3 * MIN), None);
    assert!(!w.failed());
    // 回覆之後再兩筆才算
    assert!(w.feed(&[fail(4)], t0() + 5 * MIN).is_some());
}

#[test]
fn 事件不分檔案_不同視窗的兩筆交錯餵進來照算() {
    let mut w = Watch::default();
    assert_eq!(w.feed(&[fail(0)], t0() + MIN), None);
    assert!(w.feed(&[fail(3)], t0() + 4 * MIN).is_some());
}

#[test]
fn 失效期間只通知一次_恢復後可再通知() {
    let mut w = Watch::default();
    assert!(w.feed(&[fail(0), fail(1)], t0() + 2 * MIN).is_some());
    assert_eq!(w.feed(&[fail(3)], t0() + 4 * MIN), None, "失效中不重複通知");
    assert!(w.failed());
    assert_eq!(w.feed(&[reply(5)], t0() + 6 * MIN), None);
    assert!(!w.failed(), "看到真回覆就恢復");
    assert_eq!(w.feed(&[fail(7)], t0() + 8 * MIN), None, "恢復後一筆不算");
    assert!(w.feed(&[fail(9)], t0() + 10 * MIN).is_some(), "恢復後再失效可以再通知");
}

#[test]
fn 失效期間每六小時最多再提醒一次() {
    let mut w = Watch::default();
    let n0 = t0() + 2 * MIN;
    assert!(w.feed(&[fail(0), fail(1)], n0).is_some());
    assert_eq!(w.feed(&[], n0 + REMIND_MS - 1), None, "未滿六小時不提醒");
    let a = w.feed(&[], n0 + REMIND_MS).expect("滿六小時提醒");
    assert_eq!(a.kind, AlertKind::Reminder);
    assert_eq!(a.last_error_ms, t0() + MIN);
    assert_eq!(w.feed(&[], n0 + REMIND_MS + 1), None, "提醒後重新計時");
    w.feed(&[], n0 + 2 * REMIND_MS);
    assert!(!w.failed(), "再六小時已超過標記壽命，不再提醒、標記過期");
}

#[test]
fn 開機不翻舊帳_三十分鐘前的事件不收() {
    let mut w = Watch::default();
    let now = t0() + 60 * MIN;
    assert_eq!(w.feed(&[fail(0), fail(1)], now), None);
    assert!(!w.failed());
    // 在三十分鐘內的才收
    assert!(w.feed(&[fail(31), fail(32)], now).is_some());
}

#[test]
fn 舊事件過了三十分鐘就被丟掉_不會拿來湊成兩筆() {
    let mut w = Watch::default();
    assert_eq!(w.feed(&[fail(0)], t0() + MIN), None);
    assert_eq!(w.feed(&[fail(35)], t0() + 36 * MIN), None, "第一筆已超過三十分鐘");
}

// ---------- #589 調查員三點 ----------
#[test]
fn 剛換帳號_舊帳號的錯誤不算新帳號的() {
    let mut w = Watch::default();
    w.on_account("a@x.test", t0());
    assert!(w.feed(&[fail(0), fail(1)], t0() + 2 * MIN).is_some());
    assert!(w.failed());
    // 5 分鐘時切到 b：失效狀態清掉
    w.on_account("B@x.test", t0() + 5 * MIN);
    assert!(!w.failed(), "換帳號後不再沿用舊帳號的失效");
    // 舊帳號切換前的錯誤晚到（時間戳在切換之前）：不算
    assert_eq!(w.feed(&[fail(2), fail(3)], t0() + 6 * MIN), None);
    assert!(!w.failed());
    // 切換之後 b 真的連續失敗才算
    assert!(w.feed(&[fail(7), fail(8)], t0() + 9 * MIN).is_some());
    // 同一個帳號（大小寫不同）不算換帳號
    w.on_account("b@X.test", t0() + 10 * MIN);
    assert!(w.failed());
}

#[test]
fn 切換前的一筆加切換後的一筆湊不成兩筆() {
    let mut w = Watch::default();
    w.on_account("a@x.test", t0());
    assert_eq!(w.feed(&[fail(0)], t0() + MIN), None);
    w.on_account("b@x.test", t0() + 2 * MIN);
    assert_eq!(w.feed(&[fail(3)], t0() + 4 * MIN), None, "舊帳號那筆不能拿來和新帳號湊數");
    assert!(!w.failed());
}

#[test]
fn email_讀不到不當作換帳號() {
    let mut w = Watch::default();
    w.on_account("a@x.test", t0());
    assert!(w.feed(&[fail(0), fail(1)], t0() + 2 * MIN).is_some());
    w.on_account("", t0() + 3 * MIN);
    assert!(w.failed());
}

#[test]
fn 登入修好但一直沒用_登入檔更新就算恢復() {
    let mut w = Watch::default();
    assert!(w.feed_with(&[fail(0), fail(1)], t0() + 2 * MIN, Some(t0() - MIN)).is_some());
    assert_eq!(w.feed_with(&[], t0() + 3 * MIN, Some(t0() + MIN)), None, "登入檔沒比最後錯誤新：仍在失效");
    assert!(w.failed());
    assert_eq!(w.feed_with(&[], t0() + 4 * MIN, Some(t0() + 3 * MIN)), None);
    assert!(!w.failed(), "登入檔在失效之後被更新（重新登入）");
    // 舊錯誤已作廢：沒有新錯誤就不會又變回失效；之後再連續失敗才通知
    assert_eq!(w.feed_with(&[], t0() + 5 * MIN, Some(t0() + 3 * MIN)), None);
    assert!(!w.failed());
    assert!(w.feed_with(&[fail(10), fail(11)], t0() + 12 * MIN, Some(t0() + 3 * MIN)).is_some());
}

#[test]
fn 失效標記很久沒有新錯誤就過期() {
    let mut w = Watch::default();
    assert!(w.feed(&[fail(0), fail(1)], t0() + 2 * MIN).is_some());
    let last = t0() + MIN;
    w.feed(&[], last + FAIL_TTL_MS - 1);
    assert!(w.failed(), "未到壽命");
    w.feed(&[], last + FAIL_TTL_MS);
    assert!(!w.failed(), "超過壽命沒有新錯誤，不再顯示失效");
}

// ---------- 讀檔 ----------
fn write(root: &Path, rel: &str, lines: &[String]) -> PathBuf {
    let p = root.join("projects").join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    let mut f = std::fs::File::create(&p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
    p
}
fn append(p: &Path, lines: &[String]) {
    let mut f = std::fs::OpenOptions::new().append(true).open(p).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}
fn iso(ms: i64) -> String {
    iso_utc(ms)
}

#[test]
fn 增量讀檔_只讀新增的行_舊檔不翻() {
    let dir = tempfile::tempdir().unwrap();
    let roots = vec![dir.path().to_path_buf()];
    let now = now_ms();
    let p = write(dir.path(), "a/s1.jsonl", &[auth_line(&iso(now - 2 * MIN)), reply_line(&iso(now - MIN))]);
    let old = write(dir.path(), "a/old.jsonl", &[auth_line(&iso(now - 5 * MIN))]);
    let hour_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    std::fs::File::options().write(true).open(&old).unwrap().set_modified(hour_ago).unwrap();
    let mut t = Tailer::default();
    let first = t.poll(&roots, now);
    assert_eq!(first.len(), 2, "新檔讀得到最近的行、一小時沒動的舊檔不讀：{first:?}");
    assert!(t.poll(&roots, now).is_empty(), "沒變不重讀");
    append(&p, &[auth_line(&iso(now))]);
    let more = t.poll(&roots, now);
    assert_eq!(more.len(), 1, "只讀新增的行");
    assert_eq!(more[0].kind, Kind::LoginError);
    // 舊檔後來有新增行也讀得到（從記下的位置往後）
    append(&old, &[auth_line(&iso(now))]);
    assert_eq!(t.poll(&roots, now).len(), 1);
}

#[test]
fn 資料夾不存在不出錯() {
    let mut t = Tailer::default();
    assert!(t.poll(&[PathBuf::from("Z:/不存在的資料夾")], now_ms()).is_empty());
}

// ---------- 多個家目錄 ----------
struct Capture(Mutex<Vec<Notice>>);
impl OwnerNotifier for Capture {
    fn notify_owner(&self, n: &Notice) -> Result<(), String> {
        self.0.lock().unwrap().push(n.clone());
        Ok(())
    }
}
fn ctx() -> NoticeCtx {
    NoticeCtx { email: "a@x.test".into() }
}

#[test]
fn 兩個家目錄各一筆錯誤_不混在一起湊成兩筆() {
    let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let now = now_ms();
    write(d1.path(), "a/s.jsonl", &[auth_line(&iso(now - 3 * MIN))]);
    write(d2.path(), "a/s.jsonl", &[auth_line(&iso(now - 2 * MIN))]);
    let roots = vec![d1.path().to_path_buf(), d2.path().to_path_buf()];
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    let failed = m.tick(&roots, now, &ctx(), &|_| 0, &cap, |_| {});
    assert!(!failed, "各家目錄只有一筆，不算失效");
    assert!(cap.0.lock().unwrap().is_empty());
}

#[test]
fn 橋的收發室_worker_回報的登入失效_一筆就算失效_就通知本人_用完就清() {
    let d = tempfile::tempdir().unwrap();
    let now = now_ms();
    let roots = vec![d.path().to_path_buf()];
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    m.injected = vec![Ev { kind: Kind::WorkerAuth, ts: now - MIN }];
    assert!(m.tick(&roots, now, &ctx(), &|_| 0, &cap, |_| {}), "worker 明確回報登入失效：一筆就算失效");
    assert!(m.injected.is_empty(), "注入的事件用完就清（已在判定裡留著）");
    assert_eq!(cap.0.lock().unwrap().len(), 1, "通知本人一次");
    // 同一段失效期間不重複通知
    m.injected = vec![Ev { kind: Kind::WorkerAuth, ts: now }];
    m.tick(&roots, now + MIN, &ctx(), &|_| 0, &cap, |_| {});
    assert_eq!(cap.0.lock().unwrap().len(), 1);
}

#[test]
fn worker_恢復工作當一筆真回覆_失效狀態解除_之後不再提醒() {
    let d = tempfile::tempdir().unwrap();
    let now = now_ms();
    let roots = vec![d.path().to_path_buf()];
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    m.injected = vec![Ev { kind: Kind::WorkerAuth, ts: now - 20 * MIN }];
    assert!(m.tick(&roots, now - 19 * MIN, &ctx(), &|_| 0, &cap, |_| {}), "worker 回報登入失效");
    assert_eq!(cap.0.lock().unwrap().len(), 1);
    // 一時失敗：試送成功＝worker 真的在工作，不用等登入檔更新或 12 小時
    m.injected = worker_reply_events(vec![now - 10 * MIN]);
    assert!(!m.tick(&roots, now - 9 * MIN, &ctx(), &|_| 0, &cap, |_| {}), "恢復後不再算失效");
    // 安靜的機器：很久以後也不會再提醒（原本每 6 小時一次）
    assert!(!m.tick(&roots, now + 7 * 3_600_000, &ctx(), &|_| 0, &cap, |_| {}));
    assert_eq!(cap.0.lock().unwrap().len(), 1, "沒有再提醒");
}

#[test]
fn worker_回報的時間轉成明確失效的事件_不是一般登入錯誤() {
    let evs = worker_events(vec![1000, 2000]);
    assert_eq!(evs, vec![Ev { kind: Kind::WorkerAuth, ts: 1000 }, Ev { kind: Kind::WorkerAuth, ts: 2000 }]);
}

#[test]
fn 對話紀錄裡的登入錯誤還是要兩筆才算_只有_worker_回報的一筆當兩筆() {
    let d = tempfile::tempdir().unwrap();
    let now = now_ms();
    let roots = vec![d.path().to_path_buf()];
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    m.injected = vec![Ev { kind: Kind::LoginError, ts: now - MIN }];
    assert!(!m.tick(&roots, now, &ctx(), &|_| 0, &cap, |_| {}), "一般的登入錯誤一筆不算（原規則不變）");
    assert!(cap.0.lock().unwrap().is_empty());
}

#[test]
fn 另一個家目錄的真回覆不會讓這個家目錄恢復() {
    let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let now = now_ms();
    write(d1.path(), "a/s.jsonl", &[auth_line(&iso(now - 4 * MIN)), auth_line(&iso(now - 3 * MIN))]);
    write(d2.path(), "a/s.jsonl", &[reply_line(&iso(now - MIN))]);
    let roots = vec![d2.path().to_path_buf(), d1.path().to_path_buf()];
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    assert!(m.tick(&roots, now, &ctx(), &|_| 0, &cap, |_| {}), "有回覆的家目錄排在前面，另一個家目錄仍是失效");
    assert_eq!(cap.0.lock().unwrap().len(), 1);
}

#[test]
fn 登入檔更新後該家目錄恢復() {
    let d = tempfile::tempdir().unwrap();
    let now = now_ms();
    write(d.path(), "a/s.jsonl", &[auth_line(&iso(now - 4 * MIN)), auth_line(&iso(now - 3 * MIN))]);
    let roots = vec![d.path().to_path_buf()];
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    assert!(m.tick(&roots, now, &ctx(), &|_| 0, &cap, |_| {}));
    // 重新登入：登入檔（內容不重要，只看修改時間）出現且比最後錯誤新
    std::fs::write(d.path().join(CRED_FILE), "x").unwrap();
    assert!(!m.tick(&roots, now_ms().max(now) + MIN, &ctx(), &|_| 0, &cap, |_| {}), "登入檔比最後錯誤新＝恢復");
}

// ---------- 隱私與通知 ----------
const SECRET: &str = "SECRET-CONTENT-sk-ant-12345-機密內文";

#[test]
fn 訊息內容不會出現在事件_通知_或_log() {
    let now = now_ms();
    let leak = |ts: &str| auth_line(ts).replace("Login expired · Please run /login", SECRET);
    // 事件層：含內容的失效行與回覆行
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "a/s.jsonl", &[leak(&iso(now - 3 * MIN)), reply_line(&iso(now - 10_000)).replace("hi", SECRET)]);
    let evs = Tailer::default().poll(&[dir.path().to_path_buf()], now);
    assert_eq!(evs.len(), 2);
    assert!(!format!("{evs:?}").contains("SECRET"), "事件不帶內容");
    // 完整流程：兩筆失效 → 通知 → log
    let dir2 = tempfile::tempdir().unwrap();
    write(dir2.path(), "a/s.jsonl", &[leak(&iso(now - 3 * MIN)), leak(&iso(now - 2 * MIN))]);
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    let mut logs = vec![];
    let failed = m.tick(&[dir2.path().to_path_buf()], now, &ctx(), &|_| 2, &cap, |s| logs.push(s));
    assert!(failed);
    let sent = cap.0.lock().unwrap();
    assert_eq!(sent.len(), 1);
    assert!(!logs.is_empty());
    let all = format!("{:?} {:?} {:?} {:?}", sent[0], sent[0].payload(), logs, evs);
    for bad in ["SECRET", "sk-ant", "機密", "Login expired"] {
        assert!(!all.contains(bad), "通知、log、狀態不含紀錄內容（{bad}）：{all}");
    }
    assert_eq!(sent[0].email.as_deref(), Some("a@x.test"));
    assert_eq!(sent[0].timeouts, 2, "逾時次數取自 timeouts_since");
}

#[test]
fn 內容欄位不進解析結構() {
    // 結構層面的守門：解析用的結構宣告裡沒有內容欄位
    let src = include_str!("../login_watch.rs");
    let head = &src[src.find("struct Line {").unwrap()..src.find("pub enum Kind").unwrap()];
    assert!(!head.contains("content:") && !head.contains("text:"), "Line／Msg 不得宣告內容欄位");
}

#[test]
fn 通知只有三個欄位_時間是_utc_沒有時差殘留_不帶主機名稱() {
    let n = notice(crate::usage::parse_ts_ms("2026-10-30T13:35:00Z").unwrap(), "A@X.test", 3);
    assert_eq!(n.payload(), json!({ "last_at": "2026-10-30T13:35:00.000Z", "email": "a@x.test", "timeouts": 3 }));
    assert_eq!(n.payload().as_object().unwrap().len(), 3, "沒有收件人、沒有設備名、沒有其他欄位");
    assert!(n.payload().get("computer").is_none(), "不帶電腦主機名稱（#1881）");
    let n0 = notice(0, "", 0);
    assert_eq!(n0.payload(), json!({ "last_at": "1970-01-01T00:00:00.000Z", "email": null, "timeouts": 0 }));
    let n1 = notice(0, "x y@z", 5000);
    assert_eq!(n1.email, None, "不像 email 就不送");
    assert_eq!(n1.timeouts, 999);
    let src = include_str!("../login_watch.rs");
    assert!(!src.contains(&["tz_offset", "_min"].concat()), "不再有本機時差殘留");
}

#[test]
fn 轉交逾時次數_只算失效起點之後() {
    let l = TimeoutLog::default();
    l.record(1000);
    l.record(5000);
    l.record(9000);
    assert_eq!(l.count_since(5000), 2);
    assert_eq!(l.count_since(0), 3);
    assert_eq!(l.count_since(9001), 0);
    l.record(1000 + 25 * 3_600_000);
    assert_eq!(l.count_since(0), 1, "超過 24 小時的舊紀錄會被清掉");
}

#[test]
fn 後台錯誤只留類別() {
    assert_eq!(classify_error("acct_login_alert HTTP 429 rate_limited"), "rate_limited");
    assert_eq!(classify_error("acct_login_alert HTTP 403 not_claimed"), "not_claimed");
    assert_eq!(classify_error("acct_login_alert HTTP 404 unknown_to_node"), "unknown_to_node");
    assert_eq!(classify_error("acct_login_alert HTTP 400 bad_request"), "bad_request");
    assert_eq!(classify_error("acct_login_alert 連線失敗：timed out SECRET-KEY"), "network");
    assert_eq!(classify_error("acct_login_alert HTTP 500 boom-SECRET"), "other");
}

/// 本機假後端：回固定狀態與內容，記下請求（只連 127.0.0.1）
fn fake_server(status: &str, body: &'static str) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let seen = std::sync::Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    let status = status.to_string();
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = vec![0u8; 16384];
            let n = c.read(&mut buf).unwrap_or(0);
            s2.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).to_string());
            let _ = write!(c, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    (url, seen)
}

#[test]
fn 真送出_打_acct_login_alert_只帶三個欄位() {
    let (url, seen) = fake_server("200 OK", r#"{"ok":true}"#);
    let relay = std::sync::Arc::new(crate::relay::Relay::new(url, "TEST-KEY".into(), "node-w".into(), "w".into()));
    let n = RelayNotifier { relay };
    assert_eq!(n.notify_owner(&notice(0, "a@x.test", 2)), Ok(()));
    let reqs = seen.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /relay?action=acct_login_alert"), "{}", reqs[0]);
    let body: Value = serde_json::from_str(reqs[0].split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(body, json!({ "last_at": "1970-01-01T00:00:00.000Z", "email": "a@x.test", "timeouts": 2 }));
}

#[test]
fn 後台拒絕只記類別_不重試_不_panic() {
    for (status, body, cat) in [("429 Too Many Requests", r#"{"error":"rate_limited"}"#, "rate_limited"), ("403 Forbidden", r#"{"error":"not_claimed"}"#, "not_claimed"), ("404 Not Found", r#"{"error":"unknown_to_node"}"#, "unknown_to_node")] {
        let (url, seen) = fake_server(status, body);
        let n = RelayNotifier { relay: std::sync::Arc::new(crate::relay::Relay::new(url, "TEST-KEY".into(), "node-w".into(), "w".into())) };
        assert_eq!(n.notify_owner(&notice(0, "", 0)), Err(cat.to_string()));
        assert_eq!(seen.lock().unwrap().len(), 1, "只打一次，不重試");
    }
    // 連不上（沒有人在聽的埠）：網路錯誤，不 panic。0 號埠一定連不上；不用「先綁再放掉」的埠（平行測試的假後端可能剛好拿去用，#994）
    let url = "http://127.0.0.1:0/relay".to_string();
    let n = RelayNotifier { relay: std::sync::Arc::new(crate::relay::Relay::new(url, "TEST-KEY".into(), "node-w".into(), "w".into())) };
    assert_eq!(n.notify_owner(&notice(0, "", 0)), Err("network".to_string()));
}

#[test]
fn 通知失敗時_失效判定照常_log_只有類別() {
    struct Fail;
    impl OwnerNotifier for Fail {
        fn notify_owner(&self, _: &Notice) -> Result<(), String> {
            Err("rate_limited".into())
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let now = now_ms();
    write(dir.path(), "a/s.jsonl", &[auth_line(&iso(now - 3 * MIN)), auth_line(&iso(now - 2 * MIN))]);
    let mut logs = vec![];
    let mut m = Monitor::default();
    assert!(m.tick(&[dir.path().to_path_buf()], now, &ctx(), &|_| 0, &Fail, |s| logs.push(s)), "通知失敗不影響失效判定");
    assert_eq!(logs, vec!["登入失效通知未送出（首次）：rate_limited".to_string()]);
    m.tick(&[dir.path().to_path_buf()], now + MIN, &ctx(), &|_| 0, &Fail, |s| logs.push(s));
    assert_eq!(logs.len(), 1, "不重試轟炸：失效期間不再送");
}

// ---------- 非登入類錯誤代碼記錄 ----------
#[test]
fn 錯誤代碼_登入判定不變_只認登入類() {
    let ts = iso(now_ms());
    // 非登入類：parse_line 一樣是 None（判定不變），只多出代碼
    for e in ["rate_limit", "server_error", "billing_error"] {
        let l = err_line(e, &ts);
        assert!(parse_line(&l).is_none(), "{e} 不算登入錯誤");
        assert_eq!(other_error_code(&l).as_deref(), Some(e));
    }
    // 登入類照舊算、不進代碼記錄
    for e in LOGIN_ERRORS {
        let l = err_line(e, &ts);
        assert_eq!(parse_line(&l).map(|x| x.kind), Some(Kind::LoginError));
        assert!(other_error_code(&l).is_none());
    }
    assert_eq!(LOGIN_ERRORS, ["authentication_failed", "oauth_org_not_allowed"]);
    // 真的回覆、使用者行：沒有代碼
    assert!(other_error_code(&reply_line(&ts)).is_none());
}

#[test]
fn 錯誤代碼_奇怪字元與超長記成無法辨識() {
    let ts = iso(now_ms());
    assert_eq!(other_error_code(&err_line("bad code!", &ts)).as_deref(), Some(UNKNOWN_CODE));
    assert_eq!(other_error_code(&err_line("a@b.test", &ts)).as_deref(), Some(UNKNOWN_CODE));
    assert_eq!(other_error_code(&err_line(&"x".repeat(CODE_MAX + 1), &ts)).as_deref(), Some(UNKNOWN_CODE));
    assert_eq!(other_error_code(&err_line(&"x".repeat(CODE_MAX), &ts)).as_deref(), Some("x".repeat(CODE_MAX).as_str()));
    assert_eq!(other_error_code(&err_line("", &ts)).as_deref(), Some(UNKNOWN_CODE));
    let no_err = auth_line(&ts).replace(r#""error":"authentication_failed","#, "");
    assert_eq!(other_error_code(&no_err).as_deref(), Some(UNKNOWN_CODE));
}

#[test]
fn 錯誤代碼_節流_同代碼每小時一行_帶累計次數() {
    let mut c = CodeLog::default();
    let t = 10 * CODE_LOG_EVERY_MS;
    assert_eq!(c.observe("rate_limit", t).unwrap(), "Claude 回報錯誤代碼 rate_limit（累計 1 次）");
    assert!(c.observe("rate_limit", t + 1).is_none());
    assert!(c.observe("rate_limit", t + CODE_LOG_EVERY_MS - 1).is_none());
    assert_eq!(c.observe("rate_limit", t + CODE_LOG_EVERY_MS).unwrap(), "Claude 回報錯誤代碼 rate_limit（累計 3 次）");
    // 別的代碼各算各的
    assert!(c.observe("server_error", t + 5).is_some());
}

#[test]
fn 錯誤代碼_種類上限_超過併進無法辨識() {
    let mut c = CodeLog::default();
    for i in 0..CODE_KINDS_MAX {
        assert!(c.observe(&format!("e{i}"), 0).is_some());
    }
    let l = c.observe("one_more", 0).unwrap();
    assert!(l.contains(UNKNOWN_CODE) && !l.contains("one_more"), "{l}");
}

#[test]
fn 錯誤代碼_走完整流程_判定不變_記錄只有代碼() {
    let now = now_ms();
    let dir = tempfile::tempdir().unwrap();
    let mut lines: Vec<String> = (0..3).map(|i| err_line("rate_limit", &iso(now - (3 - i) * MIN)).replace("Login expired · Please run /login", SECRET)).collect();
    lines.push(err_line("weird code", &iso(now - MIN)));
    write(dir.path(), "a/s.jsonl", &lines);
    let cap = Capture(Mutex::new(vec![]));
    let mut m = Monitor::default();
    let mut logs = vec![];
    let failed = m.tick(&[dir.path().to_path_buf()], now, &ctx(), &|_| 0, &cap, |s| logs.push(s));
    assert!(!failed, "非登入類錯誤不算失效");
    assert!(cap.0.lock().unwrap().is_empty() && logs.is_empty());
    assert_eq!(m.code_lines.len(), 2, "同代碼只一行：{:?}", m.code_lines);
    // 同一個代碼第一次出現就記一行（當下累計 1 次），之後這一小時內的次數先累計，到下一行再一起帶出
    assert!(m.code_lines[0].contains("rate_limit（累計 1 次）"), "{:?}", m.code_lines);
    assert!(m.code_lines[1].contains(UNKNOWN_CODE));
    assert!(!format!("{:?}", m.code_lines).contains("SECRET") && !format!("{:?}", m.code_lines).contains("Login"));
}

#[test]
fn 錯誤代碼_靜態守門_登入類清單不變且記錄不寫別的欄位() {
    let src = &crate::settings::src_scan::prod_source(include_str!("../login_watch.rs"));
    assert!(src.contains(r#"pub const LOGIN_ERRORS: [&str; 2] = ["authentication_failed", "oauth_org_not_allowed"];"#));
    assert!(src.contains(r#"format!("Claude 回報錯誤代碼 {key}（累計 {n} 次）")"#));
}
