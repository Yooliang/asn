use super::presence_token::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const TOPIC: &str = "asn-pres-0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const TOKEN: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJl";

fn reply() -> Value {
    json!({ "token": TOKEN, "expires_in": 1800, "topic": TOPIC })
}

fn cert(secs: u64) -> PresenceCert {
    let mut v = reply();
    v["expires_in"] = json!(secs);
    parse_reply(&v).unwrap()
}

fn err_of(v: Value) -> String {
    match parse_reply(&v) {
        Ok(_) => panic!("應該解析失敗：{v}"),
        Err(e) => e,
    }
}

fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}

#[test]
fn _5111_換發回應照後台真格式解析() {
    let c = parse_reply(&reply()).unwrap();
    assert_eq!(c.token(), TOKEN);
    assert_eq!(c.topic(), TOPIC);
    assert_eq!(c.expires_in(), secs(1800));
}

#[test]
fn _5111_換發回應只看有效期秒數_不看憑證裡的到期時間() {
    let mut v = reply();
    v["exp"] = json!(1);
    assert_eq!(parse_reply(&v).unwrap().expires_in(), secs(1800));
}

#[test]
fn _5111_換發回應缺欄位或格式不對_都有白話原因() {
    let mut no_token = reply();
    no_token.as_object_mut().unwrap().remove("token");
    assert_eq!(err_of(no_token), "後台的回應沒有憑證");

    let mut no_topic = reply();
    no_topic.as_object_mut().unwrap().remove("topic");
    assert_eq!(err_of(no_topic), "後台的回應沒有頻道名");

    let mut no_exp = reply();
    no_exp.as_object_mut().unwrap().remove("expires_in");
    assert_eq!(err_of(no_exp), "後台的回應沒有有效期");

    assert_eq!(err_of(json!({ "token": "", "expires_in": 1800, "topic": TOPIC })), "後台回的憑證不是有內容的文字");
    assert_eq!(err_of(json!({ "token": TOKEN, "expires_in": 1800, "topic": 7 })), "後台回的頻道名不是有內容的文字");
    assert_eq!(err_of(json!({})), "後台的回應沒有憑證");
    assert_eq!(err_of(json!("ok")), "後台的回應沒有憑證");
}

#[test]
fn _5111_有效期不是正整數秒就不採用() {
    for bad in [json!("1800"), json!(0), json!(-30), json!(12.5), json!(true), json!([1800])] {
        let mut v = reply();
        v["expires_in"] = bad.clone();
        assert_eq!(err_of(v), "後台回的有效期不是正整數秒", "有效期 {bad} 要被拒");
    }
    let mut v = reply();
    v["expires_in"] = json!(MAX_EXPIRES_IN_SECS + 1);
    assert_eq!(err_of(v), "後台回的有效期超過一天，不採用");
}

#[test]
fn _5111_下次換發落在有效期三分之二的正負一成之內_兩端都碰得到() {
    let (lo, hi) = (secs(1080), secs(1320));
    let mut seen_lo = false;
    let mut seen_hi = false;
    for r in 0..2000u32 {
        let d = renew_delay(secs(1800), r);
        assert!(d >= lo && d <= hi, "r={r} 得到 {d:?}");
        seen_lo |= d == lo;
        seen_hi |= d == hi;
    }
    assert!(seen_lo && seen_hi, "抖動的兩端都要有人走到");
    assert_eq!(renew_delay(secs(1800), 10), secs(1200), "中間值正好是三分之二");
}

#[test]
fn _5111_不同亂數得到不同換發時間_同一時刻開機的設備不會同時換() {
    let mut set = std::collections::BTreeSet::new();
    for r in 0..21u32 {
        set.insert(renew_delay(secs(1800), r));
    }
    assert_eq!(set.len(), 21);
}

#[test]
fn _5111_換發時間只由有效期秒數決定() {
    assert_eq!(renew_delay(secs(900), 10), secs(600));
    assert_eq!(renew_delay(secs(1), 10), Duration::from_millis(666));
}

#[test]
fn _5111_暫時失敗的退避遞增到六十秒封頂() {
    let got: Vec<u64> = (1..=8).map(|n| retry_delay(FailKind::Transient, n).as_secs()).collect();
    assert_eq!(got, vec![5, 10, 20, 40, 60, 60, 60, 60]);
    assert_eq!(retry_delay(FailKind::Transient, u32::MAX).as_secs(), 60);
}

#[test]
fn _5111_被拒的退避五分鐘起_遞增到三十分鐘封頂() {
    let got: Vec<u64> = (1..=7).map(|n| retry_delay(FailKind::Refused, n).as_secs()).collect();
    assert_eq!(got, vec![300, 600, 1200, 1800, 1800, 1800, 1800]);
    assert_eq!(retry_delay(FailKind::Refused, u32::MAX).as_secs(), 1800);
}

#[test]
fn _5111_失敗種類照後台真的錯誤字串分() {
    assert!(fail_kind_of_err("presence_token HTTP 401 unauthorized") == FailKind::Refused);
    assert!(fail_kind_of_err("presence_token HTTP 404 not_found") == FailKind::Refused);
    assert!(fail_kind_of_err("presence_token HTTP 403 forbidden") == FailKind::Refused);
    assert!(fail_kind_of_err("presence_token HTTP 429 rate_limited") == FailKind::Transient);
    assert!(fail_kind_of_err("presence_token HTTP 503 internal") == FailKind::Transient);
    assert!(fail_kind_of_err("presence_token 連線失敗：timed out") == FailKind::Transient);
}

