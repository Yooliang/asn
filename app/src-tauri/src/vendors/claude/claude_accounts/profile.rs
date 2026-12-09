//! 向線上查帳號資料、組織與訂閱狀態（含訂閱判定紀錄）。
use super::*;

// ---------- 切走前核對：這份權杖到底是哪個帳號 ----------
/// 向 Anthropic 查權杖所屬帳號的端點。寫死、只走 HTTPS、只連 Anthropic 自己的網域，不能從設定或環境變數改
pub(crate) const PROFILE_URL: &str = "https://api.anthropic.com/api/oauth/profile";

pub(super) const PROFILE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// 查詢結果（不含權杖）
#[derive(Debug, PartialEq, Clone)]
pub enum Lookup {
    Account { uuid: String, email: String },
    /// 401：權杖已失效。只記下來，不刷新、不改寫登入檔（通知使用者交給登入失效通知那件）
    Unauthorized,
    Timeout,
    /// 其他失敗（沒有權杖、連不上、回應看不懂）
    Failed,
}

/// 正式的查詢：只在切走那一刻呼叫一次。測試不連外，一律當查詢失敗
pub fn profile_lookup(cred: &[u8]) -> Lookup {
    #[cfg(test)]
    {
        let _ = cred;
        Lookup::Failed
    }
    #[cfg(not(test))]
    {
        fetch_profile(PROFILE_URL, cred, PROFILE_TIMEOUT)
    }
}

pub(super) fn access_token(cred: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(cred).ok()?;
    v.pointer("/claudeAiOauth/accessToken")?.as_str().filter(|t| !t.trim().is_empty()).map(String::from)
}

pub(super) fn parse_profile(v: &serde_json::Value) -> Lookup {
    let uuid = v.pointer("/account/uuid").and_then(|x| x.as_str()).unwrap_or("").to_string();
    match v.pointer("/account/email").and_then(|x| x.as_str()).and_then(normalize_email) {
        Some(email) => Lookup::Account { uuid, email },
        None => Lookup::Failed,
    }
}

/// 一次 GET 查詢失敗的類別。只有類別，不帶對方回應內容與錯誤原文（權杖不進 log、不進錯誤訊息）
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum HttpFail {
    /// 401：權杖已失效
    Unauthorized,
    /// 429：查太頻繁
    RateLimited,
    /// 5xx（附狀態碼，只給除錯命令印）
    Server(u16),
    /// 其他非成功的狀態碼（附狀態碼）
    Status(u16),
    Timeout,
    /// 其他（連不上、被轉址、其他狀態碼、回應看不懂）
    Other,
}

/// 查詢執行緒在請求逾時之外多給的寬限：超過就不再等它，直接回逾時（#3197）
pub(super) const THREAD_GRACE: std::time::Duration = std::time::Duration::from_secs(10);

