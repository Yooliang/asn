//! #3196 的守門測試：額度讀不到時，原因與最後成功時間要能隨回報帶出去；恢復後不再帶、log 記一行恢復。
//! 一律用暫存家目錄、假憑證、本機假伺服器或假的查詢；輔助函式與全域狀態的鎖沿用 `tests.rs`（同一把 `GUARD`）。
use super::tests::{GUARD, NOW, home, idle, lines, login, profile_ok, serve, usage_ok};
use super::*;

/// 永遠回同一種失敗的假查詢（#3196：分得出逾時、限流、登入過期）
struct Failing(HttpFail);
impl Net for Failing {
    fn profile(&self, _cred: &[u8]) -> Result<Value, HttpFail> {
        Err(self.0)
    }
    fn usage(&self, _cred: &[u8]) -> Result<Value, HttpFail> {
        Err(self.0)
    }
}

const HOUR: i64 = 3_600_000;

#[test]
fn 額度讀不到_回報帶出原因與最後成功時間_失敗不洗掉_讀到了就不帶() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("fail3196a@x.test", NOW + 48 * HOUR);
    let ok = serve(profile_ok("fail3196a@x.test"), usage_ok());
    let (_l, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), None, NOW, &ok.net, &idle, &log));
    assert_eq!(report_fail(h.path(), None, NOW), None, "讀到了：沒有失敗要帶");
    // 一小時後連續逾時：原因是逾時，最後成功時間還是第一次讀到的那個
    assert!(lp.tick_at(0, h.path(), None, NOW + HOUR, &Failing(HttpFail::Timeout), &idle, &log));
    assert_eq!(report_fail(h.path(), None, NOW + HOUR), Some(FailReport { email: "fail3196a@x.test".into(), fail: QuotaFail::Timeout, ok_at_ms: Some(NOW) }));
    // 退避最長 6 小時：之後原因變成被限流，最後成功時間仍不被失敗洗掉
    assert!(lp.tick_at(0, h.path(), None, NOW + 8 * HOUR, &Failing(HttpFail::RateLimited), &idle, &log));
    assert_eq!(report_fail(h.path(), None, NOW + 8 * HOUR).map(|r| (r.fail, r.ok_at_ms)), Some((QuotaFail::RateLimited, Some(NOW))));
    // 恢復：自動不帶
    assert!(lp.tick_at(0, h.path(), None, NOW + 16 * HOUR, &ok.net, &idle, &log));
    assert_eq!(report_fail(h.path(), None, NOW + 16 * HOUR), None, "恢復後不再帶");
}

#[test]
fn 額度讀不到_四種原因各自分得出來() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let cases = [
        (HttpFail::Timeout, QuotaFail::Timeout),
        (HttpFail::RateLimited, QuotaFail::RateLimited),
        (HttpFail::Unauthorized, QuotaFail::LoginExpired),
        (HttpFail::Server(503), QuotaFail::Unavailable),
        (HttpFail::Status(418), QuotaFail::Unavailable),
        (HttpFail::Other, QuotaFail::Unavailable),
    ];
    for (i, (http_fail, want)) in cases.into_iter().enumerate() {
        let email = format!("fail3196b{i}@x.test");
        let h = home(&email, NOW + 48 * HOUR);
        let (_l, log) = lines();
        let mut lp = Loop::default();
        assert!(lp.tick_at(0, h.path(), None, NOW, &Failing(http_fail), &idle, &log));
        assert_eq!(report_fail(h.path(), None, NOW).map(|r| r.fail), Some(want), "{http_fail:?}");
    }
}

#[test]
fn 額度讀不到_登入憑證已過期也回報原因_從沒讀到過就沒有最後成功時間() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("fail3196c@x.test", NOW - HOUR);
    let (_l, log) = lines();
    let mut lp = Loop::default();
    let never = serve(profile_ok("fail3196c@x.test"), usage_ok());
    assert!(lp.tick_at(0, h.path(), None, NOW, &never.net, &idle, &log));
    assert_eq!(never.count(), 0, "本地看已過期不連網");
    assert_eq!(report_fail(h.path(), None, NOW), Some(FailReport { email: "fail3196c@x.test".into(), fail: QuotaFail::LoginExpired, ok_at_ms: None }));
}

#[test]
fn 額度讀不到_換了帳號不拿上一個帳號的原因與最後成功時間() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("fail3196d1@x.test", NOW + 48 * HOUR);
    let ok = serve(profile_ok("fail3196d1@x.test"), usage_ok());
    let (_l, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), None, NOW, &ok.net, &idle, &log));
    // 換成 B（還沒讀過）：A 的最後成功時間不能算給 B
    login(h.path(), "fail3196d2@x.test");
    assert_eq!(report_fail(h.path(), None, NOW + HOUR), None, "還沒讀過 B：不帶");
    assert!(lp.tick_at(1, h.path(), None, NOW + HOUR, &Failing(HttpFail::Timeout), &idle, &log));
    assert_eq!(report_fail(h.path(), None, NOW + HOUR).map(|r| (r.email, r.ok_at_ms)), Some(("fail3196d2@x.test".to_string(), None)), "B 從沒成功過：只有原因");
    // 換回 A：記著的是 B 的，不是 A 的，不帶
    login(h.path(), "fail3196d1@x.test");
    assert_eq!(report_fail(h.path(), None, NOW + HOUR), None);
}

