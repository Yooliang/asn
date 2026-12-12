//! 回報匯流排的送出端（#2161 第 2c 段）：統一出口 `report(kind, data)`。電腦版與 Linux 無視窗橋共用（不依賴視窗與 ui_log，
//! 記錄由呼叫端注入）。各模組不再自己寫定時器與直接呼叫 relay，一律走這裡。
//!
//! 出口做的事：
//! 1. 只收登記表（[`KINDS`]）裡有的 kind；未登記一律拒絕、不送。
//! 2. 送出前整理：只留登記的欄位、刪掉 `redact` 與金鑰類欄位、遮掉疑似 email 與長金鑰片段。
//! 3. 內容雜湊沒變且未達保活間隔就不送。
//! 4. 每個 kind 最小間隔節流；被節流時只保留**最新值**，間隔到了再送一次，不丟。
//! 5. 手機在背景時停止送（[`Reporter::set_active`]，由 [`follow_foreground`] 接前景告知），回到前景補送一次最新值；電腦版與縮到系統匣照送；離線不加旗標。
//! 6. 失敗退避重試（1 秒、2、4…上限 5 分鐘）；收到 429 以 `retry_after_seconds` 為準；記錄只寫 kind、次數、錯誤類別，不寫內容。
//!
//! 保活：要靠呼叫端每 60 秒（或各 kind 的 keepalive_ms）呼叫一次 `report()`；`tick` 只送待送值、不會自己補送沒變的值。
//!
//! 前景／背景的來源只有手機：`set_foreground` 指令告知時走 [`follow_foreground`] 接到 `Reporter::set_active`。
//! 電腦版不接，縮到系統匣照樣送、永遠是活躍；離線不加旗標（請求本來就到不了後台，下一輪固定送出就補上）。
//!
//! 單一寫入者：同一行程內，同一個 kind 同時只有一個在途請求、一份待送值（`Mutex` 內的 per-kind 狀態）。
//! 跨行程（同一台多開）不做檔案鎖，只靠後台伺服器端的最小間隔與 `rate`／`rate_node` 限流擋住（被擋就依 retry_after 退避）。
//!
//! 時間由注入的時鐘提供、重試與釋放節流由 [`Reporter::tick`] 驅動（正式環境每秒一次，見 [`Reporter::spawn_driver`]），
//! 所以測試不需要真的等。
use crate::relay::Relay;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};

/// 一種回報的用戶端登記（要與後台 `relay.report_kinds` 對得上）
pub struct KindSpec {
    pub kind: &'static str,
    /// 兩次送出的最小間隔（毫秒）
    pub min_interval_ms: u64,
    /// 內容沒變也要再送一次的間隔（毫秒）
    pub keepalive_ms: u64,
    /// 允許的頂層欄位（其餘一律丟掉）
    pub fields: &'static [&'static str],
    /// 一定要刪掉的欄位名（任何層級）；通用的金鑰類欄位名另外一律刪
    pub redact: &'static [&'static str],
    /// 這些頂層欄位放行 email（與後台 spec 的 allow_email 同語意：只放行該欄位；欄位內的金鑰片段照遮）
    pub allow_email: &'static [&'static str],
    /// 這些頂層欄位放行疑似金鑰的字串（例如公鑰、SHA-256；與後台 allow_secret 同語意）。同時不因欄位名含 key 而被刪
    pub allow_secret: &'static [&'static str],
}

/// 用戶端登記表。目前只有測試用的 `echo`（後台 echo：欄位只有 text）
pub const KINDS: &[KindSpec] = &[KindSpec { kind: "echo", min_interval_ms: 5_000, keepalive_ms: 60_000, fields: &["text"], redact: &[], allow_email: &[], allow_secret: &[] }];

