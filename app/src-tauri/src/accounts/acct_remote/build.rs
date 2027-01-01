use super::*;

const REPORT_MAX: usize = 20;
const CODEX_SAVED_MAX: usize = 5;

pub(super) use crate::attach::is_uuid;

pub use crate::identity::valid_id as valid_node;

pub fn build_report(list: &[AccountInfo], codex: Option<&CodexLogin>) -> Value {
    build_report_with_quota(list, codex, &HashMap::new())
}

/// 同上，另外對剛向 Claude 查到額度的帳號帶上額度窗 `windows`（`claude_quota::report_windows`，只有這台目前登入的帳號；格式同後台 parseWindows）。
/// 沒有的帳號不帶，由介面照實顯示讀不到。舊版的四個舊欄位（five_hour_pct 等）不再送，後台仍照收舊版用戶端送的。
pub fn build_report_with_quota(list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>) -> Value {
    build_report_full(list, codex, claude_windows, &[])
}

/// 同上，再加 Grok 帳號庫（只有 email、是否使用中；沒有方案與額度）。總共最多 20 筆：Claude 14、Grok 5、Codex 1。
pub fn build_report_full(list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>, grok: &[crate::grok_accounts::GrokAccount]) -> Value {
    build_report_windows(list, codex, claude_windows, grok, &[])
}

/// 同上，再帶額度窗 `windows`（#374，格式同後台 parseWindows：`{ name, left_pct, resets_at, read_at }`）：
/// - Claude：有額度紀錄的帳號同時帶舊四欄與 `windows`（舊後台丟掉 windows，不壞）。
/// - Codex：`codex_windows` 是呼叫端已確認「跟目前登入的帳號對得上」的額度窗（見 codex_quota.rs）；空的就不帶。
/// - Grok：不帶額度。筆數上限跟以前一樣。
pub fn build_report_windows(list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>, grok: &[crate::grok_accounts::GrokAccount], codex_windows: &[Value]) -> Value {
    build_report_all(list, codex, claude_windows, grok, codex_windows, &[])
}

/// 同上，再加 Gemini（#374 第二張）：`gemini` 是 gemini_quota::report_rows 組好的列（最多 5 個，最近讀到的是使用中）。
/// Gemini 佔的名額從 Claude 那邊扣，總數仍不超過 20。
pub fn build_report_all(list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>, grok: &[crate::grok_accounts::GrokAccount], codex_windows: &[Value], gemini: &[Value]) -> Value {
    let gemini = &gemini[..gemini.len().min(crate::gemini_quota::MAX_REPORT)];
    let claude_max = if grok.is_empty() { 19 } else { 14 } - gemini.len();
    let mut rows: Vec<Value> = list
        .iter()
        .take(claude_max)
        .map(|a| {
            let mut row = json!({ "vendor": "claude", "email": a.email, "plan": a.plan, "current": a.current });
            // 存的登入不完整（沒有 refreshToken）只帶這個布林；正常的帳號不多帶欄位
            if a.login_incomplete {
                row["login_incomplete"] = json!(true);
            }
            // 上次確認可用（#1512 C2）：只有時間，UTC、到秒（後台只認這個格式）；沒有就不帶
            if let Some(ms) = a.usable_at_ms {
                row["usable_at"] = json!(crate::quota_core::iso_secs(ms));
            }
            // 額度窗（格式同後台 parseWindows）：只有這台目前登入、剛向 Claude 查到的帳號才有；沒有就不帶，由畫面照實寫讀不到
            if let Some(w) = claude_windows.get(&a.email).filter(|w| !w.is_empty()) {
                row["windows"] = json!(w);
            }
            row
        })
        .collect();
    if let Some(c) = codex.filter(|c| c.mode == "chatgpt") {
        if let Some(email) = claude_accounts::normalize_email(&c.email) {
            let plan: String = c.plan.chars().filter(|ch| !ch.is_control()).take(30).collect();
            let mut row = json!({ "vendor": "codex", "email": email, "plan": plan, "current": true });
            if !codex_windows.is_empty() {
                row["windows"] = json!(codex_windows.iter().take(4).collect::<Vec<_>>());
            }
            rows.push(row);
        }
    }
    for g in grok.iter().take(5) {
        rows.push(json!({ "vendor": "grok", "email": g.email, "plan": "", "current": g.current }));
    }
    rows.extend(gemini.iter().cloned());
    json!({ "accounts": rows })
}

