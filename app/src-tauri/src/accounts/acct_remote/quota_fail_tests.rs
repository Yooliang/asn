//! #3196 的守門測試：額度讀不到的原因與最後成功時間，隨帳號回報帶給後台（只給目前登入的那個 Claude 帳號，沒有就原樣不動）。
use super::tests::{acct, codex};
use super::{report_shapes::*, *};
use crate::claude_report::Told;

fn fail_report(email: &str, fail: crate::claude_quota::QuotaFail, ok_at_ms: Option<i64>) -> crate::claude_quota::FailReport {
    crate::claude_quota::FailReport { email: email.into(), fail, ok_at_ms }
}

#[test]
fn 額度讀不到只帶給登入的那個_claude_帳號_沒有就原樣不動_每一份退路都帶() {
    use crate::claude_quota::QuotaFail;
    let codex_login = codex("a@x.test", "plus", "chatgpt");
    let list = [acct("a@x.test", true), acct("b@x.test", false)];
    let base = report_attempts(&list, Some(&codex_login), &HashMap::new(), &[], &[], &[]);
    let told = |fail| report_told(&list, Some(&codex_login), Told { fail, ..Default::default() });
    assert_eq!(told(None), base, "讀得到（沒有失敗）：回報跟以前逐字相同");
    // 2026-10-24T09:00:00Z
    let v = told(Some(fail_report("A@X.TEST", QuotaFail::Timeout, Some(1_792_832_400_000))));
    assert_eq!(v.len(), base.len(), "不多送一輪");
    for a in &v {
        let rows = a["accounts"].as_array().unwrap();
        let cur = rows.iter().find(|r| r["vendor"] == "claude" && r["email"] == "a@x.test").unwrap();
        assert_eq!(cur["quota_fail"], json!("timeout"), "email 大小寫不同也對得上；每一份（含退路）都帶");
        assert_eq!(cur["quota_ok_at"], json!("2026-10-24T09:00:00Z"), "最後成功時間：UTC、到秒");
        let other = rows.iter().find(|r| r["vendor"] == "claude" && r["email"] == "b@x.test").unwrap();
        assert!(other.get("quota_fail").is_none() && other.get("quota_ok_at").is_none(), "別的帳號不帶");
        // 最後一份退路只有 claude（沒有 codex 那列），所以不是每份都有
        assert!(rows.iter().filter(|r| r["vendor"] == "codex").all(|r| r.get("quota_fail").is_none()), "同 email 的 codex 不帶");
    }
    assert!(v.iter().any(|a| a["accounts"].as_array().unwrap().iter().any(|r| r["vendor"] == "codex")), "測試有涵蓋到 codex 那列");
    // 從沒成功過：只有原因，不寫最後成功時間
    let none_ok = told(Some(fail_report("a@x.test", QuotaFail::LoginExpired, None)));
    let cur = &none_ok[0]["accounts"][0];
    assert_eq!(cur["quota_fail"], json!("login_expired"));
    assert!(cur.get("quota_ok_at").is_none());
    // 對不上任何帳號：不帶
    assert_eq!(told(Some(fail_report("zzz@x.test", QuotaFail::Unavailable, None))), base);
    // 四種原因的線上寫法就是後台白名單的四個值
    let wire: Vec<_> = [QuotaFail::Timeout, QuotaFail::RateLimited, QuotaFail::LoginExpired, QuotaFail::Unavailable].iter().map(|f| f.wire()).collect();
    assert_eq!(wire, ["timeout", "rate_limited", "login_expired", "unavailable"]);
}

#[test]
fn 額度讀不到的鍵與其他旗標同一層_互不影響() {
    use crate::claude_quota::QuotaFail;
    let v = report_told(&[acct("a@x.test", true)], None, Told { login_failed: true, sub: (Some("a@x.test".into()), Sub::Lapsed), fail: Some(fail_report("a@x.test", QuotaFail::RateLimited, None)), ..Default::default() });
    let row = &v[0]["accounts"][0];
    assert_eq!((row["login_failed"].clone(), row["sub_state"].clone(), row["quota_fail"].clone()), (json!(true), json!("lapsed"), json!("rate_limited")), "三個旗標同在 accounts[] 的物件頂層");
    assert!(v[0].get("quota_fail").is_none(), "不在最外層");
}