/// payload 序列化後的上限（與 Edge 的 REPORT_MAX_BYTES 一致）
pub const MAX_BYTES: usize = 65_536;
pub const GET_MAX_NODES: usize = 50;
const BACKOFF_FIRST_MS: u64 = 1_000;
const BACKOFF_MAX_MS: u64 = 300_000;
/// 給畫面的錯誤，開頭固定帶 `[report:代號]`，前端靠代號判斷、不比對中文（比照 settings 的 `CODE_*`）。
/// 永久錯誤（前端不重試）：unknown_kind、bad_request；其餘是暫時性。系統原文與 payload 一律不進這些字串
pub const CODE_UNKNOWN_KIND: &str = "[report:unknown_kind]";
pub const CODE_BAD_REQUEST: &str = "[report:bad_request]";
pub const CODE_RATE: &str = "[report:rate]";
pub const CODE_NETWORK: &str = "[report:network]";
pub const CODE_SERVER: &str = "[report:server]";
pub const CODE_NOT_READY: &str = "[report:not_ready]";

fn coded(code: &str, msg: &str) -> String {
    format!("{code} {msg}")
}
fn unknown_kind() -> String {
    coded(CODE_UNKNOWN_KIND, "不認得這種回報")
}
fn bad_request(msg: &str) -> String {
    coded(CODE_BAD_REQUEST, msg)
}
/// relay 還沒準備好（沒有金鑰、尚未連上等本機狀態）：不回系統原文
pub fn not_ready() -> String {
    coded(CODE_NOT_READY, "收發室還沒準備好，請稍後再試")
}

const MASK_EMAIL: &str = "[email]";
const MASK_SECRET: &str = "[已遮罩]";

pub fn spec_in<'a>(specs: &'a [KindSpec], kind: &str) -> Option<&'a KindSpec> {
    specs.iter().find(|s| s.kind == kind)
}

