//! 遠端切換 Claude 帳號（經收發室的「切換帳號」指令）。
//!
//! 流程（權杖只在各自那台電腦搬，絕不進收發室）：
//! 1. 每台 ASN 定期回報自己帳號庫的清單：email、方案、是否使用中，加上選填的額度窗（`acct_report`；Claude 的額度來源見 claude_quota.rs）。
//! 2. 發起端（擁有者設備）列出對方清單（`acct_list`）、選一個 email 送出（`acct_switch`）；
//!    後端只收擁有者節點、同租戶、且 email 在對方最近一次回報的清單裡。
//! 3. 對方 ASN 取走自己的待辦（`acct_switch_pending`）→ 預設跳出確認、使用者按了才在本機搬檔
//!    （設定可改成「信任我自己的設備，不用確認」）→ 把結果（成功／失敗原因）回報（`acct_switch_result`）。
//! 4. 發起端用 `acct_switch_status` 查結果。
//!
//! 指令只帶目標帳號的 email；本機只接受「自己剛從收發室取走、尚未處理」的指令編號，
//! 所以介面端無法憑空要求切換，每個編號只能處理一次。
use crate::claude_accounts::{self, AccountInfo, Sub};
use crate::codex_accounts::CodexLogin;
use crate::relay::Relay;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ENTRY_TTL: Duration = Duration::from_secs(15 * 60);

/// 待處理的遠端指令：編號 → (email, 取走時間)。只有 `acct_remote_pending` 會放進來。
static TAKEN: Mutex<Option<HashMap<String, (String, Instant)>>> = Mutex::new(None);

/// TAKEN 每筆指令的附註：編號 → (發起端, 後端是否標了本人簽章)。只有 `pending` 依後端回的 signed=true 標成簽章；
/// 編號處理掉（切換、拒絕）就一起拿掉，過期的在 `with_taken` 清（只留還在 TAKEN 裡的）。
static META: Mutex<Option<HashMap<String, (String, bool)>>> = Mutex::new(None);
/// TAKEN 每筆指令是哪個廠商的：編號 → "claude" 或 "grok"（沒記就是 claude）。跟 META 一起在處理掉、過期時清掉。
static VENDORS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// 這次執行是否已經把上次沒處理完的指令（存在 acct-taken.json）讀回來
static RESTORED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn is_uuid(s: &str) -> bool {
    let p: Vec<&str> = s.split('-').collect();
    p.len() == 5 && p.iter().zip([8, 4, 4, 4, 12]).all(|(x, n)| x.len() == n && x.chars().all(|c| c.is_ascii_hexdigit()))
}
pub fn valid_node(s: &str) -> bool {
    (1..=32).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// 回報的內容：只有廠商、email、方案、是否使用中。
/// Codex 只放「目前登入」那一個（用 ChatGPT 帳號登入且有 email 才放；API 金鑰模式沒有帳號可顯示就不放）；
/// 權杖、金鑰、帳號編號一律不碰：`CodexLogin` 本身就只有 email／方案／登入方式三個欄位。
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

fn sub_state_str(sub: Sub) -> Option<&'static str> {
    match sub {
        Sub::Active => Some("active"),
        Sub::Lapsed => Some("lapsed"),
        Sub::Unknown => None,
    }
}

/// 額度讀取器（quota_readers.rs，預設關閉）讀到的：Grok 的窗掛到對應帳號那列；MiniMax 另外加列。
/// 舊後台看到 minimax 會以 HTTP 400 退回整份，所以有 MiniMax 時多一份排在最前面，退回後照原本的順序送（[`send_attempts`] 只在 400 才往下一份）。
/// 總筆數上限 20：不夠就從後面拿掉非使用中的 Claude。什麼都沒讀到時原樣回傳。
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

/// 錯誤字串形如「acct_report HTTP 400 bad_request」：只有 400（後台看不懂這份內容）才值得拿掉廠牌再送
fn is_bad_request(err: &str) -> bool {
    err.split_whitespace().collect::<Vec<_>>().windows(2).any(|w| w == ["HTTP", "400"])
}