#[test]
fn log_讀不到之後又讀到_記一行恢復_一直讀得到不洗版_沒登入不算恢復() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("fail3196e@x.test", NOW + 48 * HOUR);
    let ok = serve(profile_ok("fail3196e@x.test"), usage_ok());
    let (l, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), None, NOW, &ok.net, &idle, &log));
    assert!(lp.tick_at(0, h.path(), None, NOW + HOUR, &ok.net, &idle, &log));
    assert!(l.lock().unwrap().is_empty(), "一直讀得到：不寫 log");
    assert!(lp.tick_at(0, h.path(), None, NOW + 2 * HOUR, &Failing(HttpFail::Timeout), &idle, &log));
    assert!(lp.tick_at(0, h.path(), None, NOW + 10 * HOUR, &ok.net, &idle, &log));
    let all = l.lock().unwrap().clone();
    assert_eq!(all.len(), 2, "失敗記一行、恢復記一行：{all:?}");
    assert!(all[0].contains("逾時"), "{all:?}");
    assert!(all[1].contains("已恢復"), "{all:?}");
    assert!(lp.tick_at(0, h.path(), None, NOW + 20 * HOUR, &ok.net, &idle, &log));
    assert_eq!(l.lock().unwrap().len(), 2, "恢復之後再讀到不重複記");
    // 失敗之後變成沒登入：不是恢復。切換次數維持 0：切換叫過會連「記著的失敗」一起清掉，那樣就走不到「失敗之後讀到沒登入」這一步
    assert!(lp.tick_at(0, h.path(), None, NOW + 30 * HOUR, &Failing(HttpFail::Timeout), &idle, &log));
    let before = l.lock().unwrap().clone();
    assert_eq!(before.len(), 3, "第二次失敗又記一行：{before:?}");
    std::fs::remove_file(h.path().join(".claude.json")).unwrap();
    std::fs::remove_file(claude_accounts::cred_path(h.path())).unwrap();
    assert!(lp.tick_at(0, h.path(), None, NOW + 40 * HOUR, &ok.net, &idle, &log), "退避已過，這一輪真的會讀");
    assert_eq!(report_fail(h.path(), None, NOW + 40 * HOUR), None, "沒登入：沒有失敗要帶");
    let all = l.lock().unwrap().clone();
    assert_eq!(all.len(), 3, "沒登入不能寫成恢復：{all:?}");
    assert!(!all[2].contains("已恢復"), "{all:?}");
}

#[test]
fn 額度讀不到_電腦時鐘被往前撥過_最後成功時間比現在晚就不帶() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    let h = home("fail3196f@x.test", NOW + 48 * HOUR);
    let ok = serve(profile_ok("fail3196f@x.test"), usage_ok());
    let (_l, log) = lines();
    let mut lp = Loop::default();
    assert!(lp.tick_at(0, h.path(), None, NOW, &ok.net, &idle, &log));
    assert!(lp.tick_at(0, h.path(), None, NOW + HOUR, &Failing(HttpFail::Timeout), &idle, &log));
    let at = |now: i64| report_fail(h.path(), None, now).map(|r| (r.fail, r.ok_at_ms));
    assert_eq!(at(NOW + HOUR), Some((QuotaFail::Timeout, Some(NOW))), "時鐘正常：帶最後成功時間");
    // 時鐘被撥回：最後成功時間在容許範圍（5 分鐘）內仍帶，剛好到邊界也帶；超過一毫秒就只寫原因
    assert_eq!(at(NOW - FUTURE_MS), Some((QuotaFail::Timeout, Some(NOW))), "邊界：還算正常");
    assert_eq!(at(NOW - FUTURE_MS - 1), Some((QuotaFail::Timeout, None)), "時鐘被撥回：最後成功時間比現在晚，不能帶出去");
    assert_eq!(at(NOW - 24 * HOUR), Some((QuotaFail::Timeout, None)), "撥回一天：只寫原因，不編造時間");
}

#[test]
fn 無視窗版的帳號鍵_額度窗與失敗原因都對得上回報的那一列() {
    let _g = GUARD.lock().unwrap_or_else(|e| e.into_inner());
    for email in ["key3204@x.test", "Key3204.Mixed@X.test"] {
        let h = home(email, NOW + 48 * HOUR);
        let (_l, log) = lines();
        let mut lp = Loop::default();
        let ok = serve(profile_ok(email), usage_ok());
        assert!(lp.tick_at(0, h.path(), None, NOW, &ok.net, &idle, &log));
        let login = crate::headless_acct::read_in(h.path(), None);
        let list = crate::headless_acct::accounts_with_library(&login, vec![]);
        let rows = crate::acct_remote::report_shapes::build_report_with_quota(&list, None, &report_windows(h.path(), None, NOW + 60_000));
        let row = &rows["accounts"][0];
        assert_eq!(row["email"], email.to_lowercase(), "無視窗版回報的帳號鍵是小寫的信箱");
        assert!(row["windows"].as_array().is_some_and(|w| !w.is_empty()), "額度窗要掛在同一列上：{rows}");
        assert!(lp.tick_at(0, h.path(), None, NOW + HOUR, &Failing(HttpFail::Timeout), &idle, &log));
        let fail = report_fail(h.path(), None, NOW + HOUR).expect("讀不到的原因");
        assert_eq!(fail.email, row["email"].as_str().unwrap(), "失敗原因的帳號鍵與回報的那一列相同");
    }
}