// ---- 格式檢查（與 Edge 的 KIND_RE／NODE_RE 一致）----
pub fn kind_ok(k: &str) -> bool {
    let b = k.as_bytes();
    !b.is_empty() && b.len() <= 32 && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_')
}
fn node_ok(n: &str) -> bool {
    !n.is_empty() && n.len() <= 32 && n.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

/// report_get 的預檢：kind 格式、nodes 每個格式合格、去重（保留第一次出現的順序）後 1～50 個。錯誤文字固定白話
pub fn precheck_get(kind: &str, nodes: &[String]) -> Result<Vec<String>, String> {
    if !kind_ok(kind) {
        return Err(bad_request("回報種類的格式不正確"));
    }
    if !nodes.iter().all(|n| node_ok(n)) {
        return Err(bad_request("設備代號的格式不正確"));
    }
    let mut seen = std::collections::HashSet::new();
    let uniq: Vec<String> = nodes.iter().filter(|n| seen.insert(n.as_str())).cloned().collect();
    if uniq.is_empty() {
        return Err(bad_request("請至少指定一台設備"));
    }
    if uniq.len() > GET_MAX_NODES {
        return Err(bad_request("一次最多查詢 50 台設備"));
    }
    Ok(uniq)
}

// ---- 送出前整理 ----
/// 欄位名是不是金鑰類：依底線、連字號、大小寫交界切成詞，任一個詞**等於**下列之一才算
/// （api_key、access_token、secret_value 會刪；hotkey、keyboard、tokens_used 不是）
const SECRET_WORDS: &[&str] = &["key", "token", "secret", "password", "passwd", "credential", "credentials", "apikey", "authorization", "cookie", "bearer"];
fn secret_field(field: &str) -> bool {
    let mut words: Vec<String> = vec![];
    let mut cur = String::new();
    let mut prev_lower = false;
    for c in field.chars() {
        if c == '_' || c == '-' || c == ' ' {
            words.push(std::mem::take(&mut cur));
            prev_lower = false;
            continue;
        }
        if c.is_uppercase() && prev_lower {
            words.push(std::mem::take(&mut cur));
        }
        cur.extend(c.to_lowercase());
        prev_lower = c.is_lowercase() || c.is_ascii_digit();
    }
    words.push(cur);
    words.iter().any(|w| SECRET_WORDS.contains(&w.as_str()))
}
fn email_re() -> &'static regex::Regex {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+").expect("email 規則"))
}
/// 與後台 report_check_value 的第二道防線同規則：連續 32 個以上的 [A-Za-z0-9_+=-]（**沒有 /**）
fn secret_re() -> &'static regex::Regex {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"[A-Za-z0-9_+=\-]{32,}").expect("金鑰規則"))
}
/// JWT 形狀或 sk- 開頭（整串遮掉）
fn secret_prefix_re() -> &'static regex::Regex {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"^(?:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.|sk-[A-Za-z0-9_-]{8,})").expect("金鑰前綴規則"))
}
/// 整串剛好是標準 UUID（8-4-4-4-12）或純 hex 長度恰 32／40：不是金鑰，後台預設放行
fn benign_whole(s: &str) -> bool {
    let hex = |t: &str| !t.is_empty() && t.bytes().all(|c| c.is_ascii_hexdigit());
    if matches!(s.len(), 32 | 40) && hex(s) {
        return true;
    }
    let p: Vec<&str> = s.split('-').collect();
    p.len() == 5 && p.iter().zip([8usize, 4, 4, 4, 12]).all(|(x, n)| x.len() == n && hex(x))
}
/// 只遮字串的值（不碰 key）。email_ok／secret_ok＝該欄位在登記裡明列了 allow_email／allow_secret（只放行那個欄位）
fn mask_str(s: &str, email_ok: bool, secret_ok: bool) -> String {
    if !secret_ok && secret_prefix_re().is_match(s) {
        return MASK_SECRET.to_string();
    }
    let a = if email_ok { std::borrow::Cow::Borrowed(s) } else { email_re().replace_all(s, MASK_EMAIL) };
    if secret_ok || benign_whole(s) {
        return a.into_owned();
    }
    secret_re().replace_all(&a, MASK_SECRET).into_owned()
}
fn scrub(v: &Value, redact: &[&str], email_ok: bool, secret_ok: bool) -> Value {
    match v {
        Value::String(s) => Value::String(mask_str(s, email_ok, secret_ok)),
        Value::Array(a) => Value::Array(a.iter().map(|x| scrub(x, redact, email_ok, secret_ok)).collect()),
        Value::Object(m) => {
            let mut out = Map::new();
            for (k, x) in m {
                if secret_field(k) || redact.iter().any(|r| r.eq_ignore_ascii_case(k)) {
                    continue;
                }
                // key 原樣，只遮 value
                out.insert(k.clone(), scrub(x, redact, email_ok, secret_ok));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// 整理出要送的 payload：必須是物件；只留登記欄位；刪欄位、遮 email 與金鑰片段；大小不超過上限
pub fn sanitize(spec: &KindSpec, data: &Value) -> Result<Value, String> {
    let Value::Object(m) = data else { return Err(bad_request("回報內容必須是物件")) };
    let mut kept = Map::new();
    for (k, v) in m.iter().filter(|(k, _)| spec.fields.contains(&k.as_str())) {
        let (email_ok, secret_ok) = (spec.allow_email.contains(&k.as_str()), spec.allow_secret.contains(&k.as_str()));
        if (!secret_ok && secret_field(k)) || spec.redact.iter().any(|r| r.eq_ignore_ascii_case(k)) {
            continue;
        }
        kept.insert(k.clone(), scrub(v, spec.redact, email_ok, secret_ok));
    }
    let out = Value::Object(kept);
    if out.to_string().len() > MAX_BYTES {
        return Err(bad_request("回報內容太大"));
    }
    Ok(out)
}

/// 鍵排序後的 JSON 文字再取 SHA-256：同樣內容不同鍵順序算同一份
fn canonical(v: &Value) -> Value {
    match v {
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort();
            Value::Object(keys.into_iter().map(|k| (k.clone(), canonical(&m[k]))).collect())
        }
        Value::Array(a) => Value::Array(a.iter().map(canonical).collect()),
        o => o.clone(),
    }
}
pub fn hash_of(v: &Value) -> [u8; 32] {
    Sha256::digest(canonical(v).to_string().as_bytes()).into()
}

// ---- 後端 ----
#[derive(Debug, Clone, PartialEq)]
pub enum SendErr {
    /// 後台限流（429）：多久後可再送（毫秒）；node＝整台設備的限流
    Rate { retry_after_ms: u64, node: bool },
    /// 連不上（含逾時）
    Network,
    /// 後台 5xx
    Server(u16),
    /// 後台明確拒絕這份內容（4xx 非限流）：重送也一樣，丟掉這個值。帶代碼（只留 [a-z0-9_]）
    Rejected(String),
}
impl SendErr {
    /// 錯誤類別（給記錄用，不含內容）
    pub fn class(&self) -> String {
        match self {
            SendErr::Rate { node: false, .. } => "rate".into(),
            SendErr::Rate { node: true, .. } => "rate_node".into(),
            SendErr::Network => "network".into(),
            SendErr::Server(c) => format!("server:{c}"),
            SendErr::Rejected(c) => format!("rejected:{c}"),
        }
    }
}

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// 可注入的後端：測試用假的，正式用 [`RelayBackend`]
pub trait Backend: Send + Sync + 'static {
    /// 送一份回報；成功回後台說的 changed
    fn send<'a>(&'a self, kind: &'a str, payload: &'a Value) -> BoxFut<'a, Result<bool, SendErr>>;
    /// 讀別台的回報（nodes 已預檢）
    fn get<'a>(&'a self, kind: &'a str, nodes: &'a [String]) -> BoxFut<'a, Result<Value, String>>;
}