/// 回報要依序試的內容（#1529）：先送完整的；被後台以 HTTP 400 退回時（其他錯誤不退步，見 [`send_attempts`]）
/// 1. 有 gemini：拿掉 gemini 再送（還沒部署 #542 的 relay 看到 gemini 會整份退回，不能因此連 Claude／Codex／Grok 都送不上）；
/// 2. 有 codex 或 grok：只送 Claude（更舊的後台只認 claude）。
pub fn report_attempts(list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>, grok: &[crate::grok_accounts::GrokAccount], codex_windows: &[Value], gemini: &[Value]) -> Vec<Value> {
    let full = build_report_all(list, codex, claude_windows, grok, codex_windows, gemini);
    let has = |v: &Value, vendors: &[&str]| v["accounts"].as_array().is_some_and(|a| a.iter().any(|r| vendors.iter().any(|x| r["vendor"] == *x)));
    let mut out = vec![];
    if has(&full, &["gemini"]) {
        out.push(full.clone());
    }
    let no_gemini = build_report_windows(list, codex, claude_windows, grok, codex_windows);
    let older = has(&no_gemini, &["codex", "grok"]);
    out.push(no_gemini);
    if older {
        out.push(build_report_with_quota(list, None, claude_windows));
    }
    out
}

/// 登入失效（login_watch.rs 判定）：在「使用中」的 Claude 那列多帶 `login_failed:true`（和 `login_incomplete` 一樣，只有真的才帶）。
/// 舊後台若因不認得這個欄位以 HTTP 400 退回整份，退路會接著送不帶這個欄位的原版（[`send_attempts`] 只在 400 才往下一份），
/// 所以回報不會因為多這個欄位整份失敗。沒失效就原樣回傳。
pub fn with_login_failed(attempts: Vec<Value>, failed: bool) -> Vec<Value> {
    if !failed {
        return attempts;
    }
    let flagged = attempts.iter().cloned().map(|mut a| {
        for r in a["accounts"].as_array_mut().into_iter().flatten() {
            if r["vendor"] == "claude" && r["current"] == true {
                r["login_failed"] = json!(true);
            }
        }
        a
    });
    flagged.chain(attempts.iter().cloned()).collect()
}

/// 訂閱狀態（#1646 拆項 E，後台讀法見 20261122200000_acct_sub_state.sql／account_switch.ts）：
/// 只在「使用中那個 Claude 帳號」（email 與 `claude_subscription` 對應的登入帳號相同，不分大小寫）那列帶 `sub_state`，
/// 與 `login_failed`、`usable_at` 同一層（accounts[] 的每個物件裡）。
/// - 只有 `active`／`lapsed` 才帶。`Unknown`（還沒讀到、剛換帳號、查詢暫時失敗）不帶：後台「沒帶就沿用上次存的」，
///   帶 `unknown` 會把已知的 `lapsed` 洗成 `unknown`，查詢一失敗警示就消失，所以不帶。
/// - 其他帳號一律不帶，讓後台沿用上次的值。
/// - 舊後台會把這個鍵丟掉、不退回整份，所以每一份（含退路）都帶，不必多送一輪。
pub fn with_sub_state(mut attempts: Vec<Value>, login_email: Option<&str>, sub: Sub) -> Vec<Value> {
    let (Some(email), Some(state)) = (login_email, sub_state_str(sub)) else {
        return attempts;
    };
    for a in attempts.iter_mut() {
        for r in a["accounts"].as_array_mut().into_iter().flatten() {
            if r["vendor"] == "claude" && r["email"].as_str().is_some_and(|e| e.eq_ignore_ascii_case(email)) {
                r["sub_state"] = json!(state);
            }
        }
    }
    attempts
}

