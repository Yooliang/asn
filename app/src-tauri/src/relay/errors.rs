//! 與後台往來的小工具：錯誤字串怎麼講、重試與抖動、記錄時遮掉長字串、用戶端編號。
use super::*;

/// 要不要代收：畫面最後一次收信（或從沒收過就從程式啟動算起）已經超過門檻
pub fn fallback_due(now: u64, last_ui_ms: u64, started_ms: u64, stale_ms: u64) -> bool {
    now.saturating_sub(last_ui_ms.max(started_ms)) >= stale_ms
}

/// 診斷文字：畫面端多久前收過信（給橋的 log 用）
pub fn ui_seen_text(now: u64, last_ui_ms: u64) -> String {
    if last_ui_ms == 0 { "畫面端本次啟動以來從未收過信".into() } else { format!("畫面端 {} 秒前收過信", now.saturating_sub(last_ui_ms) / 1000) }
}

/// 與 JS encodeURIComponent 相同：只留 A-Za-z0-9 -_.!~*'()
pub fn encode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// 設備改名的錯誤代號：錯誤字串開頭固定帶 `[rename:代號]`，前端（`ui/lib/device/device-rename.mjs`）靠代號分類、不比對中文
/// （invoke 出口 `ui/lib/core/tauri.mjs` 把代號拆到 `err.code`，畫面只看到後面的白話）。比照 `report`、`settings` 的寫法
pub const CODE_RENAME_UNSIGNED: &str = "[rename:unsigned]";

pub const CODE_RENAME_INVALID_NAME: &str = "[rename:invalid_name]";

pub const CODE_RENAME_LOGIN_EXPIRED: &str = "[rename:login_expired]";

pub const CODE_RENAME_UNSUPPORTED: &str = "[rename:unsupported]";

pub const CODE_RENAME_RATE_LIMITED: &str = "[rename:rate_limited]";

pub const CODE_RENAME_FAILED: &str = "[rename:failed]";

/// 設備改名沒登入（沒有本人簽章）時的話：連後台都不打
pub const DEVICE_RENAME_LOGIN: &str = "[rename:unsigned] 要先登入 ASN 帳號才能改設備名稱";

/// 設備改名的錯誤（後台的狀態碼）換成「代號＋給人看的話」；不含金鑰、不含名字
pub fn device_rename_error(e: &str) -> String {
    if is_tenant_inactive(e) {
        return format!("{CODE_RENAME_FAILED} {TENANT_INACTIVE_TEXT}");
    }
    let has = |c: &str| e.contains(&format!("HTTP {c}"));
    let (code, text) = if has("400") {
        (CODE_RENAME_INVALID_NAME, "名字不合規則：1～40 字，不能含「指紋」兩個字，也不能像指紋（8 個英數字連在一起，或 4 碼＋空白＋4 碼），也不能是系統保留的名字")
    } else if has("401") {
        (CODE_RENAME_LOGIN_EXPIRED, "登入過期了，請重新登入後再改")
    } else if has("404") {
        (CODE_RENAME_UNSUPPORTED, "目前不能改名，請稍後再試，或把各台 ASN 更新到最新版")
    } else if has("429") {
        (CODE_RENAME_RATE_LIMITED, "改名太頻繁，請過一分鐘再試")
    } else {
        (CODE_RENAME_FAILED, "改名沒成功，請稍後再試")
    };
    format!("{code} {text}")
}

/// 設備取代（#1860 H）沒登入時的話
pub const DEVICE_REPLACE_LOGIN: &str = "要先登入 ASN 帳號才能處理新設備";

/// 設備取代的錯誤（後台的狀態碼與代碼）換成給人看的話；白話與 supabase/functions/_shared/device_replace.ts 的 ERRORS 同一份，
/// 不含節點代號與名字。原文由呼叫端寫進 ui.log
pub fn device_replace_error(e: &str) -> String {
    if is_tenant_inactive(e) {
        return TENANT_INACTIVE_TEXT.into();
    }
    let has = |c: &str| e.contains(c);
    if has("not_candidate") {
        "這台舊設備現在不能被取代（可能剛剛又上線了，或已經處理過）。".into()
    } else if has("answered") {
        "這台新設備已經處理過了。".into()
    } else if has("removed_full") {
        "「已移除的設備」已達上限，請先恢復幾台再取代。".into()
    } else if has("bad_request") {
        "請求內容不正確。".into()
    } else if has("HTTP 401") {
        "登入過期了，請重新登入後再試".into()
    } else if has("not_found") || has("HTTP 404") {
        "找不到這台設備，可能已經被移除。".into()
    } else if has("HTTP 429") {
        "操作太頻繁，請過一分鐘再試".into()
    } else {
        "沒有成功，請稍後再試".into()
    }
}