fn report_vendors(v: &Value) -> Vec<String> {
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

/// 設定：remote_trust_own＝信任自己的設備，不用本機確認（預設 false）
#[cfg(test)]
pub fn prefs_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-prefs.json")
}
/// 讀整份偏好（走共用設定層，#2162）。壞檔、缺欄位、型別不對各欄退回預設（預設值見 `AcctPrefsDoc`）
fn prefs(data_dir: &Path) -> crate::settings::AcctPrefsDoc {
    crate::settings::load_in::<crate::settings::AcctPrefsDoc>(data_dir).value
}
/// 寫一個設定：持鎖「讀、改、寫」，保留檔裡其他設定與不認得的欄位。
/// 寫不進去（讀不到原檔、備份失敗、磁碟錯誤）回錯誤字串，呼叫端照舊處理
fn set_pref(data_dir: &Path, f: impl FnOnce(&mut crate::settings::AcctPrefsDoc)) -> Result<(), String> {
    crate::settings::update_in::<crate::settings::AcctPrefsDoc, _>(data_dir, f).map_err(|e| e.to_string())
}
pub fn trust_own(data_dir: &Path) -> bool {
    prefs(data_dir).remote_trust_own
}
pub fn set_trust_own(data_dir: &Path, on: bool) -> Result<(), String> {
    set_pref(data_dir, |p| p.remote_trust_own = on)
}
/// 設定：remote_trust_signed＝後端標了「本人簽章」的指令（手機上用本人帳號發出）不用在本機確認（預設 true，可關）。
/// 沒簽章、簽章不成立的指令不受這項影響，一律照舊要本機確認。
pub fn trust_signed(data_dir: &Path) -> bool {
    prefs(data_dir).remote_trust_signed
}
pub fn set_trust_signed(data_dir: &Path, on: bool) -> Result<(), String> {
    set_pref(data_dir, |p| p.remote_trust_signed = on)
}

/// 設定：remote_allow_switch＝「允許切換帳號」（#371，取代上面兩個勾）。不允許＝別台送來的切換一律拒絕；
/// 允許＝本人簽章的直接套用（每小時上限照舊），沒簽章的照舊要在這台按確認（自己的設備要不要互信是 #300，還沒定）。
/// 還沒存過新設定時從舊的兩個換算：只要有一個是開的就算允許（remote_trust_signed 預設開，所以預設允許）。
/// 舊的 remote_trust_own 不再顯示，原本勾了的人照舊連沒簽章的也免確認，不改變他已經選好的信任範圍。
pub fn allow_switch(data_dir: &Path) -> bool {
    let p = prefs(data_dir);
    p.remote_allow_switch.unwrap_or(p.remote_trust_own || p.remote_trust_signed)
}
pub fn set_allow_switch(data_dir: &Path, on: bool) -> Result<(), String> {
    set_pref(data_dir, |p| p.remote_allow_switch = Some(on))
}
/// 不允許切換帳號時回給發起端的原因
pub const NOT_ALLOWED: &str = "這台沒有允許切換帳號";

/// 這個指令要不要在本機按確認：信任自己的設備，或（信任簽章且這筆指令後端標了簽章）就不用
pub fn needs_confirm(trust_own: bool, trust_signed: bool, signed: bool) -> bool {
    !(trust_own || (trust_signed && signed))
}

/// 對方送來的待辦一列：編號、email、發起端節點。格式不對回錯誤原因。
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Pending {
    pub id: String,
    pub email: String,
    pub requested_by: String,
    pub needs_confirm: bool,
    /// 要切換哪個廠商的帳號："claude" 或 "grok"
    pub vendor: String,
}
pub fn parse_pending(row: &Value) -> Result<(String, String, String), String> {
    let id = row.get("id").and_then(Value::as_str).filter(|s| is_uuid(s)).ok_or("指令編號不對")?;
    let by = row.get("requested_by").and_then(Value::as_str).filter(|s| valid_node(s)).ok_or("發起端不對")?;
    if !matches!(row.get("vendor").and_then(Value::as_str), Some("claude" | "grok")) {
        return Err("目前只支援切換 Claude、Grok 帳號".into());
    }
    let email = row.get("email").and_then(Value::as_str).and_then(claude_accounts::normalize_email).ok_or("email 格式不對")?;
    Ok((id.to_string(), email, by.to_string()))
}