/// 額度讀不到的原因（#3196）：只在「使用中那個 Claude 帳號」那列帶 `quota_fail`（timeout／rate_limited／login_expired／unavailable），
/// 有最後成功時間再帶 `quota_ok_at`（UTC、到秒，同 `usable_at`）。手機帳號頁據此對該台寫白話原因。
/// - 語意是「只有出問題才帶，沒帶就是恢復」（跟 `login_failed` 一樣；不學 `sub_state` 的沿用上次）：後台每次回報整列覆寫，恢復後欄位自然消失。
/// - 沒有讀不到（`None`）就原樣回傳，回報跟以前逐字相同。
/// - 舊後台會把這兩個鍵丟掉、不退回整份，所以每一份（含退路）都帶，不必多送一輪。
pub fn with_quota_fail(mut attempts: Vec<Value>, fail: Option<&crate::claude_quota::FailReport>) -> Vec<Value> {
    let Some(f) = fail else { return attempts };
    for a in attempts.iter_mut() {
        for r in a["accounts"].as_array_mut().into_iter().flatten() {
            if r["vendor"] == "claude" && r["email"].as_str().is_some_and(|e| e.eq_ignore_ascii_case(&f.email)) {
                r["quota_fail"] = json!(f.fail.wire());
                if let Some(ms) = f.ok_at_ms {
                    r["quota_ok_at"] = json!(crate::quota_core::iso_secs(ms));
                }
            }
        }
    }
    attempts
}

pub(super) fn sub_state_str(sub: Sub) -> Option<&'static str> {
    match sub {
        Sub::Active => Some("active"),
        Sub::Lapsed => Some("lapsed"),
        Sub::Unknown => None,
    }
}

pub fn with_codex_saved(mut attempts: Vec<Value>, saved: &[crate::codex_library::CodexAccount]) -> Vec<Value> {
    for (i, a) in attempts.iter_mut().enumerate() {
        let Some(rows) = a["accounts"].as_array_mut() else { continue };
        if i > 0 && !rows.iter().any(|r| r["vendor"] == "codex") {
            continue;
        }
        let known: Vec<Value> = rows.iter().filter(|r| r["vendor"] == "codex").map(|r| r["email"].clone()).collect();
        let room = REPORT_MAX.saturating_sub(rows.len()).min(CODEX_SAVED_MAX);
        let more: Vec<Value> = saved.iter().filter(|s| !known.iter().any(|k| *k == s.email.as_str())).take(room).map(|s| json!({ "vendor": "codex", "email": s.email, "plan": s.plan.chars().filter(|c| !c.is_control()).take(30).collect::<String>(), "current": false })).collect();
        rows.extend(more);
    }
    attempts
}