pub fn web_pin_error(e: &str) -> String {
    if e.contains("pin_weak") {
        return "這組太好猜，換一組，不要六個一樣或照順序".into();
    }
    if e.contains("pin_free") {
        return "用 LINE 登入的帳號不用設 PIN".into();
    }
    if e.contains("bad_request") || e.contains("HTTP 400") {
        return "PIN 沒有存成，請更新 ASN 後再試。".into();
    }
    device_web_error(e)
}

pub fn device_web_error(e: &str) -> String {
    if is_tenant_inactive(e) {
        return TENANT_INACTIVE_TEXT.into();
    }
    let has = |c: &str| e.contains(c);
    if has("HTTP 401") || has("unauthorized") {
        "登入已過期，請重新登入 ASN。".into()
    } else if has("not_found") || has("HTTP 404") {
        "找不到這筆網頁登入，請重新整理登入清單再試。".into()
    } else if has("not_owner") || has("HTTP 403") {
        "這台設備不能管理這個帳號的網頁登入，請重新登入 ASN 再試。".into()
    } else if has("bad_request") || has("HTTP 400") {
        "這筆登入的資料不完整，請重新整理登入清單再試。".into()
    } else if has("HTTP 429") {
        "操作太頻繁，請過一分鐘再試".into()
    } else if has("internal") || has("HTTP 500") || has("HTTP 502") || has("HTTP 503") || has("HTTP 504") {
        "後台出了問題，請稍後再試。".into()
    } else {
        "沒有成功，請稍後再試".into()
    }
}

pub(crate) const TENANT_INACTIVE: &str = "tenant_inactive";

pub(crate) fn key_tenant_inactive(status: u16, data: &Value) -> bool {
    status == 401 && data["error"] == "unauthorized" && data["code"] == TENANT_INACTIVE
}

pub(super) fn code_of(status: u16, data: &Value) -> &str {
    if key_tenant_inactive(status, data) { TENANT_INACTIVE } else { data["error"].as_str().unwrap_or("") }
}

pub(crate) fn is_tenant_inactive(err: &str) -> bool {
    err.split_once(" HTTP ").is_some_and(|(_, why)| matches!(why.trim_end(), "401 tenant_inactive" | "403 tenant_inactive"))
}

const REVOKED_NOTE: &str = " key=revoked";

pub fn revoked_note(status: u16, data: &Value) -> &'static str {
    let revoked = status == 401 && data["error"] == "unauthorized" && data["reason"] == "revoked";
    if revoked { REVOKED_NOTE } else { "" }
}

pub fn key_revoked(err: &str) -> bool {
    err.split_once(crate::key_bind::UNAUTHORIZED_MARK).and_then(|(_, why)| why.strip_prefix(" unauthorized")) == Some(REVOKED_NOTE)
}

pub const BAD_REQUEST_TEXT: &str = "這個操作這次沒辦法送出，請把 ASN 更新到最新版再試。";

pub const TENANT_INACTIVE_TEXT: &str = "這個帳號目前停用中";

pub const SIGN_HEADER: &str = "x-asn-user";

pub const MAX_BODY: usize = 20000;

/// 震動信第二行：請收到的 AI 回一個震動（與 ui/lib/chat/text.mjs 的 NUDGE_HINT 同一句，test/ui/logic.test.mjs 會比對）
pub const NUDGE_HINT: &str = "對方在呼叫你：先回一個震動（寄一封內文只有「（你的名字 傳送了一個震動）」的信）。再想一下有沒有需要向對方報告的事——目前進度、卡住的地方、等對方決定的事；有的話另外寄一封簡短的信，沒有就只回震動。";

/// 隨機 UUID（第 4 版）：寄信的 client_id 用
pub(crate) fn new_client_id() -> String {
    crate::rand_id::uuid_v4()
}