fn with_taken<T>(f: impl FnOnce(&mut HashMap<String, (String, Instant)>) -> T) -> T {
    let mut g = TAKEN.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(HashMap::new);
    m.retain(|_, (_, t)| t.elapsed() < ENTRY_TTL);
    let r = f(m);
    let mut mg = META.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(meta) = mg.as_mut() {
        meta.retain(|id, _| m.contains_key(id));
    }
    if let Some(v) = VENDORS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        v.retain(|id, _| m.contains_key(id));
    }
    r
}

fn set_vendor(id: &str, vendor: &str) {
    VENDORS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.to_string(), vendor.to_string());
}
fn vendor_of(id: &str) -> String {
    VENDORS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id)).cloned().unwrap_or_else(|| "claude".into())
}
/// 後端回的 vendor 只認 claude 或 grok，其餘（包含缺欄位）一律當 claude 之前就被 parse_pending 擋掉了
fn row_vendor(row: &Value) -> &'static str {
    if row.get("vendor").and_then(Value::as_str) == Some("grok") { "grok" } else { "claude" }
}

fn set_meta(id: &str, by: &str, signed: bool) {
    META.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.to_string(), (by.to_string(), signed));
}
fn is_signed(id: &str) -> bool {
    META.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id)).is_some_and(|(_, signed)| *signed)
}

// ---------- 本機日誌、自動切換頻率上限、待辦存檔 ----------
/// 同一小時內，靠「本人簽章」免確認的切換最多這麼多次；超過的照舊要在本機按確認（設定「信任自己的設備」不受這個限制）
const AUTO_MAX_PER_HOUR: usize = 3;
const AUTO_WINDOW_MS: u64 = 60 * 60 * 1000;
const LOG_MAX_BYTES: u64 = 200 * 1024;

fn log_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-remote.log")
}
/// 本機日誌：一行一件事（時間毫秒、事件、編號、發起端、email…）。只放編號與 email，沒有任何權杖。
/// 超過 200 KB 就只留後半，寫不進去也不影響切換。
fn log_event(data_dir: &Path, event: &str, id: &str, detail: &str) {
    use std::io::Write;
    let line = format!("{}\t{}\t{}\t{}\n", crate::heartbeat::now_ms(), event, id, detail.replace(['\n', '\r', '\t'], " "));
    let p = log_path(data_dir);
    if std::fs::metadata(&p).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
        if let Ok(t) = std::fs::read_to_string(&p) {
            // 從中間往後找第一個換行再切：用位元組找（換行一定在字元邊界上；以前切在中文字中間會把整個日誌清空）
            let mid = t.len() / 2;
            let keep = t.as_bytes()[mid..].iter().position(|&b| b == b'\n').map(|i| &t[mid + i + 1..]).unwrap_or("");
            // 日誌截半：純狀態
            let _ = crate::settings::atomic::write(&p, keep.as_bytes(), crate::settings::atomic::STATE);
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = f.write_all(line.as_bytes());
    }
}

fn auto_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-auto.json")
}
fn auto_times(data_dir: &Path, now_ms: u64) -> Vec<u64> {
    std::fs::read_to_string(auto_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Vec<u64>>(&t).ok()).unwrap_or_default().into_iter().filter(|t| now_ms.saturating_sub(*t) < AUTO_WINDOW_MS).collect()
}
/// 現在還能不能再靠簽章免確認切換
pub fn auto_allowed(data_dir: &Path, now_ms: u64) -> bool {
    auto_times(data_dir, now_ms).len() < AUTO_MAX_PER_HOUR
}
fn auto_record(data_dir: &Path, now_ms: u64) {
    let mut t = auto_times(data_dir, now_ms);
    t.push(now_ms);
    let _ = crate::settings::atomic::write(&auto_path(data_dir), serde_json::to_string(&t).unwrap_or_default().as_bytes(), crate::settings::atomic::STATE);
}