/// 拿現成的 access token 向 Anthropic 的唯讀端點 GET 一次（另開執行緒跑，呼叫端可能在非同步環境裡）。
/// 權杖只放在請求標頭（Bearer）；只讀 access token，沒有任何換新（refresh）的路徑；不跟隨轉址；
/// 錯誤一律轉成 `HttpFail` 的類別，不帶原始錯誤訊息。查帳號（`fetch_profile`）與查額度（claude_quota.rs）共用這一支。
/// 不會無限等：執行緒超過「逾時 + 寬限」還沒結束（網址解析卡死這類取消不了的事）就回逾時並記 log，那條執行緒留在背景自己收（#3197）
pub(crate) fn fetch_json(url: &str, cred: &[u8], timeout: std::time::Duration) -> Result<serde_json::Value, HttpFail> {
    let Some(tok) = access_token(cred) else { return Err(HttpFail::Other) };
    let url = url.to_string();
    let limit = timeout + THREAD_GRACE;
    match run_bounded(limit, move || {
        block_on_fresh(async move {
            let Ok(c) = reqwest::Client::builder().timeout(timeout).connect_timeout(timeout).redirect(reqwest::redirect::Policy::none()).build() else { return Err(HttpFail::Other) };
            match c.get(&url).bearer_auth(&tok).header("anthropic-beta", "oauth-2025-04-20").send().await {
                Err(e) if e.is_timeout() => Err(HttpFail::Timeout),
                Err(_) => Err(HttpFail::Other),
                Ok(r) if r.status() == reqwest::StatusCode::UNAUTHORIZED => Err(HttpFail::Unauthorized),
                Ok(r) if r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => Err(HttpFail::RateLimited),
                Ok(r) if r.status().is_server_error() => Err(HttpFail::Server(r.status().as_u16())),
                Ok(r) if !r.status().is_success() => Err(HttpFail::Status(r.status().as_u16())),
                Ok(r) => match r.json::<serde_json::Value>().await {
                    Ok(v) => Ok(v),
                    Err(e) if e.is_timeout() => Err(HttpFail::Timeout),
                    Err(_) => Err(HttpFail::Other),
                },
            }
        })
    }) {
        Ok(r) => r,
        Err(Unfinished::TooLong) => {
            crate::claude_login::log(&format!("查詢執行緒超過 {} 秒沒結束，這次當成逾時", limit.as_secs()));
            Err(HttpFail::Timeout)
        }
        Err(Unfinished::Died) => Err(HttpFail::Other),
    }
}

/// `run_bounded` 沒等到結果的兩種原因
#[derive(Debug, PartialEq)]
pub(super) enum Unfinished {
    /// 超過時限還沒結束
    TooLong,
    /// 執行緒自己出錯（panic）結束
    Died,
}

/// 另開執行緒跑 `work`，最多等 `limit`：不用無限的 `join`（執行緒卡住就會把呼叫端一起卡死）。逾時的執行緒不管它，留在背景
pub(super) fn run_bounded<T: Send + 'static>(limit: std::time::Duration, work: impl FnOnce() -> T + Send + 'static) -> Result<T, Unfinished> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(work()); // 呼叫端已經不等了（逾時）就送不出去，沒人要這個結果，不用處理
    });
    match rx.recv_timeout(limit) {
        Ok(v) => Ok(v),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err(Unfinished::TooLong),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(Unfinished::Died),
    }
}

/// 開一個用完即丟的單執行緒 runtime 跑完 `fut`。收掉時用 `shutdown_background`：一般的丟棄會等背景池裡的阻塞工作
/// （例如卡住的網址解析）做完，那就整條執行緒跟著卡死（#3197）。建不起 runtime 回 `HttpFail::Other`
pub(super) fn block_on_fresh<T>(fut: impl std::future::Future<Output = Result<T, HttpFail>>) -> Result<T, HttpFail> {
    let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() else { return Err(HttpFail::Other) };
    let out = rt.block_on(fut);
    rt.shutdown_background();
    out
}

/// 拿權杖查一次帳號資料（走 `fetch_json`）。權杖只放在請求標頭，錯誤一律轉成 `Lookup` 的類別，不帶原始錯誤訊息；不跟隨轉址
pub(super) fn fetch_profile(url: &str, cred: &[u8], timeout: std::time::Duration) -> Lookup {
    match fetch_json(url, cred, timeout) {
        Ok(v) => parse_profile(&v),
        Err(HttpFail::Unauthorized) => Lookup::Unauthorized,
        Err(HttpFail::Timeout) => Lookup::Timeout,
        Err(_) => Lookup::Failed,
    }
}

/// 查額度那邊要用：帳號資料回應 → (email, uuid)；沒有 email 就是 None
pub(crate) fn account_of_profile(v: &serde_json::Value) -> Option<(String, String)> {
    match parse_profile(v) {
        Lookup::Account { uuid, email } => Some((email, uuid)),
        _ => None,
    }
}

/// 帳號資料回應裡跟訂閱有關的兩個欄位（#1646 拆項 C）。不是個資，可以存、可以寫 log。
/// 值只來自第三方專案的程式碼，沒有真實樣本；所以只存原值（去頭尾空白，空字串算沒有），判斷交給 `subscription_state`。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OrgInfo {
    /// `organization.organization_type`
    pub organization_type: Option<String>,
    /// `organization.subscription_status`
    pub subscription_status: Option<String>,
}

