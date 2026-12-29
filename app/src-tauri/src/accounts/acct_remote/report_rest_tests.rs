use super::report_rest::{may_rest, rested, sent, FIVE_KEEP_MS, FIVE_STALE_MS, LOOK_EVERY_MS, NUDGED, REST_MAX_MS};
use super::tests::{acct, fake_server};
use super::*;
use serde_json::json;

const MIN: i64 = 60_000;
const T0: i64 = 1_798_000_000_000;

fn iso(ms: i64) -> String {
    crate::quota_core::iso_secs(ms)
}

fn body(read: i64, five: u8) -> Value {
    json!({ "accounts": [{ "vendor": "claude", "account": "a@x.test", "plan": "max", "current": true, "login_failed": false,
        "windows": [{ "name": "five_hour", "left_pct": five, "resets_at": "2026-12-30T05:00:00Z", "read_at": iso(read) },
                    { "name": "weekly", "left_pct": 70, "resets_at": "2027-01-03T00:00:00Z", "read_at": iso(read) }] }] })
}

#[test]
fn _8902_只差讀取時間就先不報_別台看得到的欄位一變就報() {
    let was = sent(&body(T0, 40), json!({"ok": true}), T0);
    assert_eq!(rested(Some(&was), &body(T0 + 10 * MIN, 40), T0 + 10 * MIN), Some(json!({"ok": true})), "只差讀取時間");
    let changed = |f: &dyn Fn(&mut Value)| {
        let mut b = body(T0 + 10 * MIN, 40);
        f(&mut b);
        rested(Some(&was), &b, T0 + 10 * MIN)
    };
    assert_eq!(changed(&|b| b["accounts"][0]["windows"][0]["left_pct"] = json!(39)), None, "額度數字");
    assert_eq!(changed(&|b| b["accounts"][0]["windows"][1]["resets_at"] = json!("2027-01-10T00:00:00Z")), None, "重置時間");
    assert_eq!(changed(&|b| b["accounts"][0]["login_failed"] = json!(true)), None, "登入狀態");
    assert_eq!(changed(&|b| b["accounts"][0]["plan"] = json!("pro")), None, "方案");
    assert_eq!(changed(&|b| b["accounts"][0]["current"] = json!(false)), None, "換了用哪個帳號");
    assert_eq!(changed(&|b| b["accounts"].as_array_mut().unwrap().push(json!({ "vendor": "codex", "account": "c@x.test" }))), None, "多一個帳號");
    assert_eq!(changed(&|b| drop(b["accounts"].as_array_mut().unwrap().pop())), None, "少一個帳號");
    assert_eq!(rested(None, &body(T0, 40), T0), None, "還沒報過");
}

#[test]
fn _8902_別台五小時那格永遠不會超過三十分鐘沒有新的讀取時間() {
    assert!(FIVE_KEEP_MS > 0 && FIVE_KEEP_MS + LOOK_EVERY_MS < FIVE_STALE_MS, "多等的加一次間隔還在變灰之前");
    let mut all = 0;
    let mut runs = 0;
    for phase in 0..LOOK_EVERY_MS / MIN {
        for late in [0, MIN] {
            let read_at = |t: i64| {
                let since = (t - T0 - phase * MIN).rem_euclid(LOOK_EVERY_MS + late);
                t - since
            };
            let mut last: Option<super::report_rest::SentReport> = None;
            let mut seen_read = i64::MIN;
            let mut sends = 0;
            let mut t = T0 + 30 * MIN;
            let end = t + 6 * 60 * MIN;
            while t < end {
                let b = body(read_at(t), 40);
                if rested(last.as_ref(), &b, t).is_none() {
                    last = Some(sent(&b, json!({}), t));
                    seen_read = read_at(t);
                    sends += 1;
                }
                for m in 0..LOOK_EVERY_MS / MIN {
                    let age = t + m * MIN - seen_read;
                    assert!(age <= FIVE_STALE_MS - super::report_rest::STALE_MARGIN_MS, "相位 {phase} 分、晚 {late} 毫秒：第 {} 分鐘別台看到的讀取時間已經 {} 分鐘", (t - T0) / MIN + m, age / MIN);
                }
                t += LOOK_EVERY_MS;
            }
            assert!(sends <= 36, "相位 {phase} 分：六小時報了 {sends} 次，比每十分鐘還多");
            all += sends;
            runs += 1;
        }
    }
    assert!(all * 100 <= runs * 36 * 65, "平均六小時報 {} 次，沒省到三成五", all / runs);
}

#[test]
fn _8902_沒有額度格的帳號_一小時保底報一次() {
    let b = json!({ "accounts": [{ "vendor": "grok", "account": "g@x.test", "current": true }] });
    let was = sent(&b, json!({}), T0);
    assert!(rested(Some(&was), &b, T0 + REST_MAX_MS - 1).is_some());
    assert!(rested(Some(&was), &b, T0 + REST_MAX_MS).is_none(), "滿一小時照報");
    let old = sent(&body(T0 - 50 * MIN, 40), json!({}), T0);
    assert!(rested(Some(&old), &body(T0 - 50 * MIN, 40), T0 + MIN).is_none(), "讀取時間本來就舊了，不省");
}

#[tokio::test]
async fn _8902_只有放慢而且是到時間那一輪才省_被叫醒或登入變了照報() {
    let r = crate::relay::Relay::new("http://127.0.0.1:9".into(), "k".into(), "W".into(), "W-ASN".into());
    assert!(!may_rest(&r), "不在回報迴圈裡（直接呼叫）照報");
    assert!(!NUDGED.scope(false, async { may_rest(&r) }).await, "還沒放慢照報");
    r.link.polls.set(crate::poll_pace::Health::Well, || true);
    assert!(NUDGED.scope(false, async { may_rest(&r) }).await, "放慢、到時間那一輪");
    assert!(!NUDGED.scope(true, async { may_rest(&r) }).await, "被叫醒、登入變了");
}

#[tokio::test]
async fn _8902_接真的回報_同樣內容第二輪不打後台_數字變了馬上打() {
    let (url, seen) = fake_server(vec![]);
    let r = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    r.link.polls.set(crate::poll_pace::Health::Well, || true);
    let now = crate::heartbeat::now_ms() as i64;
    let win = |five: u8, read: i64| HashMap::from([("a@x.test".to_string(), body(read, five)["accounts"][0]["windows"].as_array().unwrap().clone())]);
    let list = [acct("a@x.test", true)];
    let send = |w: HashMap<String, Vec<Value>>, nudged: bool| {
        let r = &r;
        let list = &list;
        async move { NUDGED.scope(nudged, async move { report(r, list, None, &w, &[], &[], &[], false, (None, Sub::Unknown), None, &|_| {}).await }).await }
    };
    let posts = || seen.lock().unwrap().iter().filter(|l| l.starts_with("POST /relay?action=acct_report")).count();
    send(win(40, now), false).await.unwrap();
    assert_eq!(posts(), 1, "第一次照報");
    assert!(send(win(40, now + MIN), false).await.is_ok());
    assert_eq!(posts(), 1, "只差讀取時間，先不報");
    send(win(39, now + MIN), false).await.unwrap();
    assert_eq!(posts(), 2, "額度數字變了");
    send(win(39, now + 2 * MIN), true).await.unwrap();
    assert_eq!(posts(), 3, "被叫醒照報");
    let setup = include_str!("reporting.rs");
    assert!(setup.contains("NUDGED.scope(nudged, tick())"), "迴圈把被叫醒交給回報");
}