fn taken_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-taken.json")
}
/// 把還沒處理的指令存檔：[{ id, email, by, signed, at（取走的時間，毫秒）}]。重啟後讀回來，才不會在「取走」與「按確定」之間重啟就找不到。
fn taken_persist(data_dir: &Path) {
    let now = crate::heartbeat::now_ms();
    let rows: Vec<Value> = with_taken(|m| {
        let meta = META.lock().unwrap_or_else(|e| e.into_inner());
        m.iter()
            .map(|(id, (email, t))| {
                let (by, signed) = meta.as_ref().and_then(|x| x.get(id)).cloned().unwrap_or_default();
                json!({ "id": id, "email": email, "by": by, "signed": signed, "vendor": vendor_of(id), "at": now.saturating_sub(t.elapsed().as_millis() as u64) })
            })
            .collect()
    });
    if rows.is_empty() {
        let _ = std::fs::remove_file(taken_path(data_dir));
    } else {
        let _ = crate::settings::atomic::write(&taken_path(data_dir), Value::Array(rows).to_string().as_bytes(), crate::settings::atomic::STATE);
    }
}
/// 把存檔讀回記憶體（只收格式對、沒過期的），回傳讀回來的（編號, email, 發起端, 是否簽章）。已經在記憶體裡的編號不動。
fn taken_restore(data_dir: &Path) -> Vec<(String, String, String, bool)> {
    let now = crate::heartbeat::now_ms();
    let rows = std::fs::read_to_string(taken_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let mut out = vec![];
    for r in rows {
        let (Some(id), Some(email), Some(by), at) = (r.get("id").and_then(Value::as_str), r.get("email").and_then(Value::as_str), r.get("by").and_then(Value::as_str), r.get("at").and_then(Value::as_u64)) else { continue };
        let age = Duration::from_millis(now.saturating_sub(at.unwrap_or(0)));
        let Some(email) = claude_accounts::normalize_email(email) else { continue };
        if !is_uuid(id) || !valid_node(by) || age >= ENTRY_TTL {
            continue;
        }
        let signed = r.get("signed").and_then(Value::as_bool) == Some(true);
        let fresh = with_taken(|m| {
            if m.contains_key(id) {
                return false;
            }
            m.insert(id.to_string(), (email.clone(), Instant::now().checked_sub(age).unwrap_or_else(Instant::now)));
            true
        });
        if fresh {
            set_meta(id, by, signed);
            set_vendor(id, if r.get("vendor").and_then(Value::as_str) == Some("grok") { "grok" } else { "claude" });
            out.push((id.to_string(), email, by.to_string(), signed));
        }
    }
    out
}

/// 決定一筆指令：取出（每個編號只處理一次）→ 沒確認就拒絕 → 在本機切換。回傳（結果狀態, 說明）；沒有這個編號回 None。
/// `switch` 由呼叫端注入（正式是 `claude_accounts::local_switch`），測試用假的。
pub fn decide(taken: &mut HashMap<String, (String, Instant)>, id: &str, allowed: bool, switch: impl FnOnce(&str) -> Result<String, String>) -> Option<(&'static str, String)> {
    let (email, _) = taken.remove(id)?;
    if !allowed {
        return Some(("denied", "對方電腦上的使用者沒有同意".into()));
    }
    Some(match switch(&email) {
        Ok(notice) => ("ok", notice),
        Err(e) => ("failed", e),
    })
}

// ---------- 送給收發室的動作 ----------
/// 被退回（HTTP 400）時的退路見 [`report_attempts`]：拿掉 gemini 再送，再不行只送 Claude；其他錯誤不退步
#[allow(clippy::too_many_arguments)]
pub async fn report(relay: &Relay, list: &[AccountInfo], codex: Option<&CodexLogin>, claude_windows: &HashMap<String, Vec<Value>>, grok: &[crate::grok_accounts::GrokAccount], codex_windows: &[Value], gemini: &[Value], login_failed: bool, sub: (Option<String>, Sub), log: &impl Fn(String)) -> Result<Value, String> {
    let extras = crate::quota_readers::report_extras(crate::heartbeat::now_ms() as i64);
    let attempts = with_reader_rows(with_sub_state(with_login_failed(report_attempts(list, codex, claude_windows, grok, codex_windows, gemini), login_failed), sub.0.as_deref(), sub.1), &extras);
    let r = send_attempts(attempts, |body| relay.api("acct_report", Some(body)), log).await;
    // 後台把壞的帳號丟掉、其餘照收（#2510）：回的還是成功，只記一行 log（筆數與原因代碼），不當失敗、不停用回報，下一輪照常
    if let Ok(v) = &r {
        if let Some(line) = dropped_line(v) {
            log(line);
        }
    }
    r
}

/// 後台回應裡 `dropped`（被丟掉的帳號）有東西時的一行 log：只寫筆數與原因代碼，**不寫** email 或廠牌原文（#2510）。
/// 原因代碼只收小寫英文字母與底線、最多 24 字，其餘一律記成 `other`（後台是外來資料，不信它）。沒有被丟的回 None。
pub fn dropped_line(resp: &Value) -> Option<String> {
    let n = resp["dropped"].as_array().map_or(0, |a| a.len());
    if n == 0 {
        return None;
    }
    let mut counts: Vec<(String, usize)> = vec![];
    for i in 0..n {
        let code = resp["dropped_reasons"][i].as_str().filter(|c| !c.is_empty() && c.len() <= 24 && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')).unwrap_or("other");
        match counts.iter_mut().find(|(c, _)| c == code) {
            Some((_, k)) => *k += 1,
            None => counts.push((code.to_string(), 1)),
        }
    }
    let why: Vec<String> = counts.into_iter().map(|(c, k)| format!("{c}×{k}")).collect();
    Some(format!("帳號回報有 {n} 筆被後台略過（原因：{}），其餘照常收下", why.join("、")))
}

/// 定時回報：失敗也繼續，下一輪再試。紀錄在 tick 裡留
pub async fn report_loop<F, Fut, T>(first: std::time::Duration, every: std::time::Duration, tick: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    report_loop_with(&crate::claude_login::WAKE, first, every, tick).await
}

/// 同上，多一個「叫醒」：有人叫（例如登入的帳號換了）就立刻回報一次，不等 `every`（#1880）
pub async fn report_loop_with<F, Fut, T>(wake: &tokio::sync::Notify, first: std::time::Duration, every: std::time::Duration, mut tick: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    tokio::time::sleep(first).await;
    loop {
        let _ = tick().await;
        tokio::select! {
            _ = tokio::time::sleep(every) => {}
            _ = wake.notified() => {}
        }
    }
}

/// 失敗每隔這麼多次才再記一筆（5 分鐘一輪＝一小時一筆）
const REPORT_FAIL_LOG_EVERY: u32 = 12;

/// 回報結果要不要留紀錄：失敗第一次記，之後一小時一筆；恢復時記一筆。成功不記
#[derive(Default)]
pub struct ReportLog {
    fails: u32,
}

impl ReportLog {
    pub const fn new() -> Self {
        ReportLog { fails: 0 }
    }

    pub fn line<T>(&mut self, r: &Result<T, String>) -> Option<String> {
        match r {
            Ok(_) if self.fails == 0 => None,
            Ok(_) => {
                let n = std::mem::take(&mut self.fails);
                Some(format!("帳號回報恢復（之前連續失敗 {n} 次）"))
            }
            Err(e) => {
                self.fails += 1;
                (self.fails % REPORT_FAIL_LOG_EVERY == 1).then(|| format!("帳號回報失敗（連續第 {} 次）：{e}", self.fails))
            }
        }
    }
}
/// 沒有本人簽章時給畫面的白話（#500）：沒登入與其他取不到（過期、換憑證失敗…）分開講
pub fn signin_prompt(f: crate::auth_notice::SigningFail) -> &'static str {
    match f {
        crate::auth_notice::SigningFail::NotSignedIn => "請先登入",
        _ => "登入已過期，請重新登入",
    }
}
/// 帳號切換一定要本人簽章：沒有就在打後台之前回白話，不送請求（#500，與手機一致）
fn require_token(token: Result<String, crate::auth_notice::SigningFail>) -> Result<String, String> {
    token.map_err(|f| signin_prompt(f).to_string())
}
/// 列出別台電腦的帳號：要本人簽章；沒登入或登入過期就回白話、不打後台（#500）
pub async fn remote_list(relay: &Relay, node: &str, token: Result<String, crate::auth_notice::SigningFail>) -> Result<Value, String> {
    let token = require_token(token)?;
    if !valid_node(node) {
        return Err("設備代號不對".into());
    }
    relay.api_signed("acct_list", Some(json!({ "node": node })), Some(&token)).await
}
/// 與 `remote_list` 同一條規則：沒登入或登入過期就回白話、不打後台
pub async fn remote_request(relay: &Relay, node: &str, email: &str, vendor: &str, token: Result<String, crate::auth_notice::SigningFail>) -> Result<Value, String> {
    let token = require_token(token)?;
    if !valid_node(node) {
        return Err("設備代號不對".into());
    }
    if vendor != "claude" && vendor != "grok" {
        return Err("目前只支援切換 Claude、Grok 帳號".into());
    }
    let email = claude_accounts::normalize_email(email).ok_or("email 格式不對")?;
    relay.api_signed("acct_switch", Some(json!({ "node": node, "vendor": vendor, "email": email })), Some(&token)).await
}
pub async fn remote_status(relay: &Relay, ids: Vec<String>) -> Result<Value, String> {
    if ids.is_empty() || ids.len() > 20 || !ids.iter().all(|i| is_uuid(i)) {
        return Err("指令編號不對".into());
    }
    relay.api("acct_switch_status", Some(json!({ "ids": ids }))).await
}

// ---------- 回報結果：失敗要重試，重試仍失敗就存檔、之後補報 ----------
// 以前回報失敗只 eprintln：本機明明已經切好了，後端狀態卻停在 taken，手機一直顯示「等使用者按確認」（#300）。
const RESULT_RETRY_DELAYS_MS: [u64; 2] = [1000, 3000];
const OUTBOX_MAX: usize = 20;
/// 待補報的結果超過這麼久就丟掉：後端把 taken 超過 10 分鐘的指令標成失敗，之後再補報也只會被拒
const OUTBOX_MAX_AGE_MS: u64 = 60 * 60 * 1000;

/// 一次回報的結果：送達／被後端明確拒絕（不會因為再試而改變，不重試也不存檔）／暫時失敗（網路、5xx，值得再試）
#[derive(Debug, PartialEq, Clone, Copy)]
enum ResultSend {
    Sent,
    Rejected,
    Temporary,
}
/// 錯誤字串形如「acct_switch_result HTTP 404 not_found」：400／404／409 是後端明確拒絕（指令過期、已結案、格式不對），其餘（沒有狀態碼的網路錯誤、5xx…）當暫時失敗
fn classify_send_error(err: &str) -> ResultSend {
    if ["HTTP 400", "HTTP 404", "HTTP 409"].iter().any(|c| err.contains(c)) {
        ResultSend::Rejected
    } else {
        ResultSend::Temporary
    }
}

fn outbox_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-switch-outbox.json")
}
/// 還沒送達的結果：[{ id, status, detail, at（存進來的時間，毫秒）}]
fn outbox_read(data_dir: &Path) -> Vec<Value> {
    std::fs::read_to_string(outbox_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_array().cloned()).unwrap_or_default()
}
fn outbox_write(data_dir: &Path, rows: &[Value]) {
    if rows.is_empty() {
        let _ = std::fs::remove_file(outbox_path(data_dir));
    } else {
        let _ = crate::settings::atomic::write(&outbox_path(data_dir), Value::Array(rows.to_vec()).to_string().as_bytes(), crate::settings::atomic::QUEUE);
    }
}
/// 放進待補報：同編號只留最新一筆，最多 OUTBOX_MAX 筆（超過丟最舊的）
fn outbox_push(data_dir: &Path, id: &str, status: &str, detail: &str, at_ms: u64) {
    let mut rows = outbox_read(data_dir);
    rows.retain(|r| r.get("id").and_then(Value::as_str) != Some(id));
    rows.push(json!({ "id": id, "status": status, "detail": detail, "at": at_ms }));
    while rows.len() > OUTBOX_MAX {
        rows.remove(0);
    }
    outbox_write(data_dir, &rows);
}