#[test]
fn _5111_失敗原因是白話_不含憑證與網址() {
    for k in [FailKind::Transient, FailKind::Refused] {
        let s = fail_reason(k);
        assert!(!s.is_empty() && !s.contains("http") && !s.contains("token"), "{s}");
    }
}

#[test]
fn _5111_換到憑證後排到三分之二處再換_沒到不動() {
    let t0 = Instant::now();
    let mut rn = Renewer::default();
    assert_eq!(rn.step(t0), Step::Renew, "還沒有憑證就要換");
    rn.accept(cert(1800), t0, 10);
    assert_eq!(rn.step(t0 + secs(1199)), Step::Wait(secs(1)));
    assert_eq!(rn.step(t0 + secs(1200)), Step::Renew);
    assert_eq!(rn.step(t0 + secs(1500)), Step::Renew);
}

#[test]
fn _5111_換發失敗保留舊憑證_照退避再試() {
    let t0 = Instant::now();
    let mut rn = Renewer::default();
    rn.accept(cert(1800), t0, 10);
    let t = t0 + secs(1200);
    assert_eq!(rn.fail(FailKind::Transient, t), secs(5));
    assert_eq!(rn.current().unwrap().token(), TOKEN, "舊憑證還在");
    assert_eq!(rn.step(t + secs(4)), Step::Wait(secs(1)));
    assert_eq!(rn.step(t + secs(5)), Step::Renew);
    assert_eq!(rn.fail(FailKind::Transient, t + secs(5)), secs(10));
    assert_eq!(rn.failures(), 2);
}

#[test]
fn _5111_到期前一直換不到就降級_只報一次() {
    let t0 = Instant::now();
    let mut rn = Renewer::default();
    rn.accept(cert(1800), t0, 10);
    let mut t = t0 + secs(1200);
    let mut rounds = 0;
    loop {
        match rn.step(t) {
            Step::Renew => {
                rn.fail(FailKind::Transient, t);
                rounds += 1;
                assert!(rounds < 100, "不該一直重試");
            }
            Step::Wait(d) => t += d,
            Step::Degrade => break,
        }
    }
    assert_eq!(t, t0 + secs(1800), "剛好在憑證到期那刻降級");
    assert!(rn.current().is_none(), "降級後不再留著過期憑證");
    assert!(matches!(rn.step(t), Step::Renew | Step::Wait(_)), "降級只報一次，之後照退避再試著換");
}

#[test]
fn _5111_退避比到期還晚時_等到到期就降級() {
    let t0 = Instant::now();
    let mut rn = Renewer::default();
    rn.accept(cert(1800), t0, 10);
    for _ in 0..4 {
        rn.fail(FailKind::Refused, t0 + secs(1700));
    }
    assert_eq!(rn.step(t0 + secs(1700)), Step::Wait(secs(100)));
    assert_eq!(rn.step(t0 + secs(1800)), Step::Degrade);
}

#[test]
fn _5111_換到之後失敗次數歸零_退避從頭算() {
    let t0 = Instant::now();
    let mut rn = Renewer::default();
    for _ in 0..5 {
        rn.fail(FailKind::Transient, t0);
    }
    assert_eq!(rn.failures(), 5);
    rn.accept(cert(1800), t0, 10);
    assert_eq!(rn.failures(), 0);
    assert_eq!(rn.fail(FailKind::Transient, t0), secs(5));
}

#[test]
fn _5111_降級後換到新憑證就恢復() {
    let t0 = Instant::now();
    let mut rn = Renewer::default();
    rn.accept(cert(60), t0, 10);
    assert_eq!(rn.step(t0 + secs(61)), Step::Degrade);
    let t1 = t0 + secs(100);
    rn.accept(cert(1800), t1, 10);
    assert!(rn.current().is_some());
    assert_eq!(rn.step(t1 + secs(10)), Step::Wait(secs(1190)));
}

#[test]
fn _5111_守門_續期只用單調時鐘_不碰牆上時間() {
    let src = include_str!("presence_token.rs");
    for bad in ["SystemTime", "Instant::now", "chrono", "UNIX_EPOCH", "\"exp\""] {
        assert!(!src.contains(bad), "presence_token.rs 不准用 {bad}");
    }
}

#[test]
fn _5111_守門_憑證結構不實作除錯輸出與序列化() {
    let src = include_str!("presence_token.rs").replace("\r\n", "\n");
    for name in ["PresenceCert", "Lease", "Renewer"] {
        let at = src.find(&format!("struct {name} ")).unwrap_or_else(|| panic!("找不到 {name}"));
        let head_start = src[..at].rfind("\n\n").map(|i| i + 2).unwrap_or(0);
        let head = &src[head_start..at];
        for bad in ["Debug", "Serialize", "Clone", "Display"] {
            assert!(!head.contains(bad), "{name} 不准 {bad}");
        }
    }
    for bad in ["impl std::fmt", "impl fmt", "fmt::Debug", "fmt::Display", "Serialize"] {
        assert!(!src.contains(bad), "presence_token.rs 不准出現 {bad}");
    }
}