pub struct RelayBackend(pub Arc<Relay>);

fn clean_code(s: &str) -> String {
    let c: String = s.chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '_').take(32).collect();
    if c.is_empty() { "unknown".into() } else { c }
}

/// 把後台的 HTTP 回應對成結果（純函式，方便測）。拒絕原因取 `rejected_reason`，沒有就取 `error`
pub fn map_send_response(status: u16, body: &Value) -> Result<bool, SendErr> {
    let reason = body.get("rejected_reason").or_else(|| body.get("error")).and_then(Value::as_str).unwrap_or("");
    match status {
        200..=299 => Ok(body.get("changed").and_then(Value::as_bool).unwrap_or(false)),
        429 => {
            let secs = body.get("retry_after_seconds").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 1.0).unwrap_or(1.0).min(3600.0);
            Err(SendErr::Rate { retry_after_ms: (secs.ceil() as u64) * 1000, node: reason == "rate_node" })
        }
        500..=599 => Err(SendErr::Server(status)),
        s => Err(SendErr::Rejected(if reason.is_empty() { s.to_string() } else { clean_code(reason) })),
    }
}

impl Backend for RelayBackend {
    fn send<'a>(&'a self, kind: &'a str, payload: &'a Value) -> BoxFut<'a, Result<bool, SendErr>> {
        Box::pin(async move {
            match self.0.api_status("report", json!({ "kind": kind, "payload": payload })).await {
                Ok((status, body)) => map_send_response(status, &body),
                Err(_) => Err(SendErr::Network),
            }
        })
    }
    fn get<'a>(&'a self, kind: &'a str, nodes: &'a [String]) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            match self.0.api_status("report_get", json!({ "kind": kind, "nodes": nodes })).await {
                Ok((200..=299, body)) => Ok(body),
                Ok((404, _)) => Err(unknown_kind()),
                Ok((429, _)) => Err(coded(CODE_RATE, "查詢太頻繁，請稍後再試")),
                Ok((400 | 413 | 422, _)) => Err(bad_request("查詢內容不正確")),
                Ok(_) => Err(coded(CODE_SERVER, "收發室暫時沒有正常回應，請稍後再試")),
                Err(_) => Err(coded(CODE_NETWORK, "連不上收發室，請稍後再試")),
            }
        })
    }
}