/// 試著送出：送達或被後端明確拒絕就停；暫時失敗就依序等 delays 再試，全失敗回 Temporary。`sleep` 與送出都由呼叫端注入（測試用）。
async fn send_with_retry<F, Fut, S, SFut>(mut try_send: F, delays: &[Duration], mut sleep: S) -> ResultSend
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ResultSend>,
    S: FnMut(Duration) -> SFut,
    SFut: std::future::Future<Output = ()>,
{
    let mut last = try_send().await;
    for d in delays {
        if last != ResultSend::Temporary {
            return last;
        }
        sleep(*d).await;
        last = try_send().await;
    }
    last
}

async fn post_result(relay: &Relay, id: &str, status: &str, detail: &str) -> ResultSend {
    match relay.api("acct_switch_result", Some(json!({ "id": id, "status": status, "detail": detail }))).await {
        Ok(_) => ResultSend::Sent,
        Err(e) => {
            elog!("acct_switch_result failed: {e}");
            classify_send_error(&e)
        }
    }
}

async fn send_result(relay: &Relay, data_dir: &Path, id: &str, status: &str, detail: &str) {
    let d: String = detail.chars().filter(|c| !c.is_control()).take(300).collect();
    let delays: Vec<Duration> = RESULT_RETRY_DELAYS_MS.iter().map(|ms| Duration::from_millis(*ms)).collect();
    let r = send_with_retry(|| post_result(relay, id, status, &d), &delays, |d| tokio::time::sleep(d)).await;
    if r == ResultSend::Temporary {
        outbox_push(data_dir, id, status, &d, crate::heartbeat::now_ms());
    }
}