pub(crate) fn with_client_id(action: &str, body: Option<Value>, rooms: bool) -> (Option<Value>, bool) {
    let named = body.as_ref().is_some_and(|b| b["client_id"].is_string());
    if action != "send" && !(action == "room_post" && (rooms || named)) {
        return (body, false);
    }
    match body {
        Some(Value::Object(mut m)) => {
            if !m.get("client_id").is_some_and(|v| v.is_string()) {
                m.insert("client_id".into(), json!(new_client_id()));
            }
            (Some(Value::Object(m)), true)
        }
        other => (other, false),
    }
}

/// api 回的錯誤字串是不是「暫時性、換個時間用同一個 client_id 再寄是安全的」：連線失敗（連線被拒、逾時、讀回應斷掉）
/// 與 HTTP 408（請求逾時）、429（限流）、500（後台一時出錯）、502／503／504（閘道）。這些重寄有機會成功，而且帶同一個 client_id 不會重複。
/// 其他 4xx 後台是明確拒絕了，重寄也一樣（#1135 回信寄件匣用；目前只有寄件匣呼叫它）。
/// 錯誤字串格式見 api_inner：`<動作> 連線失敗：…` 與 `<動作> HTTP <碼> <錯誤碼>`
pub(crate) fn is_transient_api_err(e: &str) -> bool {
    if crate::err_code::is_api_connect_failed(e) {
        return true;
    }
    matches!(e.split(" HTTP ").nth(1).and_then(|r| r.split_whitespace().next()), Some("408" | "429" | "500" | "502" | "503" | "504"))
}

/// 連線失敗的說明：錯誤種類＋完整的原因鏈（reqwest 的 source() 一路往下）。只有「error sending request」分不出
/// 是連線被拒、被重設、逾時還是回應讀到一半斷掉；要分得出才知道能不能安全重試（請求有沒有送到後台，#994）。
/// 不含網址與金鑰：最上層用 without_url，底下的原因只是作業系統與 HTTP 程式庫的說明
/// 連線階段失敗時的退避（毫秒）：最多再試這麼多次，全部加起來不到 2 秒
pub(super) static CONNECT_RETRY_MS: [u64; 3] = [200, 500, 1000];

/// 閘道暫時回 502／503／504 時，唯讀動作的退避基準（毫秒）：最多再試 3 次，每次實際等待在基準的 75%～125% 之間（抖動），
/// 全部加起來最多約 6.3 秒。很多台同時遇到同一個閘道狀況時，抖動讓大家不會同一瞬間一起重打（#1778）
pub(super) static GATEWAY_RETRY_MS: [u64; 3] = [500, 1500, 3000];

/// 唯讀、重送沒有副作用的動作：閘道暫時失敗時可以安全地退避重試。寫入類（ack、設定、遠端指令…）一律不在這裡，
/// 因為不知道第一次請求有沒有已經生效；寄信是另一條路（帶 client_id、後台去重）。
/// inbox／inbox_peek 只讀信箱（確認收到是另一個動作 ack）；read_sync 寫的是「已讀位置」，同一批重送結果相同
pub(crate) fn is_safe_read(name: &str) -> bool {
    matches!(name, "whoami" | "list" | "inbox" | "inbox_peek" | "sent_status" | "chat_history" | "launchers" | "read_sync")
}

/// 退避加抖動：基準的 75%～125%。r 是亂數（呼叫端給，測試才固定得住）
pub(crate) fn jittered_ms(base_ms: u64, r: u32) -> u64 {
    base_ms * (75 + (r % 51) as u64) / 100
}

pub(crate) fn jitter_rand() -> u32 {
    let mut b = [0u8; 4];
    if getrandom::fill(&mut b).is_err() {
        return 25;
    }
    u32::from_le_bytes(b)
}

/// 5xx 的回應內容（寫進 ui.log 用）：先遮掉長得像權杖的長字串（見 ui_log::redact），再取前 200 個字元（按字元算，不會切壞中文）。
/// 後台錯誤回應是 Supabase／Deno 的錯誤 JSON 或閘道的純文字（WORKER_LIMIT、BOOT_ERROR 之類），不含請求的標頭、金鑰、信件內容；
/// 就算夾帶，32 字以上的英數長字串也已被遮掉
pub(crate) fn body_excerpt(text: &str) -> String {
    let capped: String = text.chars().take(4000).collect();
    mask_long_tokens(&capped).chars().take(BODY_LOG_CHARS).collect()
}

