#[test]
fn 回報紀錄_失敗第一次記_之後一小時一筆_恢復記一筆_成功不記() {
    let mut l = ReportLog::new();
    let ok: Result<(), String> = Ok(());
    let bad: Result<(), String> = Err("acct_report HTTP 500".into());
    assert_eq!(l.line(&ok), None);
    let first = l.line(&bad).unwrap();
    assert!(first.contains("連續第 1 次") && first.contains("HTTP 500"), "{first}");
    for _ in 2..=12 {
        assert_eq!(l.line(&bad), None);
    }
    assert!(l.line(&bad).unwrap().contains("連續第 13 次"));
    assert_eq!(l.line(&ok).unwrap(), "帳號回報恢復（之前連續失敗 13 次）");
    assert_eq!(l.line(&ok), None);
    assert!(l.line(&bad).unwrap().contains("連續第 1 次"), "恢復後重新算");
}

#[test]
fn 後台丟掉壞帳號_只記一行筆數與原因代碼_不寫帳號原文() {
    assert_eq!(dropped_line(&json!({ "ok": true, "count": 2 })), None, "沒丟就不記");
    assert_eq!(dropped_line(&json!({ "ok": true, "dropped": [], "dropped_reasons": [] })), None);
    let l = dropped_line(&json!({ "ok": true, "count": 2, "dropped": ["claude/secret@x.test", "openai/o@x.test", ""], "dropped_reasons": ["bad_email", "bad_vendor", "bad_email"] })).unwrap();
    assert_eq!(l, "帳號回報有 3 筆被後台略過（原因：bad_email×2、bad_vendor×1），其餘照常收下");
    assert!(!l.contains("secret") && !l.contains("x.test") && !l.contains("claude"), "不寫原文：{l}");
    // 舊後台沒有 dropped_reasons、或帶了怪值：記成 other，不把後台給的字串原樣寫進 log
    let o = dropped_line(&json!({ "dropped": ["a", "b"], "dropped_reasons": ["BAD EMAIL\nx", 5] })).unwrap();
    assert_eq!(o, "帳號回報有 2 筆被後台略過（原因：other×2），其餘照常收下");
}

#[tokio::test]
async fn 收到_dropped_或錯誤_都不停用回報_下一輪照常() {
    // 成功但有 dropped：send_attempts 只送一次、回成功（不當失敗、不退一步重送）
    let sent = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
    let s2 = sent.clone();
    let attempts = vec![json!({ "accounts": [{ "vendor": "claude" }, { "vendor": "gemini" }] }), json!({ "accounts": [{ "vendor": "claude" }] })];
    let r = send_attempts(
        attempts,
        move |_| {
            s2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Ok::<Value, String>(json!({ "ok": true, "count": 1, "dropped": ["gemini/x"], "dropped_reasons": ["bad_email"] })) }
        },
        |_| panic!("成功不該有退一步的 log"),
    )
    .await;
    assert!(r.is_ok());
    assert_eq!(sent.load(std::sync::atomic::Ordering::SeqCst), 1);
    // 回報紀錄：成功（含有 dropped）不算失敗、不累計連續失敗
    let mut l = ReportLog::new();
    assert_eq!(l.line(&r), None);
    // 迴圈：每一輪不管回成功（有 dropped）或 400 都繼續跑下一輪（沒有任何「永久停用」的旗標）
    let n = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
    let n2 = n.clone();
    let tick = move || {
        let k = n2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        async move {
            if k % 2 == 0 { Ok(json!({ "ok": true, "dropped": ["x"] })) } else { Err("acct_report HTTP 400 bad_request".to_string()) }
        }
    };
    let run = report_loop(std::time::Duration::from_millis(1), std::time::Duration::from_millis(1), tick);
    let _ = tokio::time::timeout(std::time::Duration::from_millis(500), run).await;
    assert!(n.load(std::sync::atomic::Ordering::SeqCst) >= 4, "有 dropped 與 400 之後都還在跑");
}

#[tokio::test]
async fn 定時回報_失敗也繼續下一輪() {
    let n = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
    let n2 = n.clone();
    let tick = move || {
        let n3 = n2.clone();
        async move {
            n3.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Err::<(), String>("連不上".into())
        }
    };
    let run = report_loop(std::time::Duration::from_millis(1), std::time::Duration::from_millis(1), tick);
    let _ = tokio::time::timeout(std::time::Duration::from_millis(500), run).await;
    assert!(n.load(std::sync::atomic::Ordering::SeqCst) >= 3);
}

#[test]
fn 帳號回報在背景跑_不靠畫面() {
    let lib = crate::settings::src_scan::module_source("lib.rs");
    assert_eq!(lib.matches("acct_remote::report_loop(").count(), 1, "背景回報只開一條");
    let list = include_str!("../../../../ui/pages/list/list.js");
    assert!(!list.contains("accounts.report()"), "畫面不再定時回報，才不會和背景工作各打一次");
}

use super::*;

const U: &str = "11111111-2222-3333-4444-555555555555";

pub(super) fn acct(email: &str, current: bool) -> AccountInfo {
    AccountInfo { email: email.into(), plan: "max".into(), org: "ORG-SECRET".into(), current, saved: true, login_incomplete: false, usable_at_ms: None, plan_from: "" }
}

#[test]
fn 回報只有廠商_email_方案_使用中() {
    let v = build_report(&[acct("a@x.test", true), acct("b@x.test", false)], None);
    assert_eq!(v, json!({ "accounts": [
        { "vendor": "claude", "email": "a@x.test", "plan": "max", "current": true },
        { "vendor": "claude", "email": "b@x.test", "plan": "max", "current": false },
    ] }));
    assert!(!v.to_string().contains("ORG-SECRET"), "組織名稱不外送");
}

#[test]
fn 回報帶_grok_帳號庫_只有_email_與是否使用中_且總數不超過二十筆() {
    use crate::grok_accounts::GrokAccount;
    let g = |e: &str, cur: bool| GrokAccount { email: e.into(), current: cur, saved: true };
    let v = build_report_full(&[acct("a@x.test", true)], None, &HashMap::new(), &[g("g1@x.test", true), g("g2@x.test", false)]);
    assert_eq!(v["accounts"][1], json!({ "vendor": "grok", "email": "g1@x.test", "plan": "", "current": true }));
    assert_eq!(v["accounts"][2]["vendor"], "grok");
    assert_eq!(build_report_with_quota(&[acct("a@x.test", true)], None, &HashMap::new()), build_report_full(&[acct("a@x.test", true)], None, &HashMap::new(), &[]), "沒有 Grok 就和以前一樣");
    let many: Vec<_> = (0..30).map(|i| acct(&format!("c{i}@x.test"), false)).collect();
    let gs: Vec<_> = (0..30).map(|i| g(&format!("g{i}@x.test"), false)).collect();
    let n = build_report_full(&many, Some(&codex("c@x.test", "plus", "chatgpt")), &HashMap::new(), &gs)["accounts"].as_array().unwrap().len();
    assert!(n <= 20, "後端上限 20 筆，實際 {n}");
    assert!(!v.to_string().contains("token") && !v.to_string().contains("key"));
}

fn windows(five: u8, week: u8) -> Vec<Value> {
    vec![
        json!({ "name": "five_hour", "left_pct": five, "resets_at": "2026-10-24T14:00:00Z", "read_at": "2026-10-24T12:00:00Z" }),
        json!({ "name": "weekly", "left_pct": week, "resets_at": "2026-10-30T00:00:00Z", "read_at": "2026-10-24T12:00:00Z" }),
    ]
}