/// 補報：逐筆送出。送達或被後端明確拒絕（指令已過期／已結案）的拿掉；暫時失敗的留著；存太久（超過 OUTBOX_MAX_AGE_MS）的直接丟。
/// 回傳留下來的列。`post` 由呼叫端注入（測試用）。
async fn flush_rows<F, Fut>(rows: Vec<Value>, now_ms: u64, mut post: F) -> Vec<Value>
where
    F: FnMut(String, String, String) -> Fut,
    Fut: std::future::Future<Output = ResultSend>,
{
    let mut left = vec![];
    for r in rows {
        let (Some(id), Some(status)) = (r.get("id").and_then(Value::as_str), r.get("status").and_then(Value::as_str)) else { continue };
        let at = r.get("at").and_then(Value::as_u64).unwrap_or(0);
        if now_ms.saturating_sub(at) > OUTBOX_MAX_AGE_MS {
            continue;
        }
        let detail = r.get("detail").and_then(Value::as_str).unwrap_or("");
        if post(id.to_string(), status.to_string(), detail.to_string()).await == ResultSend::Temporary {
            left.push(r.clone());
        }
    }
    left
}

/// 把之前沒送達的結果再送一次（每次取走指令前呼叫）
pub async fn flush_outbox(relay: &Relay, data_dir: &Path) {
    let rows = outbox_read(data_dir);
    if rows.is_empty() {
        return;
    }
    let left = flush_rows(rows, crate::heartbeat::now_ms(), |id, status, detail| async move { post_result(relay, &id, &status, &detail).await }).await;
    outbox_write(data_dir, &left);
}