pub fn with_reader_rows(attempts: Vec<Value>, extras: &crate::quota_readers::ReaderExtras) -> Vec<Value> {
    let mut out: Vec<Value> = attempts
        .into_iter()
        .map(|mut a| {
            for r in a["accounts"].as_array_mut().into_iter().flatten() {
                let Some(email) = r["email"].as_str().map(str::to_string) else { continue };
                if r["vendor"] == "grok" {
                    if let Some(w) = extras.grok.get(&email) {
                        r["windows"] = json!(w);
                    }
                } else if r["vendor"] == "claude" && r.get("windows").is_none() {
                    // 帳號庫裡也有的帳號：本機沒有數字才補，有就不蓋
                    if let Some(w) = extras.extra_claude.get(&email) {
                        r["windows"] = json!(w);
                    }
                }
            }
            a
        })
        .collect();
    let known: Vec<String> = out.first().and_then(|a| a["accounts"].as_array()).into_iter().flatten().filter(|r| r["vendor"] == "claude").filter_map(|r| r["email"].as_str().map(str::to_string)).collect();
    let mut emails: Vec<&String> = extras.extra_claude.keys().filter(|e| !known.contains(e)).collect();
    emails.sort();
    // 額外帳號不在這台的帳號庫，標 extra：後台不記進可切換的清單，只進帳號列表
    let added: Vec<Value> = emails.into_iter().map(|e| json!({ "vendor": "claude", "email": e, "plan": "", "current": false, "extra": true, "windows": extras.extra_claude[e] })).chain(extras.minimax.iter().cloned()).collect();
    if added.is_empty() || out.is_empty() {
        return out;
    }
    let mut first = out[0].clone();
    if let Some(rows) = first["accounts"].as_array_mut() {
        while rows.len() + added.len() > 20 {
            let Some(i) = rows.iter().rposition(|r| r["vendor"] == "claude" && r["current"] != true) else { break };
            rows.remove(i);
        }
        rows.extend(added);
    }
    out.insert(0, first);
    out
}

fn newcomer(mut mine: Value, rows: &[Value]) -> Value {
    let claude = mine["vendor"] == "claude";
    if claude {
        mine["extra"] = json!(true);
    }
    mine["current"] = json!(!claude && !rows.iter().any(|r| r["vendor"] == mine["vendor"] && r["current"] == true));
    mine
}

pub fn with_own_rows(mut attempts: Vec<Value>, own: Vec<Value>) -> Vec<Value> {
    let Some(mut first) = attempts.first().cloned() else { return attempts };
    let Some(rows) = first["accounts"].as_array_mut() else { return attempts };
    let mut touched = false;
    for mine in own {
        match rows.iter().position(|r| r["vendor"] == mine["vendor"] && r["email"] == mine["email"]) {
            Some(i) if rows[i].get("windows").is_none() && mine.get("windows").is_some() => rows[i]["windows"] = mine["windows"].clone(),
            Some(_) => continue,
            None if rows.len() < REPORT_MAX => rows.push(newcomer(mine, rows)),
            None => {
                elog!("[acct] the account list is full; the agent's own {} account is not sent", mine["vendor"]);
                continue;
            }
        }
        touched = true;
    }
    if touched {
        attempts.insert(0, first);
    }
    attempts
}

pub(super) fn is_bad_request(err: &str) -> bool {
    err.split_whitespace().collect::<Vec<_>>().windows(2).any(|w| w == ["HTTP", "400"])
}

pub(super) fn report_vendors(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for r in v["accounts"].as_array().into_iter().flatten() {
        if let Some(x) = r["vendor"].as_str().filter(|x| !out.iter().any(|o| o == x)) {
            out.push(x.to_string());
        }
    }
    out
}

/// 依序送 attempts，第一個成功的就停。**只有後台回 400 才退一步**送下一份；
/// 網路錯、5xx、401 等直接回那個錯誤（換內容也沒用，不連送）。每退一步呼叫 log 一次：拿掉哪些廠牌、原因。
pub async fn send_attempts<F, Fut>(attempts: Vec<Value>, mut send: F, mut log: impl FnMut(String)) -> Result<Value, String>
where
    F: FnMut(Value) -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let mut last = Err("沒有可回報的內容".to_string());
    let mut it = attempts.into_iter().peekable();
    while let Some(a) = it.next() {
        let before = report_vendors(&a);
        last = send(a).await;
        let Err(e) = &last else { break };
        if !is_bad_request(e) {
            break;
        }
        let Some(next) = it.peek() else { break };
        let after = report_vendors(next);
        let dropped: Vec<&str> = before.iter().filter(|v| !after.contains(v)).map(String::as_str).collect();
        log(format!("帳號回報被後台退回（HTTP 400：{e}），拿掉 {} 再送", dropped.join("、")));
    }
    last
}