#[test]
fn 回報_claude_只帶額度窗_不再送舊四欄_codex_帶對得上的額度窗_grok_不帶_總數不超過二十筆() {
    use crate::grok_accounts::GrokAccount;
    let qs: HashMap<String, Vec<Value>> = (0..30).map(|i| (format!("u{i}@x.test"), windows(40, 70))).collect();
    let many: Vec<_> = (0..30).map(|i| acct(&format!("u{i}@x.test"), i == 0)).collect();
    let gs: Vec<_> = (0..30).map(|i| GrokAccount { email: format!("g{i}@x.test"), current: false, saved: true }).collect();
    let cw = vec![json!({ "name": "five_hour", "left_pct": 95, "resets_at": "2026-10-24T14:00:00Z", "read_at": "2026-10-24T12:00:00Z" })];
    let v = build_report_windows(&many, Some(&codex("c@x.test", "plus", "chatgpt")), &qs, &gs, &cw);
    let rows = v["accounts"].as_array().unwrap();
    assert!(rows.len() <= 20, "後端上限 20 筆，實際 {}", rows.len());
    let first = &rows[0];
    for k in ["five_hour_pct", "weekly_pct", "reset_at", "at", "five_reset_at", "week_reset_at"] {
        assert!(first.get(k).is_none(), "#1883 舊四欄不再送：{k}");
    }
    assert_eq!(first["windows"], json!(windows(40, 70)));
    let cx = rows.iter().find(|r| r["vendor"] == "codex").expect("要有 codex");
    assert_eq!(cx["windows"], json!(cw));
    assert!(cx.get("five_hour_pct").is_none(), "codex 不帶舊四欄");
    assert!(rows.iter().filter(|r| r["vendor"] == "grok").all(|r| r.get("windows").is_none()), "grok 不送額度");
    assert!(rows.iter().all(|r| r.get("windows").and_then(Value::as_array).map(|w| w.len()).unwrap_or(0) <= 4), "每筆最多 4 窗");
    // 沒有額度窗就跟以前一樣
    assert_eq!(build_report_windows(&many, Some(&codex("c@x.test", "plus", "chatgpt")), &HashMap::new(), &gs, &[]), build_report_full(&many, Some(&codex("c@x.test", "plus", "chatgpt")), &HashMap::new(), &gs));
}

fn gem(email: &str, current: bool) -> Value {
    json!({ "vendor": "gemini", "email": email, "plan": "Google AI Pro", "current": current,
            "windows": [{ "name": "weekly", "left_pct": 30, "resets_at": "2026-10-30T00:00:00Z", "read_at": "2026-10-24T12:00:00Z" }] })
}

#[test]
fn 回報帶_gemini_佔的名額從_claude_扣_總數不超過二十筆() {
    use crate::grok_accounts::GrokAccount;
    let many: Vec<_> = (0..30).map(|i| acct(&format!("u{i}@x.test"), i == 0)).collect();
    let gs: Vec<_> = (0..30).map(|i| GrokAccount { email: format!("g{i}@x.test"), current: false, saved: true }).collect();
    let gems: Vec<_> = (0..9).map(|i| gem(&format!("m{i}@x.test"), i == 0)).collect();
    let none: Vec<GrokAccount> = vec![];
    for grok in [gs.as_slice(), none.as_slice()] {
        let v = build_report_all(&many, Some(&codex("c@x.test", "plus", "chatgpt")), &HashMap::new(), grok, &[], &gems);
        let rows = v["accounts"].as_array().unwrap();
        assert_eq!(rows.len(), 20, "剛好塞滿 20 筆");
        let g: Vec<_> = rows.iter().filter(|r| r["vendor"] == "gemini").collect();
        assert_eq!(g.len(), crate::gemini_quota::MAX_REPORT);
        assert_eq!(*g[0], gems[0], "gemini 的列原樣送出（含額度窗）");
        assert!(rows.iter().any(|r| r["vendor"] == "codex"));
    }
    assert_eq!(build_report_all(&many, None, &HashMap::new(), &gs, &[], &[]), build_report_full(&many, None, &HashMap::new(), &gs), "沒有 gemini 就跟以前一樣");
}