/// 回應內容寫進 log 的字數上限（字元）
pub(crate) const BODY_LOG_CHARS: usize = 200;

/// 連續 32 個以上的英數與 `-_.+/=` 當成可能是權杖，換成「…略…」。
/// 這是全專案唯一的一份遮罩規則：ui_log::redact（panic 訊息，另外限 200 字）與 launch::term 的一開就結束畫面尾段都呼叫它，不准各自再寫一份。
/// 放在這裡是因為本檔所有版本（含沒有 ui_log 的無頭、手機）都有編進去
pub(crate) fn mask_long_tokens(msg: &str) -> String {
    let chars: Vec<char> = msg.chars().collect();
    let mut out = String::new();
    let mut pos = 0;
    for (a, b) in long_token_ranges(msg) {
        out.extend(&chars[pos..a]);
        out.push_str("…略…");
        pos = b;
    }
    out.extend(&chars[pos..]);
    out
}

/// 掃描規則本身：回「被當成權杖」的字元範圍 `[起, 止)`（以字元為單位、由前到後、互不重疊），即連續 32 個以上的英數與 `-_.+/=`。
/// [`mask_long_tokens`] 用它換成記號；一開就結束畫面尾段（launch::term）折行的權杖要照原分行各自遮，也用它找範圍，不另寫一份規則
pub(crate) fn long_token_ranges(msg: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut start: Option<usize> = None;
    let mut n = 0;
    for (i, c) in msg.chars().enumerate() {
        n = i + 1;
        if c.is_ascii_alphanumeric() || "-_.+/=".contains(c) {
            start.get_or_insert(i);
        } else if let Some(s) = start.take() {
            if i - s >= 32 {
                ranges.push((s, i));
            }
        }
    }
    if let Some(s) = start {
        if n - s >= 32 {
            ranges.push((s, n));
        }
    }
    ranges
}

pub(crate) fn mask_group_keep_lines(lines: &[String]) -> Vec<String> {
    let ranges = long_token_ranges(&lines.concat());
    let mut off = 0;
    lines
        .iter()
        .map(|l| {
            let chars: Vec<char> = l.chars().collect();
            let (s, e) = (off, off + chars.len());
            off = e;
            let (mut out, mut pos) = (String::new(), s);
            for &(a, b) in &ranges {
                let (a2, b2) = (a.max(s), b.min(e));
                if a2 >= b2 {
                    continue;
                }
                out.extend(&chars[pos - s..a2 - s]);
                out.push_str("…略…");
                pos = b2;
            }
            out.extend(&chars[pos - s..]);
            out
        })
        .collect()
}

/// 5xx 那一行 log：動作名、狀態碼、第幾次嘗試、回應內容前 200 字。不含網址、標頭、金鑰
pub(crate) fn server_error_line(name: &str, status: u16, attempt: usize, body: &str) -> String {
    format!("[ASN] relay {name} HTTP {status}（第 {attempt} 次）回應內容：{}", body_excerpt(body))
}

const CONNECT_PHASE: &str = "連線階段";

pub(crate) fn never_sent(err: &str) -> bool {
    let Some((action, why)) = err.split_once(&crate::err_code::connect_failed("", "")) else { return false };
    !action.contains(char::is_whitespace) && why.split_once('（').is_some_and(|(_, kind)| kind.starts_with(CONNECT_PHASE))
}

pub(crate) fn after_sent(why: &str) -> String {
    format!("前一次送出沒等到回應（接著{why}）")
}

pub(crate) fn net_err(e: reqwest::Error) -> String {
    let kind = if e.is_connect() {
        CONNECT_PHASE
    } else if e.is_timeout() {
        crate::err_code::TIMED_OUT
    } else if e.is_body() || e.is_decode() {
        "讀回應"
    } else if e.is_request() {
        "送出請求"
    } else {
        "其他"
    };
    let e = e.without_url();
    let mut chain = Vec::new();
    let mut cur = std::error::Error::source(&e);
    while let Some(c) = cur {
        chain.push(c.to_string());
        cur = c.source();
    }
    if chain.is_empty() {
        format!("{e}（{kind}）")
    } else {
        format!("{e}（{kind}：{}）", chain.join("；"))
    }
}