// ---- 出口 ----
#[derive(Default)]
struct KState {
    /// 最新的待送值（含雜湊）；比它舊的值直接被蓋掉
    pending: Option<(Value, [u8; 32])>,
    /// 最後一次成功送出的內容雜湊與時間
    last_hash: Option<[u8; 32]>,
    last_sent_at: Option<u64>,
    last_attempt_at: Option<u64>,
    /// 失敗後最早可再試的時間
    retry_at: u64,
    /// 連續「網路／5xx」失敗次數：只有它決定退避長度（429 與後台拒絕有自己的等待來源，不累加）
    fails: u32,
    /// 連續各類失敗總次數：只給記錄的「第幾次」與「已恢復」用
    errs: u32,
    net_wait: bool,
    inflight: bool,
}
struct Inner {
    active: bool,
    /// 後台回 rate_node（整台設備的總量上限）時所有 kind 一起等到這個時間；一般 rate 只影響該 kind
    global_retry_at: u64,
    kinds: HashMap<&'static str, KState>,
}

pub struct Reporter {
    backend: Arc<dyn Backend>,
    specs: &'static [KindSpec],
    clock: Arc<dyn Fn() -> u64 + Send + Sync>,
    log: Arc<dyn Fn(&str) + Send + Sync>,
    st: Mutex<Inner>,
}

pub fn backoff_ms(fails: u32) -> u64 {
    BACKOFF_FIRST_MS.saturating_mul(1u64 << fails.saturating_sub(1).min(20)).min(BACKOFF_MAX_MS)
}