#[test]
fn 回報退路_先拿掉_gemini_再送_還不行才只送_claude() {
    let list = [acct("a@x.test", true)];
    let cx = codex("c@x.test", "plus", "chatgpt");
    let at = report_attempts(&list, Some(&cx), &HashMap::new(), &[], &[], &[gem("m@x.test", true)]);
    let vendors = |v: &Value| v["accounts"].as_array().unwrap().iter().map(|r| r["vendor"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(at.iter().map(vendors).collect::<Vec<_>>(), vec![vec!["claude", "codex", "gemini"], vec!["claude", "codex"], vec!["claude"]]);
    // 沒有 gemini：跟以前一樣（有 codex 才多一個只送 Claude 的退路）
    assert_eq!(report_attempts(&list, Some(&cx), &HashMap::new(), &[], &[], &[]).iter().map(vendors).collect::<Vec<_>>(), vec![vec!["claude", "codex"], vec!["claude"]]);
    assert_eq!(report_attempts(&list, None, &HashMap::new(), &[], &[], &[]).len(), 1);
}

#[tokio::test]
async fn 還沒部署的_relay_退回_gemini_時_claude_與_codex_照樣送上去() {
    let list = [acct("a@x.test", true)];
    let cx = codex("c@x.test", "plus", "chatgpt");
    let attempts = report_attempts(&list, Some(&cx), &HashMap::new(), &[], &[], &[gem("m@x.test", true)]);
    let sent = std::sync::Arc::new(Mutex::new(Vec::<Value>::new()));
    let s2 = sent.clone();
    let mut logs = vec![];
    // 模擬舊 relay：有 gemini 整份以 400 退回，其他照收
    let r = send_attempts(
        attempts,
        move |body| {
            let s2 = s2.clone();
            async move {
                s2.lock().unwrap().push(body.clone());
                if body.to_string().contains("\"gemini\"") {
                    Err("acct_report HTTP 400 bad_request".to_string())
                } else {
                    Ok(json!({ "ok": true }))
                }
            }
        },
        |l| logs.push(l),
    )
    .await;
    assert!(r.is_ok());
    let sent = sent.lock().unwrap();
    assert_eq!(sent.len(), 2, "只多送一次");
    let ok = &sent[1];
    assert!(ok["accounts"].as_array().unwrap().iter().any(|r| r["vendor"] == "codex"), "拿掉的只有 gemini，codex 不能跟著掉");
    assert!(ok["accounts"].as_array().unwrap().iter().any(|r| r["vendor"] == "claude"));
    assert_eq!(logs.len(), 1, "退一步記一行");
    assert!(logs[0].contains("400") && logs[0].contains("拿掉 gemini 再送"), "{logs:?}");
}

fn three_attempts() -> Vec<Value> {
    let list = [acct("a@x.test", true)];
    let cx = codex("c@x.test", "plus", "chatgpt");
    report_attempts(&list, Some(&cx), &HashMap::new(), &[], &[], &[gem("m@x.test", true)])
}

/// 每次都回同一個錯誤，回（送了幾次, log 行）
async fn count_sends(err: &str) -> (usize, Vec<String>, Result<Value, String>) {
    let n = std::sync::Arc::new(Mutex::new(0usize));
    let n2 = n.clone();
    let err = err.to_string();
    let mut logs = vec![];
    let r = send_attempts(
        three_attempts(),
        move |_| {
            let (n2, err) = (n2.clone(), err.clone());
            async move {
                *n2.lock().unwrap() += 1;
                Err::<Value, String>(err)
            }
        },
        |l| logs.push(l),
    )
    .await;
    let sent = *n.lock().unwrap();
    (sent, logs, r)
}

#[tokio::test]
async fn 一直回_400_才一路退到只送_claude_每步記拿掉的廠牌() {
    assert_eq!(three_attempts().len(), 3);
    let (sent, logs, r) = count_sends("acct_report HTTP 400 bad_request").await;
    assert_eq!(sent, 3);
    assert_eq!(r, Err("acct_report HTTP 400 bad_request".to_string()), "全部失敗回最後一個錯誤");
    assert_eq!(logs.len(), 2, "{logs:?}");
    assert!(logs[0].contains("拿掉 gemini 再送"), "{logs:?}");
    assert!(logs[1].contains("拿掉 codex 再送"), "{logs:?}");
    assert!(logs.iter().all(|l| l.contains("HTTP 400")));
}

#[tokio::test]
async fn 網路錯_5xx_401_404_只送一次不退步() {
    for err in ["acct_report 連線失敗：timed out", "acct_report HTTP 500", "acct_report HTTP 503 unavailable", "acct_report HTTP 401 unauthorized", "acct_report HTTP 404 not_found", "acct_report HTTP 4001"] {
        let (sent, logs, r) = count_sends(err).await;
        assert_eq!(sent, 1, "{err}：不能換內容連送");
        assert!(logs.is_empty(), "{err}");
        assert_eq!(r, Err(err.to_string()));
    }
}

#[test]
fn 回報_codex_額度窗只在帳號跟目前登入對得上才帶() {
    let d = tempfile::tempdir().unwrap();
    let now = 1_792_843_200_000_i64; // 2026-10-24T12:00:00Z
    let rl = json!({ "rateLimits": { "primary": { "usedPercent": 5, "windowDurationMins": 300, "resetsAt": 1_792_850_400 }, "secondary": { "usedPercent": 1, "windowDurationMins": 10080, "resetsAt": 1_793_000_000 } } });
    crate::codex_quota::save(d.path(), "me@x.test", &crate::codex_quota::windows_from_rate_limits(&rl, now), now).unwrap();
    let mine = crate::codex_quota::windows_for(d.path(), "me@x.test", now);
    let v = build_report_windows(&[], Some(&codex("me@x.test", "plus", "chatgpt")), &HashMap::new(), &[], &mine);
    assert_eq!(v["accounts"][0]["windows"][0]["left_pct"], 95, "用掉 5% 剩 95%");
    assert_eq!(v["accounts"][0]["windows"][1]["name"], "weekly");
    let other = crate::codex_quota::windows_for(d.path(), "other@x.test", now);
    let v = build_report_windows(&[], Some(&codex("other@x.test", "plus", "chatgpt")), &HashMap::new(), &[], &other);
    assert!(v["accounts"][0].get("windows").is_none(), "換了帳號：舊帳號的額度不帶");
}

#[test]
fn 指令的廠商只認_claude_與_grok_其他一律拒絕() {
    let row = |v: &str| json!({ "id": U, "requested_by": "H", "vendor": v, "email": "b@x.test" });
    assert!(parse_pending(&row("claude")).is_ok() && parse_pending(&row("grok")).is_ok());
    for bad in ["codex", "gemini", "", "GROK", "claude "] {
        assert!(parse_pending(&row(bad)).is_err(), "{bad}");
    }
    assert_eq!(row_vendor(&row("grok")), "grok");
    assert_eq!(row_vendor(&row("claude")), "claude");
}

pub(super) fn codex(email: &str, plan: &str, mode: &str) -> CodexLogin {
    CodexLogin { email: email.into(), plan: plan.into(), mode: mode.into() }
}

#[test]
fn 回報帶_codex_目前登入_且不含任何憑證類欄位() {
    let v = build_report(&[acct("a@x.test", true)], Some(&codex(" C@X.test ", "plus", "chatgpt")));
    assert_eq!(v["accounts"][1], json!({ "vendor": "codex", "email": "c@x.test", "plan": "plus", "current": true }));
    // 守門：每一列的鍵只准是這四個；整份內容不出現 token／key／secret 類字樣
    for r in v["accounts"].as_array().unwrap() {
        let mut keys: Vec<&String> = r.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(keys, ["current", "email", "plan", "vendor"]);
    }
    let low = v.to_string().to_lowercase();
    for bad in ["token", "secret", "api_key", "apikey", "password", "refresh", "account_id", "mode"] {
        assert!(!low.contains(bad), "回報不該含 {bad}");
    }
}

#[test]
fn codex_沒登入_或_api_金鑰模式_或_email_壞掉_就不放() {
    let base = build_report(&[acct("a@x.test", true)], None);
    assert_eq!(base["accounts"].as_array().unwrap().len(), 1);
    for c in [codex("", "", "api_key"), codex("c@x.test", "plus", "api_key"), codex("", "", "chatgpt"), codex("壞", "", "chatgpt")] {
        assert_eq!(build_report(&[acct("a@x.test", true)], Some(&c)), base);
    }
}

#[test]
fn 合計不超過_20_筆_且_codex_方案字串被清乾淨() {
    let many: Vec<AccountInfo> = (0..25).map(|i| acct(&format!("u{i}@x.test"), i == 0)).collect();
    let v = build_report(&many, Some(&codex("c@x.test", &format!("p\nl{}", "x".repeat(40)), "chatgpt")));
    let rows = v["accounts"].as_array().unwrap();
    assert_eq!(rows.len(), 20);
    assert_eq!(rows[19]["vendor"], "codex");
    let plan = rows[19]["plan"].as_str().unwrap();
    assert!(plan.chars().count() <= 30 && !plan.contains('\n'));
}

#[test]
fn 待辦格式檢查() {
    let ok = json!({ "id": U, "requested_by": "H", "vendor": "claude", "email": " B@X.test " });
    assert_eq!(parse_pending(&ok), Ok((U.into(), "b@x.test".into(), "H".into())));
    for bad in [
        json!({ "id": "x", "requested_by": "H", "vendor": "claude", "email": "b@x.test" }),
        json!({ "id": U, "requested_by": "H H", "vendor": "claude", "email": "b@x.test" }),
        json!({ "id": U, "requested_by": "H", "vendor": "codex", "email": "b@x.test" }),
        json!({ "id": U, "requested_by": "H", "vendor": "claude", "email": "../x" }),
        json!({ "id": U, "requested_by": "H", "vendor": "claude" }),
    ] {
        assert!(parse_pending(&bad).is_err(), "{bad}");
    }
}

fn taken_with(id: &str, email: &str) -> HashMap<String, (String, Instant)> {
    let mut m = HashMap::new();
    m.insert(id.to_string(), (email.to_string(), Instant::now()));
    m
}

#[test]
fn 沒確認不切換_確認了才切_每個編號只處理一次() {
    let mut m = taken_with(U, "b@x.test");
    let mut called = vec![];
    let r = decide(&mut m, U, false, |e| {
        called.push(e.to_string());
        Ok("x".into())
    });
    assert_eq!(r, Some(("denied", "對方電腦上的使用者沒有同意".into())));
    assert!(called.is_empty(), "沒同意就不碰檔案");
    assert!(decide(&mut m, U, true, |_| Ok("x".into())).is_none(), "編號已用掉");

    let mut m = taken_with(U, "b@x.test");
    let r = decide(&mut m, U, true, |e| {
        called.push(e.to_string());
        Ok("切換好了".into())
    });
    assert_eq!(r, Some(("ok", "切換好了".into())));
    assert_eq!(called, vec!["b@x.test"]);
    assert!(decide(&mut m, U, true, |_| Ok("again".into())).is_none(), "不能重播");
}

#[test]
fn 切換失敗回報原因() {
    let mut m = taken_with(U, "b@x.test");
    assert_eq!(decide(&mut m, U, true, |_| Err("找不到這個帳號".into())), Some(("failed", "找不到這個帳號".into())));
}

#[test]
fn 遠端切到登入不完整的帳號_回報失敗原因_本機登入沒動() {
    let d = tempfile::tempdir().unwrap();
    let h = d.path().to_path_buf();
    let login = |uuid: &str, email: &str, cred: &str| {
        std::fs::create_dir_all(h.join(".claude")).unwrap();
        std::fs::write(h.join(".claude").join(".credentials.json"), cred).unwrap();
        std::fs::write(h.join(".claude.json"), format!(r#"{{"oauthAccount":{{"accountUuid":"{uuid}","emailAddress":"{email}"}}}}"#)).unwrap();
        claude_accounts::save_current(&h).unwrap();
    };
    login("u-b", "b@x.test", r#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-B"}}"#);
    login("u-a", "a@x.test", r#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-A","refreshToken":"FAKE-REFRESH-A"}}"#);
    let before = std::fs::read(h.join(".claude").join(".credentials.json")).unwrap();
    let mut m = taken_with(U, "b@x.test");
    // 跟正式的 claude_accounts::local_switch 一樣走 switch_to → switch_impl
    let r = decide(&mut m, U, true, |e| claude_accounts::switch_to(&h, e).map(|o| o.notice).map_err(|e| e.to_string()));
    assert_eq!(r, Some(("failed", claude_accounts::INCOMPLETE_LOGIN_MSG.to_string())));
    assert_eq!(std::fs::read(h.join(".claude").join(".credentials.json")).unwrap(), before);
}

#[test]
fn 回報_上次確認可用_有才帶_utc_到秒() {
    // #1512 C2：後台只收「YYYY-MM-DDTHH:MM:SSZ」
    let mut ok = acct("b@x.test", false);
    ok.usable_at_ms = Some(1_763_193_900_123);
    let v = build_report(&[acct("a@x.test", true), ok], None);
    assert!(v["accounts"][0].get("usable_at").is_none(), "沒記過：不帶");
    assert_eq!(v["accounts"][1]["usable_at"], json!("2025-11-15T08:05:00Z"));
}

#[test]
fn 回報只對登入不完整的帳號多帶布林() {
    let mut bad = acct("b@x.test", false);
    bad.login_incomplete = true;
    let v = build_report(&[acct("a@x.test", true), bad], None);
    assert!(v["accounts"][0].get("login_incomplete").is_none(), "正常帳號不多帶欄位");
    assert_eq!(v["accounts"][1]["login_incomplete"], json!(true));
}

#[test]
fn 登入失效只標使用中的_claude_那列_沒失效原樣不動() {
    let mut bad = acct("b@x.test", false);
    bad.login_incomplete = true;
    let list = [acct("a@x.test", true), bad];
    let base = report_attempts(&list, None, &HashMap::new(), &[], &[], &[]);
    assert_eq!(with_login_failed(base.clone(), false), base, "沒失效不多帶欄位");
    let v = with_login_failed(base.clone(), true);
    assert_eq!(v.len(), base.len() * 2, "帶旗標的在前、原版當退路在後");
    assert_eq!(v[0]["accounts"][0]["login_failed"], json!(true));
    assert!(v[0]["accounts"][1].get("login_failed").is_none(), "非使用中的不標");
    assert_eq!(v[0]["accounts"][1]["login_incomplete"], json!(true), "登入不完整照樣一起帶");
    assert!(v[1]["accounts"][0].get("login_failed").is_none(), "退路是原版");
}

#[test]
fn 訂閱狀態只帶給登入的那個帳號_unknown_不帶_大小寫不分() {
    let list = [acct("a@x.test", true), acct("b@x.test", false)];
    let base = report_attempts(&list, None, &HashMap::new(), &[], &[], &[]);
    let lapsed = with_sub_state(base.clone(), Some("A@X.TEST"), Sub::Lapsed);
    assert_eq!(lapsed[0]["accounts"][0]["sub_state"], json!("lapsed"), "email 大小寫不同也對得上");
    assert!(lapsed[0]["accounts"][1].get("sub_state").is_none(), "非使用中的不帶");
    let active = with_sub_state(base.clone(), Some("a@x.test"), Sub::Active);
    assert_eq!(active[0]["accounts"][0]["sub_state"], json!("active"));
    assert!(active[0]["accounts"][1].get("sub_state").is_none());
    assert_eq!(with_sub_state(base.clone(), Some("a@x.test"), Sub::Unknown), base, "Unknown 不帶，後台沿用上次的值");
    assert_eq!(with_sub_state(base.clone(), None, Sub::Lapsed), base, "沒有登入帳號不帶");
    assert_eq!(with_sub_state(base.clone(), Some("zzz@x.test"), Sub::Lapsed), base, "對不上任何帳號不帶");
}

#[test]
fn 訂閱狀態鍵的位置與後台讀的一致_同一層_只在_claude_列() {
    // 後台（feat/1646-d-flag：account_switch.ts 的 a.sub_state、asn_relay_acct_report 的 v_row->'sub_state'）
    // 從 accounts[] 每個物件的頂層讀，與 login_failed、usable_at 同層，值為 active／lapsed／unknown 字串
    let mut a = acct("a@x.test", true);
    a.usable_at_ms = Some(1_700_000_000_000);
    let codex_login = codex("a@x.test", "plus", "chatgpt");
    let full = build_report_all(&[a], Some(&codex_login), &HashMap::new(), &[], &[], &[]);
    let v = with_sub_state(with_login_failed(vec![full], true), Some("a@x.test"), Sub::Lapsed);
    let rows = v[0]["accounts"].as_array().unwrap();
    let claude = rows.iter().find(|r| r["vendor"] == "claude").unwrap();
    assert_eq!(claude["sub_state"], json!("lapsed"));
    assert_eq!(claude["login_failed"], json!(true));
    assert!(claude.get("usable_at").is_some(), "同層還有 usable_at");
    assert!(["active", "lapsed", "unknown"].contains(&claude["sub_state"].as_str().unwrap()));
    assert!(v[0].get("sub_state").is_none(), "不在最外層");
    let other = rows.iter().find(|r| r["vendor"] == "codex").unwrap();
    assert!(other.get("sub_state").is_none(), "只有 claude 那列（同 email 的 codex 不帶）");
}

#[tokio::test]
async fn 舊後台因多了登入失效欄位退回_400_時_退路送原版_回報不整份失敗() {
    let list = [acct("a@x.test", true)];
    let attempts = with_login_failed(report_attempts(&list, None, &HashMap::new(), &[], &[], &[]), true);
    let sent = std::sync::Arc::new(Mutex::new(vec![]));
    let s2 = sent.clone();
    let r = send_attempts(attempts, move |body| {
        let s = s2.clone();
        async move {
            let has = body["accounts"][0].get("login_failed").is_some();
            s.lock().unwrap().push(has);
            if has { Err("acct_report HTTP 400 bad_request".to_string()) } else { Ok(json!({ "ok": true })) }
        }
    }, |_| {}).await;
    assert!(r.is_ok());
    assert_eq!(*sent.lock().unwrap(), vec![true, false]);
}

#[test]
fn 沒取走過的編號不能憑空切換() {
    let mut m = HashMap::new();
    assert!(decide(&mut m, U, true, |_| panic!("不該被呼叫")).is_none());
}

#[test]
fn 設定_預設需要確認_可改成信任自己() {
    let d = tempfile::tempdir().unwrap();
    assert!(!trust_own(d.path()));
    set_trust_own(d.path(), true).unwrap();
    assert!(trust_own(d.path()));
    set_trust_own(d.path(), false).unwrap();
    assert!(!trust_own(d.path()));
    std::fs::write(prefs_path(d.path()), "{壞掉").unwrap();
    assert!(!trust_own(d.path()), "壞掉就用預設（要確認）");
}

/// 本機假後端：依動作名回罐頭內容（pending 依序取），記下每個請求（只連 127.0.0.1）
pub(super) fn fake_server(pending: Vec<Value>) -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    let seen = std::sync::Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    let q = std::sync::Arc::new(Mutex::new(std::collections::VecDeque::from(pending)));
    std::thread::spawn(move || {
        for c in l.incoming() {
            let Ok(mut c) = c else { break };
            let mut buf = vec![0u8; 16384];
            let n = c.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = if req.starts_with("POST /relay?action=acct_switch_pending") {
                json!({ "requests": q.lock().unwrap().pop_front().map(|r| vec![r]).unwrap_or_default() }).to_string()
            } else {
                r#"{"ok":true}"#.to_string()
            };
            s2.lock().unwrap().push(req);
            let _ = write!(c, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    (url, seen)
}
fn login(home: &Path, uuid: &str, email: &str, tag: &str) {
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    std::fs::write(home.join(".claude").join(".credentials.json"), format!(r#"{{"claudeAiOauth":{{"accessToken":"FAKE-{tag}","refreshToken":"FAKE-REFRESH-{tag}","subscriptionType":"max"}}}}"#)).unwrap();
    std::fs::write(home.join(".claude.json"), format!("{{\n  \"oauthAccount\": {{\n    \"accountUuid\": \"{uuid}\",\n    \"emailAddress\": \"{email}\"\n  }}\n}}\n")).unwrap();
}

#[tokio::test]
async fn 端到端_取走待辦_沒同意不切_同意才切_回報結果_不能重播() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let h = home.path().to_path_buf();
    login(&h, "u-a", "a@x.test", "A");
    claude_accounts::save_current(&h).unwrap();
    login(&h, "u-b", "b@x.test", "B");
    claude_accounts::save_current(&h).unwrap();
    login(&h, "u-a", "a@x.test", "A2");
    let cred = |h: &Path| std::fs::read_to_string(h.join(".claude").join(".credentials.json")).unwrap();
    let before = cred(&h);

    let u2 = "22222222-2222-3333-4444-555555555555";
    let u3 = "33333333-2222-3333-4444-555555555555";
    let row = |id: &str, vendor: &str| json!({ "id": id, "requested_by": "H", "vendor": vendor, "email": "b@x.test" });
    let (url, seen) = fake_server(vec![row(U, "claude"), row(u2, "codex"), row(u3, "claude")]);
    let relay = Relay::new(url, "secret-key".into(), "W".into(), "W-ASN".into());
    let sw = |h: std::path::PathBuf| move |e: &str| claude_accounts::switch_to(&h, e).map(|o| o.notice).map_err(|e| e.to_string());

    // 1. 取走：合格的進待辦、要確認
    let p = pending(&relay, data.path()).await.unwrap();
    assert_eq!(p, vec![Pending { id: U.into(), email: "b@x.test".into(), requested_by: "H".into(), needs_confirm: true, vendor: "claude".into() }]);
    // 2. 沒同意：不碰檔案，回報 denied
    assert!(apply_with(&relay, data.path(), U.into(), false, sw(h.clone())).await.is_err());
    assert_eq!(cred(&h), before, "沒同意就不切");
    // 3. 格式不對（廠商不是 claude）的指令，當場回報失敗
    assert!(pending(&relay, data.path()).await.unwrap().is_empty());
    // 4. 同意：切換成功
    let p = pending(&relay, data.path()).await.unwrap();
    assert_eq!(p[0].id, u3);
    let ok = apply_with(&relay, data.path(), u3.into(), true, sw(h.clone())).await.unwrap();
    assert_eq!(ok["status"], "ok");
    assert!(cred(&h).contains("FAKE-B"), "已切到 b");
    // 5. 不能重播；沒取走過的編號也不行
    assert!(apply_with(&relay, data.path(), u3.into(), true, sw(h.clone())).await.is_err());
    assert!(apply_with(&relay, data.path(), U.into(), true, sw(h.clone())).await.is_err());

    let reqs = seen.lock().unwrap().clone();
    let results: Vec<&String> = reqs.iter().filter(|r| r.starts_with("POST /relay?action=acct_switch_result")).collect();
    assert_eq!(results.len(), 3, "denied、failed(格式不對)、ok 各回報一次");
    assert!(results[0].contains(r#""status":"denied""#) && results[0].contains(U));
    assert!(results[1].contains(r#""status":"failed""#) && results[1].contains(u2));
    assert!(results[2].contains(r#""status":"ok""#) && results[2].contains(u3));
    assert!(reqs.iter().all(|r| !r.contains("FAKE-")), "送出去的請求裡沒有任何權杖");
    assert!(reqs.iter().all(|r| r.to_lowercase().contains("x-relay-key: secret-key")));
}

#[cfg(term_host)]
#[tokio::test]
async fn _6223_帳號切換_連線叫醒秒級收到_斷線照輪詢_沒確認的不切_總開關關著整輪不取() {
    use crate::link_run_tests::cmd::{command, Way, ACCT_WAKE};
    let _turn = ACCT_WAKE.lock().await;
    let data = tempfile::tempdir().unwrap();
    let remote = |on: bool| crate::bridge::update_settings(data.path(), |s| s.allow_remote_launch = on).unwrap();
    remote(true);
    let row = |n: u8| json!({ "id": format!("66666666-6223-4333-8444-00000000000{n}"), "requested_by": "H", "vendor": "claude", "email": "b@x.test" });
    let (url, seen) = fake_server(vec![row(1), row(2), row(3), row(4)]);
    let relay = std::sync::Arc::new(Relay::new(url, "k".into(), "W".into(), "W-ASN".into()));
    let task = tokio::spawn(run_incoming_gated(relay, data.path().to_path_buf(), ASK_NO_SCREEN, |_| {}, || {}, crate::headless_acct::gate_of(data.path().to_path_buf(), |_| {})));
    let of = |action: &str| seen.lock().unwrap().iter().filter(|r| r.starts_with(&format!("POST /relay?action={action}"))).cloned().collect::<Vec<_>>();
    let refused = |want: usize| {
        let of = &of;
        async move {
            let t0 = Instant::now();
            while of("acct_switch_result").len() < want && t0.elapsed() < Duration::from_secs(10) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let results = of("acct_switch_result");
            assert_eq!(results.len(), want);
            assert!(results.iter().all(|r| r.contains(HEADLESS_NO_CONFIRM) && r.contains(r#""status":"failed""#)), "沒有本人簽章、也沒人確認：不切，回報失敗");
        }
    };
    refused(1).await;
    let _link = command(Way::Link, "acct_switch", |ring| crate::bell::wake_acct(ring, &INCOMING_WAKE)).await;
    refused(2).await;
    let wakes = |ring: &crate::bell::Ring| {
        if crate::bell::ring_actions(ring).contains(&crate::bell::BellAction::WakeAcctSwitch) {
            INCOMING_WAKE.notify_one();
        }
    };
    let _bell = command(Way::Bell, "acct_switch", wakes).await;
    refused(3).await;
    remote(false);
    for way in Way::BOTH {
        let _line = command(way, "acct_switch", wakes).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!((of("acct_switch_pending").len(), of("acct_switch_result").len()), (3, 3), "{way:?}：總開關關著整輪不取");
    }
    task.abort();
}

#[tokio::test]
async fn 信任自己的設備_不用確認也會切() {
    // 待辦表 TAKEN 是全域的，跟上一個測試平行跑時不能共用同一個編號（會被對方取走）
    const U4: &str = "44444444-2222-3333-4444-555555555555";
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let h = home.path().to_path_buf();
    login(&h, "u-a", "a@x.test", "A");
    claude_accounts::save_current(&h).unwrap();
    login(&h, "u-b", "b@x.test", "B");
    claude_accounts::save_current(&h).unwrap();
    login(&h, "u-a", "a@x.test", "A");
    set_trust_own(data.path(), true).unwrap();
    let (url, _seen) = fake_server(vec![json!({ "id": U4, "requested_by": "H", "vendor": "claude", "email": "b@x.test" })]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let p = pending(&relay, data.path()).await.unwrap();
    assert!(!p[0].needs_confirm);
    let h2 = h.clone();
    apply_with(&relay, data.path(), U4.into(), false, move |e| claude_accounts::switch_to(&h2, e).map(|o| o.notice).map_err(|e| e.to_string())).await.unwrap();
    assert!(std::fs::read_to_string(h.join(".claude").join(".credentials.json")).unwrap().contains("FAKE-B"));
}

// ---- 同帳號簽章的指令不用在本機按確認（#300 第 1、2 項）----
#[test]
fn 要不要確認_只有信任自己或_信任簽章且指令有簽章_才免() {
    assert!(needs_confirm(false, false, false));
    assert!(needs_confirm(false, false, true), "信任簽章關掉：有簽章也要確認");
    assert!(needs_confirm(false, true, false), "沒簽章：照舊要確認");
    assert!(!needs_confirm(false, true, true));
    assert!(!needs_confirm(true, false, false), "信任自己的設備照舊");
}

#[test]
fn 設定_信任簽章預設開_寫一項不會洗掉另一項_壞檔用預設() {
    let d = tempfile::tempdir().unwrap();
    assert!(trust_signed(d.path()) && !trust_own(d.path()));
    set_trust_own(d.path(), true).unwrap();
    assert!(trust_own(d.path()) && trust_signed(d.path()));
    set_trust_signed(d.path(), false).unwrap();
    assert!(trust_own(d.path()) && !trust_signed(d.path()), "兩項各自保留");
    set_trust_own(d.path(), false).unwrap();
    assert!(!trust_own(d.path()) && !trust_signed(d.path()));
    std::fs::write(prefs_path(d.path()), "{壞掉").unwrap();
    assert!(!trust_own(d.path()) && trust_signed(d.path()), "壞檔用預設：自己的設備要確認、簽章的免");
    set_trust_signed(d.path(), false).unwrap();
    assert!(!trust_signed(d.path()), "壞檔也能重新寫入");
}

pub(super) fn switch_to_home(h: &std::path::Path) -> impl FnOnce(&str) -> Result<String, String> + Send + 'static {
    let h = h.to_path_buf();
    move |e: &str| claude_accounts::switch_to(&h, e).map(|o| o.notice).map_err(|e| e.to_string())
}
pub(super) fn two_accounts() -> tempfile::TempDir {
    let home = tempfile::tempdir().unwrap();
    let h = home.path();
    login(h, "u-a", "a@x.test", "A");
    claude_accounts::save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B");
    claude_accounts::save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A");
    home
}
pub(super) fn creds(h: &Path) -> String {
    std::fs::read_to_string(h.join(".claude").join(".credentials.json")).unwrap()
}

#[tokio::test]
async fn 後端標了簽章的指令_預設不用確認就切_重播和沒取走過的編號被拒() {
    const S1: &str = "55555555-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (url, seen) = fake_server(vec![json!({ "id": S1, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true })]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let p = pending(&relay, data.path()).await.unwrap();
    assert!(!p[0].needs_confirm, "簽章指令預設免確認");
    // 偽造：另一個沒取走過的編號，即使呼叫端說已確認也不能切
    let forged = "66666666-2222-3333-4444-555555555555";
    assert!(apply_with(&relay, data.path(), forged.into(), true, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"), "偽造編號沒動到檔案");
    // 本人簽章：沒按確認（confirmed=false）也切
    apply_with(&relay, data.path(), S1.into(), false, switch_to_home(home.path())).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"));
    // 重放：同一個編號第二次被拒，檔案不再被碰
    login(home.path(), "u-a", "a@x.test", "A");
    assert!(apply_with(&relay, data.path(), S1.into(), false, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"), "重放不會再切");
    assert!(!is_signed(S1), "處理過的編號從簽章表拿掉");
    let reqs = seen.lock().unwrap().clone();
    assert_eq!(reqs.iter().filter(|r| r.starts_with("POST /relay?action=acct_switch_result")).count(), 1, "只回報一次");
}

#[tokio::test]
async fn 沒簽章_簽章為假_簽章不是布林_一律照舊要確認() {
    let ids = ["77777777-2222-3333-4444-555555555555", "88888888-2222-3333-4444-555555555555", "99999999-2222-3333-4444-555555555555", "aaaaaaaa-2222-3333-4444-555555555555"];
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let base = |id: &str| json!({ "id": id, "requested_by": "P", "vendor": "claude", "email": "b@x.test" });
    let mut rows = vec![base(ids[0])];
    let mut f = base(ids[1]);
    f["signed"] = json!(false);
    rows.push(f);
    let mut t = base(ids[2]);
    t["signed"] = json!("true");
    rows.push(t);
    let mut n = base(ids[3]);
    n["signed"] = json!(1);
    rows.push(n);
    let (url, _seen) = fake_server(rows);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let mut p = vec![];
    for _ in 0..4 { p.extend(pending(&relay, data.path()).await.unwrap()); }   // 假後端一次回一筆
    assert_eq!(p.len(), 4);
    assert!(p.iter().all(|x| x.needs_confirm), "沒簽章、簽章為 false、字串或數字都要確認");
    for id in ids {
        assert!(apply_with(&relay, data.path(), id.into(), false, switch_to_home(home.path())).await.is_err(), "{id}");
    }
    assert!(creds(home.path()).contains("FAKE-A"), "沒有任何一筆切換");
}

#[tokio::test]
async fn 沒允許切換帳號_別台送來的一律拒絕_回報原因_不交給畫面() {
    // 舊設定兩個都關＝不允許（#371）；簽章的也一樣擋
    const S2: &str = "bbbbbbbb-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    set_trust_signed(data.path(), false).unwrap();
    assert!(!allow_switch(data.path()));
    let (url, seen) = fake_server(vec![json!({ "id": S2, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true })]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let p = pending(&relay, data.path()).await.unwrap();
    assert!(p.is_empty(), "不交給畫面確認");
    let reqs = seen.lock().unwrap().clone();
    assert!(reqs.iter().any(|r| r.contains("acct_switch_result") && r.contains(S2) && r.contains("denied") && r.contains(NOT_ALLOWED)), "{reqs:?}");
    assert!(apply_with(&relay, data.path(), S2.into(), true, switch_to_home(home.path())).await.is_err(), "已經拒絕過，按確認也不切");
    assert!(creds(home.path()).contains("FAKE-A"));
}

#[test]
fn 允許切換帳號_預設開_舊的兩個有一個開就算允許_新設定優先() {
    let d = tempfile::tempdir().unwrap();
    assert!(allow_switch(d.path()), "沒存過＝舊的簽章免確認預設開＝允許");
    set_trust_signed(d.path(), false).unwrap();
    assert!(!allow_switch(d.path()), "舊的兩個都關＝不允許");
    set_trust_own(d.path(), true).unwrap();
    assert!(allow_switch(d.path()), "舊的信任自己的設備開＝允許");
    set_allow_switch(d.path(), false).unwrap();
    assert!(!allow_switch(d.path()), "存過新設定就照新設定");
    set_allow_switch(d.path(), true).unwrap();
    set_trust_own(d.path(), false).unwrap();
    assert!(allow_switch(d.path()));
    std::fs::write(prefs_path(d.path()), "{壞掉").unwrap();
    assert!(!allow_switch(d.path()), "壞檔隔離後算不允許");
}

#[tokio::test]
async fn 允許切換帳號_沒簽章的照舊要確認_簽章的直接切() {
    // 方案 A（#371）：允許只放行本人簽章的；沒簽章的要不要免確認是 #300，還沒定
    const U2: &str = "fa371000-2222-3333-4444-555555555555";   // 自己一個編號：META 是全域的，跟別的測試共用編號會讀到人家的簽章（並行時偶發失敗）
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    set_allow_switch(data.path(), true).unwrap();
    let (url, _seen) = fake_server(vec![json!({ "id": U2, "requested_by": "P", "vendor": "claude", "email": "b@x.test" })]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let p = pending(&relay, data.path()).await.unwrap();
    assert!(p[0].needs_confirm, "沒簽章：要在這台按確認");
    assert!(apply_with(&relay, data.path(), U2.into(), false, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"));
}

#[tokio::test]
async fn 簽章只認那個編號_同一批的沒簽章指令仍要確認() {
    const S3: &str = "cccccccc-2222-3333-4444-555555555555";
    const N3: &str = "dddddddd-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (url, _seen) = fake_server(vec![
        json!({ "id": S3, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true }),
        json!({ "id": N3, "requested_by": "Q", "vendor": "claude", "email": "b@x.test" }),
    ]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let mut p = pending(&relay, data.path()).await.unwrap();
    p.extend(pending(&relay, data.path()).await.unwrap());
    assert!(!p.iter().find(|x| x.id == S3).unwrap().needs_confirm);
    assert!(p.iter().find(|x| x.id == N3).unwrap().needs_confirm);
    assert!(apply_with(&relay, data.path(), N3.into(), false, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"));
}

// ---- 頻率上限、本機日誌、待辦存檔（#302 補齊）----
#[test]
fn 簽章自動切換_同一小時最多三次_過了一小時才恢復() {
    let d = tempfile::tempdir().unwrap();
    let t0 = 1_000_000_000_000u64;
    assert!(auto_allowed(d.path(), t0));
    for i in 0..AUTO_MAX_PER_HOUR as u64 {
        assert!(auto_allowed(d.path(), t0 + i), "第 {i} 次還可以");
        auto_record(d.path(), t0 + i);
    }
    assert!(!auto_allowed(d.path(), t0 + 10), "滿了");
    assert!(!auto_allowed(d.path(), t0 + AUTO_WINDOW_MS - 1));
    assert!(auto_allowed(d.path(), t0 + AUTO_WINDOW_MS + 3), "一小時後前面的算過期");
    std::fs::write(auto_path(d.path()), "{壞掉").unwrap();
    assert!(auto_allowed(d.path(), t0), "壞檔當沒有紀錄");
}

#[tokio::test]
async fn 自動切換滿三次後_簽章的指令改成要確認_且不切() {
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let now = crate::heartbeat::now_ms();
    for _ in 0..AUTO_MAX_PER_HOUR {
        auto_record(data.path(), now);
    }
    const R1: &str = "eeeeeeee-2222-3333-4444-555555555555";
    let (url, _seen) = fake_server(vec![json!({ "id": R1, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true })]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let p = pending(&relay, data.path()).await.unwrap();
    assert!(p[0].needs_confirm, "超過頻率上限要確認");
    assert!(apply_with(&relay, data.path(), R1.into(), false, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"), "沒切");
}

#[tokio::test]
async fn 本機日誌_記取走_切換_拒絕_且沒有權杖() {
    const L1: &str = "f1111111-2222-3333-4444-555555555555";
    const L2: &str = "f2222222-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (url, _seen) = fake_server(vec![
        json!({ "id": L1, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true }),
        json!({ "id": L2, "requested_by": "Q", "vendor": "claude", "email": "b@x.test" }),
    ]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    pending(&relay, data.path()).await.unwrap();
    pending(&relay, data.path()).await.unwrap();
    apply_with(&relay, data.path(), L1.into(), false, switch_to_home(home.path())).await.unwrap();
    decline(&relay, data.path(), L2.into()).await.unwrap();
    let log = std::fs::read_to_string(log_path(data.path())).unwrap();
    for want in [format!("taken\t{L1}"), format!("ok\t{L1}\tsigned"), format!("taken\t{L2}"), format!("declined\t{L2}")] {
        assert!(log.contains(&want), "日誌少了 {want}：\n{log}");
    }
    assert!(!log.contains("FAKE-"), "日誌裡沒有權杖");
}

#[test]
fn 日誌太大只留後半() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(log_path(d.path()), "x".repeat(LOG_MAX_BYTES as usize + 10)).unwrap();
    log_event(d.path(), "taken", U, "H");
    let n = std::fs::metadata(log_path(d.path())).unwrap().len();
    assert!(n < LOG_MAX_BYTES, "縮小了：{n}");
    assert!(std::fs::read_to_string(log_path(d.path())).unwrap().contains("taken"));
}

#[tokio::test]
async fn 取走後重啟_待辦從存檔讀回來_簽章也保留_處理後存檔清掉() {
    const K1: &str = "f3333333-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (url, _seen) = fake_server(vec![json!({ "id": K1, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": true })]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    pending(&relay, data.path()).await.unwrap();
    let saved = std::fs::read_to_string(taken_path(data.path())).unwrap();
    assert!(saved.contains(K1) && saved.contains(r#""signed":true"#) && !saved.contains("FAKE-"), "{saved}");
    // 模擬重啟：記憶體裡的待辦與附註清空，只剩存檔
    with_taken(|m| m.remove(K1));   // 待辦表是全域的，只動自己這一筆，不影響平行的測試
    META.lock().unwrap().as_mut().map(|m| m.remove(K1));
    assert!(apply_with(&relay, data.path(), K1.into(), true, switch_to_home(home.path())).await.is_err(), "重啟後沒讀回來就找不到");
    // 另一份存檔：讀回來之後才能處理
    std::fs::write(taken_path(data.path()), json!([{ "id": K1, "email": "b@x.test", "by": "P", "signed": true, "at": crate::heartbeat::now_ms() }]).to_string()).unwrap();
    let back = taken_restore(data.path());
    assert_eq!(back, vec![(K1.to_string(), "b@x.test".to_string(), "P".to_string(), true)]);
    assert!(is_signed(K1));
    assert!(taken_restore(data.path()).is_empty(), "已在記憶體裡的不重複讀回來");
    apply_with(&relay, data.path(), K1.into(), false, switch_to_home(home.path())).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"));
    // 待辦表是全域的，平行的測試可能還有別的編號；只看這一筆有沒有清掉
    assert!(!std::fs::read_to_string(taken_path(data.path())).unwrap_or_default().contains(K1), "處理完存檔清掉");
}

#[test]
fn 存檔讀回來_過期_格式不對的丟掉() {
    let d = tempfile::tempdir().unwrap();
    let now = crate::heartbeat::now_ms();
    let old = now - ENTRY_TTL.as_millis() as u64 - 1000;
    const G1: &str = "f4444444-2222-3333-4444-555555555555";
    std::fs::write(
        taken_path(d.path()),
        json!([
            { "id": G1, "email": "b@x.test", "by": "P", "signed": true, "at": old },
            { "id": "不是編號", "email": "b@x.test", "by": "P", "signed": true, "at": now },
            { "id": "f5555555-2222-3333-4444-555555555555", "email": "../x", "by": "P", "signed": true, "at": now },
            { "id": "f6666666-2222-3333-4444-555555555555", "email": "b@x.test", "by": "P P", "signed": true, "at": now },
        ])
        .to_string(),
    )
    .unwrap();
    assert!(taken_restore(d.path()).is_empty());
    std::fs::write(taken_path(d.path()), "{壞掉").unwrap();
    assert!(taken_restore(d.path()).is_empty());
}

#[test]
fn 設備代號與編號格式() {
    assert!(valid_node("H") && valid_node("machine-2_a") && !valid_node("") && !valid_node("a b") && !valid_node(&"x".repeat(33)));
    assert!(is_uuid(U) && !is_uuid("11111111-2222-3333-4444-55555555555") && !is_uuid("zzzzzzzz-2222-3333-4444-555555555555"));
}

// ---- 回報結果：重試與補報（#300）----
#[test]
fn 錯誤分類_四百四百零四四百零九是明確拒絕_其餘是暫時失敗() {
    for e in ["acct_switch_result HTTP 404 not_found", "acct_switch_result HTTP 409 conflict", "acct_switch_result HTTP 400 bad_request"] {
        assert_eq!(classify_send_error(e), ResultSend::Rejected, "{e}");
    }
    for e in ["acct_switch_result HTTP 500 internal", "acct_switch_result HTTP 503", "error sending request: timed out", "connection refused", ""] {
        assert_eq!(classify_send_error(e), ResultSend::Temporary, "{e}");
    }
}

#[tokio::test]
async fn 回報暫時失敗會依序重試_送達或被拒絕就停_全暫時失敗回_temporary() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let delays = [Duration::from_millis(1), Duration::from_millis(1)];
    let n = AtomicUsize::new(0);
    let r = send_with_retry(|| { let k = n.fetch_add(1, Ordering::SeqCst); async move { if k >= 1 { ResultSend::Sent } else { ResultSend::Temporary } } }, &delays, |_| async {}).await;
    assert!(r == ResultSend::Sent && n.load(Ordering::SeqCst) == 2, "第二次成功就停");
    let n2 = AtomicUsize::new(0);
    let r2 = send_with_retry(|| { n2.fetch_add(1, Ordering::SeqCst); async { ResultSend::Rejected } }, &delays, |_| async {}).await;
    assert!(r2 == ResultSend::Rejected && n2.load(Ordering::SeqCst) == 1, "被後端明確拒絕就不再重試");
    let n3 = AtomicUsize::new(0);
    let r3 = send_with_retry(|| { n3.fetch_add(1, Ordering::SeqCst); async { ResultSend::Temporary } }, &delays, |_| async {}).await;
    assert!(r3 == ResultSend::Temporary && n3.load(Ordering::SeqCst) == 3, "一次加兩次重試後放棄");
}

#[test]
fn 待補報檔_同編號留最新_最多二十筆_讀不到當空_清空會刪檔() {
    let d = tempfile::tempdir().unwrap();
    assert!(outbox_read(d.path()).is_empty());
    outbox_push(d.path(), U, "failed", "舊的", 1);
    outbox_push(d.path(), U, "ok", "新的", 2);
    let rows = outbox_read(d.path());
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0]["status"].as_str(), rows[0]["detail"].as_str(), rows[0]["at"].as_u64()), (Some("ok"), Some("新的"), Some(2)));
    for i in 0..30 {
        outbox_push(d.path(), &format!("id-{i}"), "ok", "x", 3);
    }
    let rows = outbox_read(d.path());
    assert_eq!(rows.len(), OUTBOX_MAX);
    assert_eq!(rows.last().unwrap()["id"], "id-29");
    assert!(rows.iter().all(|r| r["id"] != U), "最舊的被丟掉");
    std::fs::write(outbox_path(d.path()), "不是 JSON").unwrap();
    assert!(outbox_read(d.path()).is_empty(), "壞檔當空");
    outbox_write(d.path(), &[]);
    assert!(!outbox_path(d.path()).exists());
}

#[tokio::test]
async fn 補報_被拒絕的拿掉_暫時失敗的留著_送達的拿掉_存太久的丟掉() {
    const NOW: u64 = 10 * OUTBOX_MAX_AGE_MS;
    let row = |id: &str, at: u64| json!({ "id": id, "status": "ok", "detail": "d", "at": at });
    let rows = vec![
        row("sent", NOW - 1000),
        row("rejected-404", NOW - 1000),
        row("network", NOW - 1000),
        row("too-old", NOW - OUTBOX_MAX_AGE_MS - 1),
        row("just-in-time", NOW - OUTBOX_MAX_AGE_MS),
        json!({ "id": "no-time", "status": "ok" }),
        json!({ "status": "ok", "at": NOW }),
    ];
    let called = std::sync::Mutex::new(vec![]);
    let left = flush_rows(rows, NOW, |id, _s, _d| {
        called.lock().unwrap().push(id.clone());
        async move {
            match id.as_str() {
                "rejected-404" => ResultSend::Rejected,
                "network" | "just-in-time" => ResultSend::Temporary,
                _ => ResultSend::Sent,
            }
        }
    })
    .await;
    assert_eq!(left.iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["network", "just-in-time"], "只有暫時失敗的留著");
    let called = called.lock().unwrap();
    assert!(!called.contains(&"too-old".to_string()) && !called.contains(&"no-time".to_string()), "太舊與沒有時間的連試都不試：{called:?}");
}

// ---------- #500：帳號切換沒有本人簽章時，在打後台之前就地提示 ----------
use crate::auth_notice::SigningFail;

fn seen_count(seen: &std::sync::Arc<Mutex<Vec<String>>>) -> usize {
    seen.lock().unwrap().len()
}

#[tokio::test]
async fn 列出別台帳號_沒登入或過期_不打後台並回白話() {
    let (url, seen) = fake_server(vec![]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let e = remote_list(&relay, "H", Err(SigningFail::NotSignedIn)).await.unwrap_err();
    assert_eq!(e, "請先登入");
    for f in [SigningFail::LoginExpired, SigningFail::RefreshFailed, SigningFail::ReadFailed, SigningFail::NoConfig] {
        assert_eq!(remote_list(&relay, "H", Err(f)).await.unwrap_err(), "登入已過期，請重新登入", "{f:?}");
    }
    assert_eq!(seen_count(&seen), 0, "沒簽章不能送出任何請求");
}

#[tokio::test]
async fn 送切換_沒登入或過期_不打後台並回白話() {
    let (url, seen) = fake_server(vec![]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    assert_eq!(remote_request(&relay, "H", "b@x.test", "claude", Err(SigningFail::NotSignedIn)).await.unwrap_err(), "請先登入");
    assert_eq!(remote_request(&relay, "H", "b@x.test", "claude", Err(SigningFail::LoginExpired)).await.unwrap_err(), "登入已過期，請重新登入");
    assert_eq!(seen_count(&seen), 0, "沒簽章不能送出任何請求");
}

#[tokio::test]
async fn 已登入_照常帶簽章送出() {
    let (url, seen) = fake_server(vec![]);
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    remote_list(&relay, "H", Ok("TOK-1".into())).await.unwrap();
    remote_request(&relay, "H", "b@x.test", "claude", Ok("TOK-1".into())).await.unwrap();
    let reqs = seen.lock().unwrap();
    assert_eq!(reqs.len(), 2, "兩個動作各送一次");
    assert!(reqs[0].starts_with("POST /relay?action=acct_list") && reqs[1].starts_with("POST /relay?action=acct_switch"), "{reqs:?}");
    assert!(reqs.iter().all(|r| r.contains("TOK-1")), "帶本人簽章");
}