/// 取走自己的待辦。格式不對的當場回報失敗；合格的記進 TAKEN（之後只能憑編號處理）。
pub async fn pending(relay: &Relay, data_dir: &Path) -> Result<Vec<Pending>, String> {
    flush_outbox(relay, data_dir).await;   // 之前沒送達的結果先補報
    let v = relay.api("acct_switch_pending", Some(json!({}))).await?;
    // 沒允許切換帳號（#371）：別台送來的一律拒絕、不交給畫面
    let allow = allow_switch(data_dir);
    // 簽章免確認要再看頻率：同一小時內已經自動切太多次，後面的改成要確認
    let (own, signed_ok) = (allow && trust_own(data_dir), allow && auto_allowed(data_dir, crate::heartbeat::now_ms()));
    let mut out = vec![];
    // 上次重啟前取走、還沒處理的指令：第一次輪詢時讀回來，重新交給畫面（後端那邊已是 taken，不會再發第二次）
    if !RESTORED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        for (id, email, by, signed) in taken_restore(data_dir) {
            log_event(data_dir, "restored", &id, &format!("{by} {email}"));
            if !allow {
                refuse(relay, data_dir, &id).await;
                continue;
            }
            let vendor = vendor_of(&id);
            out.push(Pending { id, email, requested_by: by, needs_confirm: needs_confirm(own, signed_ok, signed), vendor });
        }
    }
    for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
        match parse_pending(&row) {
            Ok((id, email, by)) => {
                // 只認後端明確回 signed=true（布林）；沒有欄位、別的型別一律當沒簽章
                let signed = row.get("signed").and_then(Value::as_bool) == Some(true);
                with_taken(|m| m.insert(id.clone(), (email.clone(), Instant::now())));
                set_meta(&id, &by, signed);
                let vendor = row_vendor(&row).to_string();
                set_vendor(&id, &vendor);
                log_event(data_dir, "taken", &id, &format!("{by} {vendor} {email} signed={signed}"));
                if !allow {
                    refuse(relay, data_dir, &id).await;
                    continue;
                }
                out.push(Pending { id, email, requested_by: by, needs_confirm: needs_confirm(own, signed_ok, signed), vendor });
            }
            Err(why) => {
                if let Some(id) = row.get("id").and_then(Value::as_str).filter(|s| is_uuid(s)) {
                    log_event(data_dir, "invalid", id, &why);
                    send_result(relay, data_dir, id, "failed", &why).await;
                }
            }
        }
    }
    taken_persist(data_dir);
    Ok(out)
}