/// 從「同一份」帳號資料回應取訂閱欄位（沿用現有那次查詢，不另打 API）。拿不到、型別不對、空字串都是 None
pub(crate) fn org_of_profile(v: &serde_json::Value) -> OrgInfo {
    let get = |k: &str| {
        let t = v.pointer(&format!("/organization/{k}"))?.as_str()?.trim();
        (!t.is_empty()).then(|| t.chars().filter(|c| !c.is_control()).take(40).collect::<String>())
    };
    OrgInfo { organization_type: get("organization_type"), subscription_status: get("subscription_status") }
}

/// 訂閱狀態
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Sub {
    /// 正常
    Active,
    /// 失效（降成免費方案，或訂閱已取消）
    Lapsed,
    /// 不明（兩個欄位都拿不到）：絕不能當成失效
    Unknown,
}

/// 判斷訂閱狀態（純函式，比對不分大小寫）：
/// - 方案類型是 `claude_free` 或 `free`，或訂閱狀態是 `canceled` → 失效
/// - 兩個欄位都拿不到（None 或空字串）→ 不明
/// - 其他（至少拿到一個值、但不符合失效條件）→ 正常。
///   連看不懂的方案類型（例如 `claude_foo`）也算正常：不認得的付費方案不能誤報失效，只認寫死的失效值。
pub fn subscription_state(org_type: Option<&str>, sub_status: Option<&str>) -> Sub {
    let norm = |x: Option<&str>| x.map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty());
    let (t, st) = (norm(org_type), norm(sub_status));
    if matches!(t.as_deref(), Some("claude_free" | "free")) || st.as_deref() == Some("canceled") {
        Sub::Lapsed
    } else if t.is_none() && st.is_none() {
        Sub::Unknown
    } else {
        Sub::Active
    }
}

/// 訂閱狀態變動的記錄狀態（比照 `PlanLog`）：只有狀態改變才產生一行。第一次若是正常或不明都不記（沒有變動可言），
/// 第一次就失效、或之後從別的狀態變成不明／失效／恢復正常才記。
/// 行內只有方案類型與訂閱狀態的值，不含 email、uuid、權杖
#[derive(Default)]
pub struct SubLog {
    pub(super) last: Option<Sub>,
}

impl SubLog {
    pub fn observe(&mut self, org: &OrgInfo) -> Option<String> {
        let (t, st) = (org.organization_type.as_deref(), org.subscription_status.as_deref());
        let now = subscription_state(t, st);
        let prev = self.last.replace(now);
        if prev == Some(now) || (prev.is_none() && now != Sub::Lapsed) {
            return None;
        }
        let shown = |x: Option<&str>| x.unwrap_or("（無）").to_string();
        Some(match now {
            Sub::Lapsed => format!("使用中的 Claude 帳號訂閱失效（方案類型 {}、訂閱狀態 {}）", shown(t), shown(st)),
            Sub::Unknown => "帳號訂閱狀態不明（查不到方案欄位）".to_string(),
            Sub::Active => format!("使用中的 Claude 帳號訂閱恢復正常（方案類型 {}、訂閱狀態 {}）", shown(t), shown(st)),
        })
    }
}

/// 查到的帳號是不是庫裡這一份（uuid 相同或 email 相同）；回 log 用的結果類別
pub(super) fn verdict(l: &Lookup, owner_uuid: &str, owner_email: &str) -> (bool, String) {
    match l {
        Lookup::Account { uuid, email } if (!uuid.is_empty() && uuid == owner_uuid) || email == owner_email => (true, "相符".into()),
        Lookup::Account { email, .. } => (false, format!("不符（權杖其實是 {email}）")),
        Lookup::Unauthorized => (false, "401".into()),
        Lookup::Timeout => (false, crate::err_code::TIMED_OUT.into()),
        Lookup::Failed => (false, "查詢失敗".into()),
    }
}