impl Reporter {
    pub fn new(backend: Arc<dyn Backend>, clock: Arc<dyn Fn() -> u64 + Send + Sync>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Reporter {
        Reporter::with_specs(backend, KINDS, clock, log)
    }
    pub fn with_specs(backend: Arc<dyn Backend>, specs: &'static [KindSpec], clock: Arc<dyn Fn() -> u64 + Send + Sync>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Reporter {
        Reporter { backend, specs, clock, log, st: Mutex::new(Inner { active: true, global_retry_at: 0, kinds: HashMap::new() }) }
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.st.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// 統一送出口。回 Err 只有「不認得的 kind」或「內容不合格」（固定白話）；網路與後台的失敗在背景重試、不回錯
    pub async fn report(&self, kind: &str, data: Value) -> Result<(), String> {
        let spec = spec_in(self.specs, kind).ok_or_else(unknown_kind)?;
        let payload = sanitize(spec, &data)?;
        let hash = hash_of(&payload);
        let now = (self.clock)();
        {
            let mut g = self.lock();
            let ks = g.kinds.entry(spec.kind).or_default();
            let fresh = ks.last_sent_at.is_some_and(|t| now.saturating_sub(t) < spec.keepalive_ms);
            if ks.last_hash == Some(hash) && fresh && !ks.inflight {
                // 跟最後送出的一樣、也還沒到保活：不送，連較舊的待送值也作廢（最新值就是已送出的那份）。
                // 有請求在途時不能這樣判：在途那份送完後最後送出的就變了，這個「舊值」反而是最新值，要留著待送
                ks.pending = None;
                return Ok(());
            }
            ks.pending = Some((payload, hash));
        }
        self.pump(spec).await;
        Ok(())
    }

    /// 前景／在線狀態：false＝停止送（待送值留著、只保留最新）；回到 true 立刻補送一次
    pub async fn set_active(&self, active: bool) {
        if self.set_active_now(active) {
            self.tick().await;
        }
    }

    pub fn set_active_now(&self, active: bool) -> bool {
        let mut g = self.lock();
        let was = std::mem::replace(&mut g.active, active);
        let back = active && !was;
        if back {
            for ks in g.kinds.values_mut().filter(|k| k.net_wait) {
                ks.retry_at = 0;
            }
        }
        back
    }

    /// 把到期的都送一送（重試時間到、節流間隔到、回到前景）。正式環境每秒呼叫一次
    pub async fn tick(&self) {
        for spec in self.specs {
            self.pump(spec).await;
        }
    }

    pub fn spawn_driver(self: &Arc<Self>) {
        let me = self.clone();
        crate::rt::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                me.tick().await;
            }
        });
    }

    /// 這個 kind 的待送值到期就送一次（同 kind 同時只有一個在途請求）
    async fn pump(&self, spec: &KindSpec) {
        let now = (self.clock)();
        let (value, hash, n_before) = {
            let mut g = self.lock();
            if !g.active {
                return;
            }
            let global_wait = now < g.global_retry_at;
            let ks = g.kinds.entry(spec.kind).or_default();
            let due = ks.last_attempt_at.map_or(0, |t| t.saturating_add(spec.min_interval_ms));
            if global_wait || ks.inflight || ks.pending.is_none() || now < ks.retry_at || now < due {
                return;
            }
            let (v, h) = ks.pending.take().expect("剛檢查過");
            ks.inflight = true;
            ks.last_attempt_at = Some(now);
            (v, h, ks.errs)
        };
        let res = self.backend.send(spec.kind, &value).await;
        let now2 = (self.clock)();
        let mut line = None;
        {
            let mut g = self.lock();
            if let Err(SendErr::Rate { retry_after_ms, node: true }) = &res {
                g.global_retry_at = g.global_retry_at.max(now2.saturating_add(*retry_after_ms));
            }
            let ks = g.kinds.entry(spec.kind).or_default();
            ks.inflight = false;
            let requeue = |ks: &mut KState| {
                if ks.pending.is_none() {
                    ks.pending = Some((value.clone(), hash));
                }
            };
            match &res {
                Ok(_) => {
                    ks.last_hash = Some(hash);
                    ks.last_sent_at = Some(now2);
                    ks.fails = 0;
                    ks.errs = 0;
                    ks.net_wait = false;
                    ks.retry_at = 0;
                    if n_before > 0 {
                        line = Some(format!("回報 kind={} 已恢復（失敗 {n_before} 次後送出）", spec.kind));
                    }
                }
                Err(e) => {
                    ks.errs += 1;
                    match e {
                        SendErr::Rate { retry_after_ms, .. } => {
                            ks.net_wait = false;
                            ks.retry_at = now2.saturating_add(*retry_after_ms);
                            requeue(ks);
                        }
                        SendErr::Network | SendErr::Server(_) => {
                            ks.fails += 1;
                            ks.net_wait = true;
                            ks.retry_at = now2.saturating_add(backoff_ms(ks.fails));
                            requeue(ks);
                        }
                        // 後台說這份內容不行：重送也一樣，丟掉；之後有新內容照常送
                        SendErr::Rejected(_) => {
                            ks.net_wait = false;
                            ks.retry_at = 0;
                        }
                    }
                    line = Some(format!("回報 kind={} 失敗第 {} 次 類別={}", spec.kind, ks.errs, e.class()));
                }
            }
        }
        if let Some(l) = line {
            (self.log)(&l);
        }
    }

    /// 讀別台的回報（預檢後直接問後台）
    pub async fn get(&self, kind: &str, nodes: &[String]) -> Result<Value, String> {
        let nodes = precheck_get(kind, nodes)?;
        self.backend.get(kind, &nodes).await
    }
}

// ---- 行程內唯一的出口（Tauri 指令用）----
static GLOBAL: OnceLock<Arc<Reporter>> = OnceLock::new();

/// 取得（第一次呼叫時建立並啟動每秒驅動）行程內唯一的 Reporter。log 只在第一次建立時採用
pub fn global(relay: Arc<Relay>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Arc<Reporter> {
    GLOBAL
        .get_or_init(|| {
            let (reports, fg) = (relay.reports_foreground(), relay.is_foreground());
            let r = Arc::new(Reporter::new(Arc::new(RelayBackend(relay)), Arc::new(crate::heartbeat::now_ms), log));
            follow_foreground(&r, reports, fg);
            r.spawn_driver();
            r
        })
        .clone()
}

pub fn follow_foreground(reporter: &Reporter, reports_foreground: bool, foreground: bool) -> bool {
    reports_foreground && reporter.set_active_now(foreground)
}

#[path = "report/tests_foreground.rs"]
#[cfg(test)]
mod tests_foreground;

#[path = "report/tests.rs"]
#[cfg(test)]
mod tests;