/// 使用者按了確認（或設定為信任自己的設備）：在本機切換並回報結果
pub async fn apply(relay: &Relay, data_dir: &Path, id: String, confirmed: bool) -> Result<Value, String> {
    // 依這筆指令的廠商換不同的帳號庫（Claude 與 Grok 各一套，都只在這台電腦上整檔搬）
    if vendor_of(&id) == "grok" {
        apply_with(relay, data_dir, id, confirmed, |e| crate::grok_accounts::local_switch(e).map(|o| o.notice)).await
    } else {
        apply_with(relay, data_dir, id, confirmed, |e| claude_accounts::local_switch(e).map(|o| o.notice)).await
    }
}

/// `switch` 由呼叫端注入：正式是本機切換，測試指到暫存家目錄
pub async fn apply_with(relay: &Relay, data_dir: &Path, id: String, confirmed: bool, switch: impl FnOnce(&str) -> Result<String, String> + Send + 'static) -> Result<Value, String> {
    let now = crate::heartbeat::now_ms();
    // 沒允許切換帳號（#371）：連本機按確認也不套用（畫面本來就收不到這種指令，這裡是最後一道關）
    let allow = allow_switch(data_dir);
    if !allow {
        if !with_taken(|m| m.contains_key(&id)) {
            return Err("找不到這個指令（已處理過或已過期）".into());
        }
        refuse(relay, data_dir, &id).await;
        return Err(NOT_ALLOWED.into());
    }
    let own = trust_own(data_dir);
    // 只靠簽章放行的（沒按確認、也不是舊設定的「信任自己的設備」）才算進頻率上限
    let by_signed = !confirmed && !own && is_signed(&id) && auto_allowed(data_dir, now);
    let allowed = confirmed || own || by_signed;
    if by_signed && with_taken(|m| m.contains_key(&id)) {
        auto_record(data_dir, now);
    }
    let res = {
        let id2 = id.clone();
        tokio::task::spawn_blocking(move || with_taken(|m| decide(m, &id2, allowed, switch))).await.map_err(|e| format!("背景工作失敗：{e}"))?
    };
    let Some((status, detail)) = res else { return Err("找不到這個指令（已處理過或已過期）".into()) };
    let how = if confirmed { "confirmed" } else if by_signed { "signed" } else if allowed { "trust_own" } else { "none" };
    log_event(data_dir, status, &id, &format!("{how} {detail}"));
    taken_persist(data_dir);
    send_result(relay, data_dir, &id, status, &detail).await;
    if status == "ok" {
        Ok(json!({ "status": status, "detail": detail }))
    } else {
        Err(detail)
    }
}

/// 這台沒有允許切換帳號（#371）：取走的指令直接拒絕，告訴發起端原因
async fn refuse(relay: &Relay, data_dir: &Path, id: &str) {
    with_taken(|m| m.remove(id));
    log_event(data_dir, "refused", id, NOT_ALLOWED);
    taken_persist(data_dir);
    send_result(relay, data_dir, id, "denied", NOT_ALLOWED).await;
}

/// 使用者按了拒絕
pub async fn decline(relay: &Relay, data_dir: &Path, id: String) -> Result<(), String> {
    let removed = with_taken(|m| m.remove(&id).is_some());
    if removed {
        log_event(data_dir, "declined", &id, "");
        taken_persist(data_dir);
        send_result(relay, data_dir, &id, "denied", "對方電腦上的使用者沒有同意").await;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
