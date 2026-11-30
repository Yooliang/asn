//! 桌面登入（Supabase OAuth，PKCE）：系統瀏覽器登入 → 本機回送位址收授權碼 → 用驗證碼換權杖。
//!
//! 回呼用 `http://127.0.0.1:<埠>/callback`（埠從 49200～49219 挑第一個可用的）：開發與安裝版都能跑、不必改登錄檔、
//! 不被別的程式註冊同名網址協定搶走；伺服器只收一次有效回呼，5 分鐘沒有就關閉。
//! 權杖只在這個模組與 Rust 記憶體：存取憑證只放記憶體，更新憑證存 Windows 的 DPAPI 加密檔（其他系統是 0600 檔）；
//! 不進 log、不傳前端（前端只拿得到「有沒有登入、email」）。
use base64::Engine;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 回呼埠範圍：要在 Supabase 後台逐個加進 Redirect URLs 白名單（見 docs/AUTH.md）
pub const PORT_FIRST: u16 = 49200;
pub const PORT_LAST: u16 = 49219;
pub const CALLBACK_PATH: &str = "/callback";
pub const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
pub const PROVIDERS: [&str; 2] = ["google", "github"];

// ---------- 亂數、PKCE、state ----------

fn b64u(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn random_b64u(n: usize) -> String {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).expect("系統亂數不可用");
    b64u(&buf)
}

/// PKCE 驗證碼：32 位元組亂數 → 43 字元（RFC 7636 要 43～128）
pub fn new_verifier() -> String {
    random_b64u(32)
}
/// S256：BASE64URL(SHA256(驗證碼))
pub fn challenge_of(verifier: &str) -> String {
    b64u(&Sha256::digest(verifier.as_bytes()))
}
/// OAuth state：16 位元組亂數 → 22 字元
pub fn new_state() -> String {
    random_b64u(16)
}
/// 每台電腦自己的亂數識別（同一帳號下用來認出「同一台」）：18 位元組 → 24 字元
pub fn new_device_id() -> String {
    random_b64u(18)
}

pub fn provider_ok(p: &str) -> bool {
    PROVIDERS.contains(&p)
}

/// 後台網址（含 /functions/v1/relay）→ Supabase 專案根網址；不是這個形狀就取到主機為止
pub fn auth_base_from(relay_url: &str) -> String {
    let u = relay_url.trim().trim_end_matches('/');
    match u.strip_suffix("/functions/v1/relay") {
        Some(b) => b.to_string(),
        None => {
            let (scheme, rest) = u.split_once("://").unwrap_or(("https", u));
            format!("{scheme}://{}", rest.split('/').next().unwrap_or(""))
        }
    }
}

pub fn redirect_to(port: u16, state: &str) -> String {
    format!("http://127.0.0.1:{port}{CALLBACK_PATH}?state={state}")
}

pub fn authorize_url(auth_base: &str, provider: &str, redirect: &str, challenge: &str) -> Result<String, String> {
    if !provider_ok(provider) {
        return Err("不支援這種登入方式".into());
    }
    Ok(format!(
        "{auth_base}/auth/v1/authorize?provider={provider}&redirect_to={}&code_challenge={challenge}&code_challenge_method=s256",
        crate::relay::encode_component(redirect)
    ))
}

// ---------- 回呼解析 ----------

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() && hex_val(b[i + 1]).is_some() && hex_val(b[i + 2]).is_some() => {
                out.push(hex_val(b[i + 1]).unwrap() * 16 + hex_val(b[i + 2]).unwrap());
                i += 2;
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_query(q: &str) -> Vec<(String, String)> {
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (percent_decode(k), percent_decode(v))
        })
        .collect()
}

/// 常數時間比較（state 不要用會提早離開的比較）
pub fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[derive(Debug, PartialEq)]
pub enum CallbackKind {
    /// 授權碼（state 已驗過）
    Code(String),
    /// 供應商或後台回報登入失敗（state 已驗過）
    Failed(String),
    /// 不是我們的回呼（路徑不對、不是 GET、Host 不對、state 缺或不符、沒有 code 也沒有 error）：回 4xx，繼續等
    Rejected(u16),
}

/// 解析請求（請求行＋標頭文字）。只認 `GET /callback?...`，Host 要是 127.0.0.1:<埠> 或 localhost:<埠>（擋 DNS 重綁定），state 一定要一致。
pub fn classify_request(head: &str, expect_state: &str, port: u16) -> CallbackKind {
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut parts = first.split(' ');
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    if method != "GET" {
        return CallbackKind::Rejected(405);
    }
    let host_ok = lines
        .filter_map(|l| l.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("host"))
        .all(|(_, v)| {
            let v = v.trim();
            v == format!("127.0.0.1:{port}") || v == format!("localhost:{port}")
        });
    if !host_ok {
        return CallbackKind::Rejected(400);
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != CALLBACK_PATH {
        return CallbackKind::Rejected(404);
    }
    let q = parse_query(query);
    let get = |k: &str| q.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    match get("state") {
        Some(s) if same_secret(s, expect_state) => {}
        _ => return CallbackKind::Rejected(400),
    }
    if let Some(code) = get("code").filter(|c| !c.is_empty() && c.len() <= 2048) {
        return CallbackKind::Code(code.to_string());
    }
    if get("error").is_some() || get("error_description").is_some() {
        let why = get("error_description").or(get("error")).unwrap_or("").chars().take(200).collect::<String>();
        return CallbackKind::Failed(why);
    }
    CallbackKind::Rejected(400)
}

const PAGE_OK: &str = "<!doctype html><meta charset=\"utf-8\"><title>ASN</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>登入完成</h2><p>可以回到 ASN 了，這個分頁可以關掉。</p>";
/// 安卓版的完成頁：瀏覽器停在這一頁，要把使用者帶回 ASN。先用 meta 轉址自動帶回；被瀏覽器擋下（沒有點擊動作）時，
/// 大按鈕用 intent 網址（指定套件名）叫回 ASN。回 ASN 用的是 AndroidManifest 裡 MainActivity 的 `tw.yooliang.asn` 網址協定，不帶任何權杖。
pub const PAGE_OK_ANDROID: &str = "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"refresh\" content=\"1;url=intent://login-done#Intent;scheme=tw.yooliang.asn;package=tw.yooliang.asn;end\"><title>ASN</title><body style=\"font-family:sans-serif;text-align:center;margin-top:18vh\"><h2>登入完成</h2><p>正在回到 ASN…</p><p><a href=\"intent://login-done#Intent;scheme=tw.yooliang.asn;package=tw.yooliang.asn;end\" style=\"display:inline-block;padding:14px 28px;border-radius:10px;background:#2f6fb5;color:#fff;font-size:18px;text-decoration:none\">回到 ASN</a></p>";
/// 回呼成功時回給瀏覽器的頁面：電腦版是「可以回到 ASN 了」，安卓版多帶一個回 App 的按鈕
pub fn page_ok() -> &'static str {
    if cfg!(target_os = "android") { PAGE_OK_ANDROID } else { PAGE_OK }
}
const PAGE_FAIL: &str = "<!doctype html><meta charset=\"utf-8\"><title>ASN</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>登入沒有完成</h2><p>請回到 ASN 再試一次。</p>";
const PAGE_BAD: &str = "<!doctype html><meta charset=\"utf-8\"><title>ASN</title><body><p>無效的請求。</p>";

fn respond(stream: &mut TcpStream, status: u16, body: &str) {
    let reason = match status {
        200 => "OK",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Bad Request",
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// 在 49200～49219 挑第一個綁得起來的埠（只綁 127.0.0.1）
pub fn bind_loopback() -> Result<(TcpListener, u16), String> {
    for port in PORT_FIRST..=PORT_LAST {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", port)) {
            return Ok((l, port));
        }
    }
    Err(format!("本機的 {PORT_FIRST}～{PORT_LAST} 埠都被占用了，沒辦法接登入回呼"))
}

/// 等一次有效回呼。回授權碼；逾時、被取消、登入失敗都回錯誤字串。最多處理 30 條連線（防亂打），整個伺服器隨函式結束關閉。
pub fn wait_for_code(listener: TcpListener, port: u16, expect_state: &str, timeout: Duration, cancel: &AtomicBool) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + timeout;
    let mut handled = 0;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消登入".into());
        }
        if Instant::now() >= deadline {
            return Err("登入逾時，請再試一次".into());
        }
        match listener.accept() {
            Ok((mut s, _)) => {
                handled += 1;
                if handled > 30 {
                    return Err("登入回呼收到太多無關的請求，已停止".into());
                }
                let _ = s.set_nonblocking(false);
                let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 8192];
                let mut n = 0;
                while n < buf.len() {
                    match s.read(&mut buf[n..]) {
                        Ok(0) | Err(_) => break,
                        Ok(k) => {
                            n += k;
                            if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                                break;
                            }
                        }
                    }
                }
                let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                match classify_request(&head, expect_state, port) {
                    CallbackKind::Code(c) => {
                        respond(&mut s, 200, page_ok());
                        return Ok(c);
                    }
                    CallbackKind::Failed(why) => {
                        respond(&mut s, 200, PAGE_FAIL);
                        return Err(format!("登入沒有完成：{why}"));
                    }
                    CallbackKind::Rejected(code) => respond(&mut s, code, PAGE_BAD),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(format!("接登入回呼失敗：{e}")),
        }
    }
}

// ---------- 權杖 ----------

/// 一次登入的權杖。刻意不實作 Debug／Display／Serialize，免得不小心印出或傳給前端。
#[derive(Clone)]
pub struct Session {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at_ms: u64,
    pub email: Option<String>,
    /// 登入帳號的頭像網址（Supabase 使用者資料的 avatar_url／picture），只用來下載一次存成本機小圖
    pub avatar_url: Option<String>,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl Session {
    /// 還有至少 margin_ms 才過期
    pub fn fresh(&self, now: u64, margin_ms: u64) -> bool {
        self.expires_at_ms > now + margin_ms
    }
}

#[derive(Deserialize)]
struct TokenMeta {
    avatar_url: Option<String>,
    picture: Option<String>,
}
#[derive(Deserialize)]
struct TokenUser {
    email: Option<String>,
    user_metadata: Option<TokenMeta>,
}
#[derive(Deserialize)]
struct TokenResp {
    access_token: String,
    refresh_token: String,
    #[serde(default)]
    expires_in: u64,
    user: Option<TokenUser>,
}
#[derive(Deserialize)]
struct TokenErr {
    #[serde(alias = "error_description", alias = "msg", alias = "message")]
    error_description: Option<String>,
}

/// 後台回的權杖 JSON → Session。缺欄位或空值都算失敗
pub fn session_from_json(text: &str, now: u64) -> Result<Session, String> {
    let r: TokenResp = serde_json::from_str(text).map_err(|_| "後台回應的格式不對".to_string())?;
    if r.access_token.is_empty() || r.refresh_token.is_empty() {
        return Err("後台沒有回登入憑證".into());
    }
    let secs = if r.expires_in == 0 { 3600 } else { r.expires_in };
    Ok(Session {
        access_token: r.access_token,
        refresh_token: r.refresh_token,
        expires_at_ms: now + secs * 1000,
        email: r.user.as_ref().and_then(|u| u.email.clone()).filter(|e| !e.is_empty()),
        avatar_url: r.user.and_then(|u| u.user_metadata).and_then(|m| m.avatar_url.or(m.picture)).filter(|e| !e.is_empty()),
    })
}

#[derive(Debug)]
pub enum AuthFail {
    /// 登入憑證被後台拒絕（過期、撤銷、授權碼不對）：需要重新登入。第二欄是給記錄用的狀態碼與錯誤代碼
    Rejected(String, String),
    /// 更新憑證「已經用過了」（後台輪替過、這把是舊的）：先重讀存檔與記憶體，有比較新的就改用新的，真的沒有才當登入失效（#1764 B）
    Reused(String, String),
    /// 後台回了 4xx、但錯誤代碼不是「憑證確定失效」那幾種（401、403、404、不認得的）：多半是閘道、維護或設定問題，
    /// 不能因此清掉登入；當成暫時錯誤退避重試並記錄，連續好幾次由畫面提示重新登入（#1764 B）
    Doubtful(String, String),
    /// 網路或後台暫時有問題：不必清掉已存的登入
    Transient(String),
}

/// 更新憑證被後台回 4xx 時，錯誤代碼代表的意思
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RefreshVerdict {
    /// 憑證確定失效（找不到、session 不見了或過期、授權無效）：要重新登入
    Definitive,
    /// 這把更新憑證已經用過
    Reused,
    /// 其他：不確定
    Doubtful,
}

/// 依錯誤代碼（與舊版後台才有的說明文字）判斷。只有明確的代碼才算「確定失效」
pub(crate) fn refresh_verdict(code: &str, why: &str) -> RefreshVerdict {
    let w = why.to_ascii_lowercase();
    match code {
        "refresh_token_already_used" => RefreshVerdict::Reused,
        "invalid_grant" if w.contains("already used") => RefreshVerdict::Reused,
        // 帳號被停用、被刪除（Supabase 的 user_banned、user_not_found）：登入不可能再恢復
        "refresh_token_not_found" | "session_not_found" | "session_expired" | "invalid_grant" | "user_banned" | "user_not_found" => RefreshVerdict::Definitive,
        _ => RefreshVerdict::Doubtful,
    }
}

/// 連續這麼多次「不確定的 4xx」就當作登入有問題，交給畫面提示重新登入（不清掉登入檔）
const DOUBTFUL_LIMIT: u32 = 5;
/// 新憑證存檔最多試幾次
const SAVE_TRIES: u32 = 3;

/// 登入的世代閘：登入、登出都會換一代（並與寫檔互斥）。背景換憑證回來要寫檔時，若世代已經不是開始換的那一代，
/// 代表中間有人重新登入或登出了，這把換出來的憑證屬於舊的登入，不能寫回去蓋掉新登入（#1764 B 審查）
struct Gate {
    lock: Mutex<()>,
    epoch: std::sync::atomic::AtomicU64,
}

impl Gate {
    fn new() -> Self {
        Self { lock: Mutex::new(()), epoch: std::sync::atomic::AtomicU64::new(0) }
    }
    fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }
    fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// 存檔，失敗就重試（間隔很短）並記錄；回最後有沒有存成功。記錄只有次數與儲存層回的固定說明。
/// 每次寫之前在閘裡確認世代沒變；變了就不寫（回 false）
async fn save_with_retry(store: &Arc<dyn TokenStore>, l: &StoredLogin, note: &Option<Arc<dyn Fn(&str) + Send + Sync>>, gate: &Gate, epoch: u64) -> bool {
    let mut last = String::new();
    for i in 0..SAVE_TRIES {
        let res = {
            let _g = gate.guard();
            if gate.epoch() != epoch {
                if let Some(n) = note {
                    n("換憑證期間登入已變更，這把換到的憑證不存檔");
                }
                return false;
            }
            store.save(l)
        };
        match res {
            Ok(()) => {
                if i > 0 {
                    if let Some(n) = note {
                        n(&format!("新登入憑證存檔重試後成功（第 {} 次）", i + 1));
                    }
                }
                return true;
            }
            Err(e) => last = e,
        }
        if i + 1 < SAVE_TRIES {
            tokio::time::sleep(Duration::from_millis(if cfg!(test) { 0 } else { 300 })).await;
        }
    }
    if let Some(n) = note {
        let why: String = last.chars().take(80).collect();
        n(&format!("新登入憑證存檔失敗（試了 {SAVE_TRIES} 次），先留在記憶體、稍後再存：{why}"));
    }
    false
}

/// 這幾個 4xx 是「晚點再試」（逾時、衝突、太早、太頻繁），不是憑證有問題：不能因此登出
fn temporary_client_error(status: u16) -> bool {
    matches!(status, 408 | 409 | 425 | 429)
}

/// 登入服務回的錯誤代碼，給 log 用（只留英數與底線，不帶其他內容）
fn token_error_code(text: &str) -> String {
    let v: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let code = v.get("error_code").and_then(|c| c.as_str()).or_else(|| v.get("error").and_then(|c| c.as_str())).unwrap_or("");
    code.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect()
}

async fn token_request(client: &reqwest::Client, auth_base: &str, anon: &str, grant: &str, body: serde_json::Value) -> Result<Session, AuthFail> {
    let r = client
        .post(format!("{auth_base}/auth/v1/token?grant_type={grant}"))
        .header("apikey", anon)
        .timeout(Duration::from_secs(20))
        .json(&body)
        .send()
        .await
        .map_err(|_| AuthFail::Transient("連不上登入服務".into()))?;
    let status = r.status();
    let text = r.text().await.map_err(|_| AuthFail::Transient("讀不到登入服務的回應".into()))?;
    if status.is_success() {
        return session_from_json(&text, now_ms()).map_err(AuthFail::Transient);
    }
    let why = serde_json::from_str::<TokenErr>(&text).ok().and_then(|e| e.error_description).unwrap_or_default();
    let why: String = why.chars().take(120).collect();
    if status.is_client_error() && !temporary_client_error(status.as_u16()) {
        let code = token_error_code(&text);
        let detail = format!("status={} error_code={}", status.as_u16(), code);
        let msg = if why.is_empty() { format!("登入服務拒絕（{}）", status.as_u16()) } else { why.clone() };
        // 換登入碼（登入流程）照舊：被拒就是被拒。更新憑證只有明確的錯誤代碼才算失效（#1764 B）
        if grant != "refresh_token" {
            return Err(AuthFail::Rejected(msg, detail));
        }
        match refresh_verdict(&code, &why) {
            RefreshVerdict::Definitive => Err(AuthFail::Rejected(msg, detail)),
            RefreshVerdict::Reused => Err(AuthFail::Reused(msg, detail)),
            RefreshVerdict::Doubtful => Err(AuthFail::Doubtful(msg, detail)),
        }
    } else {
        Err(AuthFail::Transient(format!("登入服務暫時有問題（{}）", status.as_u16())))
    }
}

pub async fn exchange_code(client: &reqwest::Client, auth_base: &str, anon: &str, code: &str, verifier: &str) -> Result<Session, AuthFail> {
    token_request(client, auth_base, anon, "pkce", serde_json::json!({ "auth_code": code, "code_verifier": verifier })).await
}

pub async fn refresh(client: &reqwest::Client, auth_base: &str, anon: &str, refresh_token: &str) -> Result<Session, AuthFail> {
    token_request(client, auth_base, anon, "refresh_token", serde_json::json!({ "refresh_token": refresh_token })).await
}

// ---------- 儲存層 ----------

/// 存在磁碟上的登入：只有更新憑證與 email（存取憑證不落地）
#[derive(Clone, PartialEq)]
pub struct StoredLogin {
    pub refresh_token: String,
    pub email: Option<String>,
}

pub trait TokenStore: Send + Sync {
    fn load(&self) -> Result<Option<StoredLogin>, String>;
    fn save(&self, login: &StoredLogin) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

pub(crate) fn encode_login(l: &StoredLogin) -> Vec<u8> {
    serde_json::json!({ "refresh_token": l.refresh_token, "email": l.email }).to_string().into_bytes()
}
pub(crate) fn decode_login(b: &[u8]) -> Option<StoredLogin> {
    let v: serde_json::Value = serde_json::from_slice(b).ok()?;
    let rt = v.get("refresh_token")?.as_str()?.to_string();
    if rt.is_empty() {
        return None;
    }
    Some(StoredLogin { refresh_token: rt, email: v.get("email").and_then(|e| e.as_str()).map(String::from) })
}

/// 把明文包成只有本人讀得出的位元組（Windows＝DPAPI；其他系統沒有系統層加密，靠 0600 檔案權限）
pub trait Protector: Send + Sync {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String>;
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String>;
    /// 會把內容包起來（系統金鑰庫）：讀到舊的明文檔時要順手升級
    fn seals(&self) -> bool {
        false
    }
    /// 這段內容已經是這個保護層包過的（不是舊的明文）。預設看 Linux 金鑰庫的前綴
    fn wrapped(&self, sealed: &[u8]) -> bool {
        crate::keystore::is_sealed(sealed)
    }
    /// 解不開的原因是「包裝金鑰確定不在了」（只有手機金鑰庫會回 true）：呼叫端才可以重產一把新的
    fn key_lost(&self, _err: &str) -> bool {
        false
    }
}

/// 登入時 Windows 沒辦法保存登入資料，畫面上看到的話：要讓人看得懂、能照著做；詳細原因只進 ui.log
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const SAVE_FAIL_TEXT: &str = "這台電腦的 Windows 沒辦法保存登入資料。請用平常的方式登入 Windows 再開 ASN（不要用系統管理員或排程啟動）；如果最近被重設過 Windows 密碼，請先用舊密碼登入一次";

/// 寫進 ui.log 的一行：哪個動作失敗、系統回的錯誤碼（只有動作名與碼，沒有任何資料內容）
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn dpapi_err_line(op: &str, code: u32) -> String {
    format!("Windows {op}失敗 0x{code:08X}")
}

/// 機器資料夾（ui.log 所在）：加解密失敗的原因要留紀錄，這幾支函式拿不到 app handle，啟動時設定一次
#[cfg(windows)]
static DPAPI_LOG_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

#[cfg(windows)]
pub fn set_dpapi_log_dir(dir: &Path) {
    let _ = DPAPI_LOG_DIR.set(dir.to_path_buf());
}

/// 同一組（動作、錯誤碼）這次啟動已經記過：登入檔一直解不開時，每次查登入狀態都會再解一次，不要讓 ui.log 一直重複同一行
#[cfg_attr(not(windows), allow(dead_code))]
fn dpapi_first_seen(seen: &std::sync::Mutex<std::collections::HashSet<(String, u32)>>, op: &str, code: u32) -> bool {
    seen.lock().unwrap_or_else(|e| e.into_inner()).insert((op.to_string(), code))
}

#[cfg(windows)]
fn dpapi_log(op: &str, code: u32) {
    static SEEN: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<(String, u32)>>> = std::sync::LazyLock::new(Default::default);
    if !dpapi_first_seen(&SEEN, op, code) {
        return;
    }
    let line = dpapi_err_line(op, code);
    elog!("[ASN] {line}");
    if let Some(dir) = DPAPI_LOG_DIR.get() {
        let _ = crate::ui_log::append(dir, &[format!("{} info [ASN] {line}", crate::quota_core::iso_secs(now_ms() as i64))]);
    }
}

#[cfg(windows)]
pub struct Dpapi;
#[cfg(windows)]
const DPAPI_ENTROPY: &[u8] = b"asn-login-v1";

/// Windows 的 DPAPI（目前使用者）：加密。`entropy` 綁用途（登入資料、某個節點的金鑰檔），換別的 entropy 就解不開
#[cfg(windows)]
pub(crate) fn dpapi_protect(plain: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: plain.len() as u32, pbData: plain.as_ptr() as *mut u8 };
    let ent = CRYPT_INTEGER_BLOB { cbData: entropy.len() as u32, pbData: entropy.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // CRYPTPROTECT_UI_FORBIDDEN = 1
    let ok = unsafe { CryptProtectData(&input, std::ptr::null(), &ent, std::ptr::null(), std::ptr::null(), 1, &mut out) };
    if ok == 0 || out.pbData.is_null() {
        dpapi_log("加密", unsafe { GetLastError() });
        return Err(SAVE_FAIL_TEXT.into());
    }
    let v = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
    unsafe {
        std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);   // 系統配的緩衝放回去前先清零
        LocalFree(out.pbData as _)
    };
    Ok(v)
}

/// Windows 的 DPAPI（目前使用者）：解密，`entropy` 要和加密時相同
#[cfg(windows)]
pub(crate) fn dpapi_unprotect(sealed: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: sealed.len() as u32, pbData: sealed.as_ptr() as *mut u8 };
    let ent = CRYPT_INTEGER_BLOB { cbData: entropy.len() as u32, pbData: entropy.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let ok = unsafe { CryptUnprotectData(&input, std::ptr::null_mut(), &ent, std::ptr::null(), std::ptr::null(), 1, &mut out) };
    if ok == 0 || out.pbData.is_null() {
        // 解密失敗不會上畫面（讀不開當作沒登入），文字照舊，只多記錯誤碼
        dpapi_log("解密", unsafe { GetLastError() });
        return Err("Windows 解密失敗（可能不是這個使用者存的）".into());
    }
    let v = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
    unsafe {
        std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);   // 解出來的明文：系統配的緩衝放回去前先清零
        LocalFree(out.pbData as _)
    };
    Ok(v)
}

#[cfg(windows)]
impl Protector for Dpapi {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        dpapi_protect(plain, DPAPI_ENTROPY)
    }
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        dpapi_unprotect(sealed, DPAPI_ENTROPY)
    }
}

/// 非 Windows：不加密（沒有統一的系統金鑰庫可用），只靠檔案權限 0600
#[cfg_attr(any(windows, target_os = "android"), allow(dead_code))]
pub struct PlainFile;
impl Protector for PlainFile {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        Ok(plain.to_vec())
    }
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        Ok(sealed.to_vec())
    }
}

/// 資料夾裡的 login.bin；內容經 Protector 包過（手機改用 secret_file::SealedLoginStore）
#[cfg_attr(target_os = "android", allow(dead_code))]
pub struct FileStore<P: Protector> {
    pub path: PathBuf,
    pub prot: P,
}

impl<P: Protector> TokenStore for FileStore<P> {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        let sealed = match std::fs::read(&self.path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("讀不到登入存檔：{e}")),
        };
        // 解不開或格式壞掉＝當作沒登入（不丟內容）
        let login = self.prot.unprotect(&sealed).ok().and_then(|p| decode_login(&p));
        // 舊的明文檔、這次有系統金鑰庫：讀到的同時升級成包過的（失敗就維持原樣，不影響使用）
        if let Some(l) = &login {
            if self.prot.seals() && !self.prot.wrapped(&sealed) {
                if let Err(e) = self.save(l) {
                    elog!("[ASN] 登入存檔升級失敗（照舊可用）：{e}");
                }
            }
        }
        Ok(login)
    }
    fn save(&self, login: &StoredLogin) -> Result<(), String> {
        let sealed = self.prot.protect(&encode_login(login))?;
        if let Some(p) = self.path.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        // 暫存檔建立時就是 0600、寫完再換名（和設備金鑰同一套，不是寫好才改權限）
        crate::device_id::write_private(&self.path, &sealed).map_err(|e| e.to_string())
    }
    fn clear(&self) -> Result<(), String> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("刪不掉登入存檔：{e}")),
        }
    }
}

pub fn default_store(data_dir: &Path) -> Box<dyn TokenStore> {
    let path = data_dir.join("login.bin");
    #[cfg(windows)]
    {
        Box::new(FileStore { path, prot: Dpapi })
    }
    #[cfg(not(windows))]
    {
        // Linux：有系統金鑰庫（或用過）就用它包；完全沒有才只靠檔案權限（0.2.9）
        #[cfg(target_os = "linux")]
        if let Some(w) = crate::keystore::wrap_for(data_dir, crate::keystore::Purpose::AuthToken, "login.bin") {
            return Box::new(FileStore { path, prot: w });
        }
        // 手機：登入資料用系統金鑰庫加密（secret_file.rs）
        #[cfg(target_os = "android")]
        {
            Box::new(crate::secret_file::SealedLoginStore { path, aead: crate::android_keywrap::android_aead() })
        }
        #[cfg(not(target_os = "android"))]
        {
            Box::new(FileStore { path, prot: PlainFile })
        }
    }
}

// ---------- 登入狀態 ----------

/// `access_token` 的兩種固定失敗訊息；auth_notice 靠它們分辨「沒登入」與「登入已失效」（#1764）
pub const ERR_NOT_SIGNED_IN: &str = "還沒有登入";
pub const ERR_LOGIN_EXPIRED: &str = "登入已過期，請重新登入";

/// 登入服務暫時失敗後，等這麼久才再試：畫面每 15 秒會查一次遠端更新，斷線時不該跟著每 15 秒打登入服務
const RETRY_WAIT_MS: i64 = 60_000;

/// 進行中的憑證輪替：背景工作回傳「用哪一把換的」和結果
/// 第三欄：換到新憑證時，存檔成功了沒有
type RefreshTask = tokio::task::JoinHandle<(String, Result<Session, AuthFail>, bool)>;

pub struct AuthState {
    pub store: Arc<dyn TokenStore>,
    mem: Mutex<Option<Session>>,
    /// 同時只換一次：後台會輪替更新憑證，同時換或換到一半放棄，舊憑證都會作廢
    refresh_task: tokio::sync::Mutex<Option<RefreshTask>>,
    /// 暫時失敗後，這個時間（毫秒）之前不再打登入服務；0 表示沒有在等
    retry_after_ms: std::sync::atomic::AtomicI64,
    retry_wait_ms: i64,
    pub cancel: Arc<AtomicBool>,
    busy: AtomicBool,
    /// 因更新憑證被拒絕而清掉登入時呼叫（參數只有狀態碼與錯誤代碼）：正式版接到 ui.log，安裝版的 stderr 看不到
    pub on_signout: Option<Box<dyn Fn(&str) + Send + Sync>>,
    /// 沒清掉登入、但值得留一行記錄的事（不確定的 4xx、新憑證存檔失敗與重試）：參數只有狀態碼、錯誤代碼等，不含任何憑證
    pub on_note: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    /// 連續好幾次不確定的 4xx 時呼叫一次（正式版發「登入有問題」事件，畫面提示重新登入）
    pub on_trouble: Option<Box<dyn Fn() + Send + Sync>>,
    /// 連續不確定的 4xx 次數
    doubtful_streak: std::sync::atomic::AtomicU32,
    /// 換到了新憑證但存檔失敗：留在這裡，之後每次取憑證都再試著存；後台已作廢舊的，丟掉就只能重新登入
    pending_save: Mutex<Option<StoredLogin>>,
    /// 登入世代閘（見 Gate）
    gate: Arc<Gate>,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct AuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    /// 換到了新憑證但存不下來（下次開啟需要重新登入）：畫面提示一則，存好就清掉。不帶任何錯誤內容
    pub login_not_saved: bool,
}

/// 登入進行中旗標：離開作用域一定放掉
struct BusyGuard<'a>(&'a AtomicBool);
impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl AuthState {
    pub fn new(store: Box<dyn TokenStore>) -> Self {
        Self { store: Arc::from(store), mem: Mutex::new(None), refresh_task: tokio::sync::Mutex::new(None), retry_after_ms: std::sync::atomic::AtomicI64::new(0), retry_wait_ms: if cfg!(test) { 0 } else { RETRY_WAIT_MS }, cancel: Arc::new(AtomicBool::new(false)), busy: AtomicBool::new(false), on_signout: None, on_note: None, on_trouble: None, doubtful_streak: std::sync::atomic::AtomicU32::new(0), pending_save: Mutex::new(None), gate: Arc::new(Gate::new()) }
    }

    /// 只給 `--shot` 測試用：假裝已登入（記憶體裡放一組假權杖，不寫存檔），讓端到端測試能走「已登入」的情境。
    /// 呼叫端必須確認在 `--shot` 模式（只連本機假後端）。
    pub fn seed_shot_session(&self, email: &str) {
        let s = Session { access_token: "shot-access".into(), refresh_token: "shot-refresh".into(), expires_at_ms: now_ms() + 24 * 3600 * 1000, email: Some(email.to_string()), avatar_url: None };
        if let Ok(mut g) = self.mem.lock() {
            *g = Some(s);
        }
    }

    /// 目前這次登入帶的帳號頭像網址（不是權杖；給登入後下載頭像用）
    pub fn session_avatar_url(&self) -> Option<String> {
        self.mem.lock().ok().and_then(|g| g.as_ref().and_then(|s| s.avatar_url.clone()))
    }

    pub fn status(&self) -> AuthStatus {
        let login_not_saved = self.pending().is_some();
        if let Some(s) = self.mem.lock().ok().and_then(|g| g.clone()) {
            return AuthStatus { signed_in: true, email: s.email, login_not_saved };
        }
        match self.store.load() {
            Ok(Some(l)) => AuthStatus { signed_in: true, email: l.email, login_not_saved },
            _ => AuthStatus { signed_in: false, email: None, login_not_saved: false },
        }
    }

    fn note(&self, line: &str) {
        if let Some(n) = &self.on_note {
            n(line);
        }
    }

    fn pending(&self) -> Option<StoredLogin> {
        self.pending_save.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_pending(&self, l: Option<StoredLogin>) {
        *self.pending_save.lock().unwrap_or_else(|e| e.into_inner()) = l;
    }

    /// 之前存檔失敗的新憑證，現在再試著存一次（成功就不用再留）
    fn flush_pending(&self) {
        // 在閘裡重讀：期間若重新登入或登出，pending 已被清掉，就不能再寫
        let _g = self.gate.guard();
        if let Some(l) = self.pending() {
            if self.store.save(&l).is_ok() {
                self.set_pending(None);
                self.note("先前存檔失敗的新登入憑證，這次存好了");
            }
        }
    }

    /// 換到的新憑證收下：放進記憶體（存檔失敗也不丟）；沒存成功的再重試存檔，還是不行就留著之後再存
    async fn adopt_session(&self, s: Session, saved: bool) {
        self.retry_after_ms.store(0, Ordering::SeqCst);
        let epoch = self.gate.epoch();
        let l = StoredLogin { refresh_token: s.refresh_token.clone(), email: s.email.clone() };
        if let Ok(mut g) = self.mem.lock() {
            *g = Some(s);
        }
        let ok = saved || save_with_retry(&self.store, &l, &self.on_note, &self.gate, epoch).await;
        let _g = self.gate.guard();
        if self.gate.epoch() != epoch {
            return; // 收下的途中登入變了：什麼都不留
        }
        self.set_pending(if ok { None } else { Some(l) });
    }

    fn set_session(&self, s: Session) -> Result<(), String> {
        let _g = self.gate.guard();
        self.gate.epoch.fetch_add(1, Ordering::SeqCst); // 重新登入：換到一半的舊憑證不能再寫檔
        self.set_pending(None);
        self.retry_after_ms.store(0, Ordering::SeqCst);
        self.store.save(&StoredLogin { refresh_token: s.refresh_token.clone(), email: s.email.clone() })?;
        if let Ok(mut g) = self.mem.lock() {
            *g = Some(s);
        }
        Ok(())
    }

    /// 登出：清記憶體與存檔（只清登入，不碰節點金鑰）
    pub fn sign_out(&self) -> Result<(), String> {
        let _g = self.gate.guard();
        self.gate.epoch.fetch_add(1, Ordering::SeqCst);
        self.set_pending(None);
        if let Ok(mut g) = self.mem.lock() {
            *g = None;
        }
        self.store.clear()
    }

    /// 取一把可用的存取憑證；快過期就用更新憑證換（後台會輪替更新憑證，換到的新值馬上存回去）
    pub async fn access_token(&self, client: &reqwest::Client, auth_base: &str, anon: &str) -> Result<String, String> {
        self.flush_pending();
        for _ in 0..2 {
            if let Some(t) = self.fresh_token() {
                return Ok(t);
            }
            let mut slot = self.refresh_task.lock().await;
            if let Some(t) = self.fresh_token() {
                return Ok(t); // 等鎖時別人已經換好
            }
            if slot.is_none() {
                // 有存檔失敗而留在記憶體的新憑證時，用它（存檔裡那把已經被後台作廢了）
                let from_pending = self.pending();
                let stored = match from_pending.clone() {
                    Some(l) => l,
                    None => self.store.load()?.ok_or(ERR_NOT_SIGNED_IN)?,
                };
                if (now_ms() as i64) < self.retry_after_ms.load(Ordering::SeqCst) {
                    if self.doubtful_streak.load(Ordering::SeqCst) >= DOUBTFUL_LIMIT {
                        return Err(ERR_LOGIN_EXPIRED.into());
                    }
                    return Err("登入服務暫時連不上，稍後會自動再試".into());
                }
                *slot = Some(self.spawn_refresh(client, auth_base, anon, stored, from_pending.is_some()));
            }
            // 呼叫端逾時走掉時，手把留在 slot、背景工作繼續，下一個呼叫端接手結果
            let Some(task) = slot.as_mut() else { continue };
            let joined = task.await;
            *slot = None;
            let (used, res, saved) = joined.map_err(|e| format!("背景工作失敗：{e}"))?;
            let current = self.store.load()?;
            let pending_rt = self.pending().map(|l| l.refresh_token);
            // 「這把還是現在的登入」：存檔裡是它，或它就是存檔失敗而留在記憶體的那把
            let still_current = |cur: &Option<StoredLogin>| cur.as_ref().is_some_and(|l| l.refresh_token == used) || pending_rt.as_deref() == Some(used.as_str());
            match res {
                Ok(s) => {
                    match &current {
                        None => return Err(ERR_NOT_SIGNED_IN.into()), // 換到一半登出了：不復活
                        // 換到一半重新登入：用新的。存檔失敗時存檔裡還是舊的那把，那是我們自己換到的新憑證，不能丟
                        Some(l) if l.refresh_token != s.refresh_token && !still_current(&current) => continue,
                        Some(_) => {}
                    }
                    self.doubtful_streak.store(0, Ordering::SeqCst);
                    let fresh = s.fresh(now_ms(), 60_000);
                    let t = s.access_token.clone();
                    self.adopt_session(s, saved).await;
                    if fresh {
                        return Ok(t);
                    }
                }
                Err(AuthFail::Rejected(_, detail)) | Err(AuthFail::Reused(_, detail)) => {
                    // 被拒的是舊憑證、登入已經換過：這次拒絕不算數
                    if still_current(&current) {
                        // 清掉之前最後再讀一次：存檔或記憶體裡有比較新的（別條路已經換好），就改用新的
                        let newer = match self.pending() {
                            Some(l) => Some(l),
                            None => self.store.load()?,
                        };
                        if newer.is_some_and(|l| l.refresh_token != used) {
                            continue;
                        }
                        if let Some(note) = &self.on_signout {
                            note(&detail);
                        }
                        let _ = self.sign_out();
                        return Err(ERR_LOGIN_EXPIRED.into());
                    }
                }
                Err(AuthFail::Doubtful(m, detail)) => {
                    // 不確定的 4xx：保留登入、退避後重試；連續好幾次交給畫面提示重新登入，但不清登入檔
                    self.note(&format!("登入服務回了不確定的錯誤，保留登入、稍後重試：{detail}"));
                    let n = self.doubtful_streak.fetch_add(1, Ordering::SeqCst) + 1;
                    self.retry_after_ms.store(now_ms() as i64 + self.retry_wait_ms, Ordering::SeqCst);
                    if n == DOUBTFUL_LIMIT {
                        if let Some(t) = &self.on_trouble {
                            t();
                        }
                    }
                    return Err(if n >= DOUBTFUL_LIMIT { ERR_LOGIN_EXPIRED.into() } else { m });
                }
                Err(AuthFail::Transient(m)) => {
                    self.retry_after_ms.store(now_ms() as i64 + self.retry_wait_ms, Ordering::SeqCst);
                    return Err(m);
                }
            }
        }
        Err("登入狀態剛變更，請再試一次".into())
    }

    fn fresh_token(&self) -> Option<String> {
        let s = self.mem.lock().ok().and_then(|g| g.clone())?;
        s.fresh(now_ms(), 60_000).then_some(s.access_token)
    }

    /// 在背景換憑證：新憑證一拿到就存檔，呼叫端走掉或程式接著結束都不會弄丟
    fn spawn_refresh(&self, client: &reqwest::Client, auth_base: &str, anon: &str, stored: StoredLogin, from_pending: bool) -> RefreshTask {
        let (client, auth_base, anon, store, note) = (client.clone(), auth_base.to_string(), anon.to_string(), self.store.clone(), self.on_note.clone());
        let (gate, epoch) = (self.gate.clone(), self.gate.epoch());
        tokio::spawn(async move {
            let used = stored.refresh_token;
            let mut res = refresh(&client, &auth_base, &anon, &used).await;
            let mut saved = false;
            if let Ok(s) = &mut res {
                if s.email.is_none() {
                    s.email = stored.email;
                }
                // 登入狀態已經變了（登出、重新登入）就不蓋。存檔失敗會重試並記錄；還是失敗時新憑證仍由呼叫端收進記憶體，不丟（#1764 B）。
                // 換的若是存檔失敗而留在記憶體的那把，存檔裡本來就不是它，不能拿「存檔裡是它」當條件
                if from_pending || matches!(store.load(), Ok(Some(l)) if l.refresh_token == used) {
                    saved = save_with_retry(&store, &StoredLogin { refresh_token: s.refresh_token.clone(), email: s.email.clone() }, &note, &gate, epoch).await;
                }
            }
            (used, res, saved)
        })
    }

    /// 完整登入流程。open＝開系統瀏覽器（失敗就連同網址一起回報，讓人自己貼）。
    pub async fn login(&self, client: &reqwest::Client, auth_base: &str, anon: &str, provider: &str, open: impl Fn(&str) -> Result<(), String>) -> Result<AuthStatus, String> {
        if !provider_ok(provider) {
            return Err("不支援這種登入方式".into());
        }
        if self.busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return Err("已經在等登入了，請先完成或取消".into());
        }
        let _guard = BusyGuard(&self.busy);
        self.cancel.store(false, Ordering::SeqCst);
        let verifier = new_verifier();
        let state = new_state();
        let (listener, port) = bind_loopback()?;
        let url = authorize_url(auth_base, provider, &redirect_to(port, &state), &challenge_of(&verifier))?;
        if open(&url).is_err() {
            return Err(format!("沒辦法自動開啟瀏覽器，請自己開這個網址登入：{url}"));
        }
        let st = state.clone();
        let cancel = self.cancel.clone();
        // 伺服器在背景執行緒等（會阻塞）
        let code = tokio::task::spawn_blocking(move || wait_for_code(listener, port, &st, LOGIN_TIMEOUT, &cancel))
        .await
        .map_err(|e| format!("背景工作失敗：{e}"))??;
        match exchange_code(client, auth_base, anon, &code, &verifier).await {
            Ok(s) => {
                self.set_session(s)?;
                Ok(self.status())
            }
            Err(AuthFail::Rejected(m, _)) | Err(AuthFail::Reused(m, _)) | Err(AuthFail::Doubtful(m, _)) | Err(AuthFail::Transient(m)) => Err(m),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpStream;
    use std::sync::Arc;

    // ----- PKCE、state -----
    #[test]
    fn pkce_挑戰碼符合_rfc7636_範例() {
        // RFC 7636 附錄 B 的範例
        assert_eq!(challenge_of("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn 驗證碼與_state_長度夠且每次不同() {
        let (v1, v2) = (new_verifier(), new_verifier());
        assert!(v1.len() >= 43 && v1.len() <= 128 && v1 != v2);
        assert!(v1.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        let (s1, s2) = (new_state(), new_state());
        assert!(s1.len() >= 22 && s1 != s2);
        assert!(new_device_id().len() >= 16);
    }

    #[test]
    fn 登入網址帶_pkce_參數且回呼網址被編碼() {
        let u = authorize_url("https://x.supabase.co", "google", &redirect_to(49201, "ST"), "CH").unwrap();
        assert!(u.starts_with("https://x.supabase.co/auth/v1/authorize?provider=google&redirect_to="));
        assert!(u.contains("redirect_to=http%3A%2F%2F127.0.0.1%3A49201%2Fcallback%3Fstate%3DST"));
        assert!(u.ends_with("&code_challenge=CH&code_challenge_method=s256"));
        assert!(authorize_url("https://x.supabase.co", "facebook", "r", "c").is_err());
        assert!(authorize_url("https://x.supabase.co", "google&evil=1", "r", "c").is_err());
    }

    #[test]
    fn 加解密失敗的記錄行_動作名加八位十六進位錯誤碼() {
        assert_eq!(dpapi_err_line("加密", 0x5), "Windows 加密失敗 0x00000005");
        assert_eq!(dpapi_err_line("解密", 0x8009000B), "Windows 解密失敗 0x8009000B");
    }

    #[test]
    fn 加解密失敗的記錄_同一組動作與錯誤碼只記一次() {
        let seen = std::sync::Mutex::new(std::collections::HashSet::new());
        assert!(dpapi_first_seen(&seen, "解密", 0x8009000B));
        assert!(!dpapi_first_seen(&seen, "解密", 0x8009000B), "同一組第二次不再記");
        assert!(dpapi_first_seen(&seen, "解密", 0x5), "錯誤碼不同要記");
        assert!(dpapi_first_seen(&seen, "加密", 0x8009000B), "動作不同要記");
    }

    #[test]
    fn 保存失敗給人看的話_不含技術名詞與錯誤碼() {
        for bad in ["DPAPI", "0x", "Crypt", "GetLastError"] {
            assert!(!SAVE_FAIL_TEXT.contains(bad), "畫面文字不能帶 {bad}");
        }
        assert!(SAVE_FAIL_TEXT.contains("請用平常的方式登入 Windows"));
    }

    #[test]
    fn 後台網址換成專案根網址() {
        assert_eq!(auth_base_from("https://abc.supabase.co/functions/v1/relay"), "https://abc.supabase.co");
        assert_eq!(auth_base_from("https://abc.supabase.co/functions/v1/relay/"), "https://abc.supabase.co");
        assert_eq!(auth_base_from("http://127.0.0.1:5555/relay"), "http://127.0.0.1:5555");
    }

    // ----- 回呼解析 -----
    fn req(target: &str, host: &str) -> String {
        format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: x\r\n\r\n")
    }

    #[test]
    fn 回呼_state_一致才收授權碼() {
        let ok = classify_request(&req("/callback?state=ST&code=abc%20d", "127.0.0.1:49200"), "ST", 49200);
        assert_eq!(ok, CallbackKind::Code("abc d".into()));
        // state 不符、缺 state、少一個字都不收
        for t in ["/callback?state=XX&code=c", "/callback?code=c", "/callback?state=S&code=c", "/callback?state=&code=c"] {
            assert_eq!(classify_request(&req(t, "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(400), "{t}");
        }
    }

    #[test]
    fn 回呼_路徑方法與主機要對() {
        assert_eq!(classify_request(&req("/favicon.ico", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(404));
        assert_eq!(classify_request(&req("/callback/../x?state=ST&code=c", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(404));
        assert_eq!(classify_request("POST /callback?state=ST&code=c HTTP/1.1\r\nHost: 127.0.0.1:49200\r\n\r\n", "ST", 49200), CallbackKind::Rejected(405));
        assert_eq!(classify_request(&req("/callback?state=ST&code=c", "evil.example:49200"), "ST", 49200), CallbackKind::Rejected(400));
        assert_eq!(classify_request(&req("/callback?state=ST&code=c", "127.0.0.1:1"), "ST", 49200), CallbackKind::Rejected(400));
        assert_eq!(classify_request(&req("/callback?state=ST&code=c", "localhost:49200"), "ST", 49200), CallbackKind::Code("c".into()));
    }

    #[test]
    fn 回呼_登入失敗要先驗_state() {
        let f = classify_request(&req("/callback?state=ST&error=access_denied&error_description=User+denied", "127.0.0.1:49200"), "ST", 49200);
        assert_eq!(f, CallbackKind::Failed("User denied".into()));
        // 別人亂塞的 error（沒有正確 state）不能中斷登入
        assert_eq!(classify_request(&req("/callback?error=x", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(400));
        // 有 state 但什麼都沒有
        assert_eq!(classify_request(&req("/callback?state=ST", "127.0.0.1:49200"), "ST", 49200), CallbackKind::Rejected(400));
    }

    #[test]
    fn 百分比解碼() {
        assert_eq!(percent_decode("a%2Fb%3D%E4%B8%AD+x"), "a/b=中 x");
        assert_eq!(percent_decode("%zz%4"), "%zz%4");
    }

    // ----- 本機伺服器：真的連 127.0.0.1 -----
    // 這幾個測試都從 49200 起搶埠；平行跑時，別的測試會在這裡剛放掉的埠上重新監聽（Linux 上立刻就搶得到），
    // 害「收完就關閉」的檢查連到別人的伺服器。所以同一時間只讓一個測試占用回送埠。
    static LOOPBACK_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    fn loopback_guard() -> std::sync::MutexGuard<'static, ()> {
        LOOPBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        out
    }

    #[test]
    fn 伺服器只收一次有效回呼_雜訊不會中斷_收完就關閉() {
        let _g = loopback_guard();
        let (l, port) = bind_loopback().unwrap();
        assert!((PORT_FIRST..=PORT_LAST).contains(&port));
        let cancel = Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        let h = std::thread::spawn(move || wait_for_code(l, port, "STATE1", Duration::from_secs(10), &c2));
        assert!(get(port, "/favicon.ico").starts_with("HTTP/1.1 404"));
        assert!(get(port, "/callback?state=WRONG&code=evil").starts_with("HTTP/1.1 400"));
        let ok = get(port, "/callback?state=STATE1&code=thecode");
        assert!(ok.starts_with("HTTP/1.1 200") && ok.contains("登入完成") && ok.contains("Content-Security-Policy"));
        assert!(!ok.contains("thecode"), "回應頁不回顯授權碼");
        assert_eq!(h.join().unwrap().unwrap(), "thecode");
        // 已經收完：伺服器關了，不能再連（或連了也沒人收）
        std::thread::sleep(Duration::from_millis(100));
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }

    #[test]
    fn 伺服器逾時與取消() {
        let _g = loopback_guard();
        let (l, port) = bind_loopback().unwrap();
        let cancel = AtomicBool::new(false);
        let e = wait_for_code(l, port, "S", Duration::from_millis(200), &cancel).unwrap_err();
        assert!(e.contains("逾時"));
        let (l, port) = bind_loopback().unwrap();
        cancel.store(true, Ordering::Relaxed);
        assert!(wait_for_code(l, port, "S", Duration::from_secs(5), &cancel).unwrap_err().contains("取消"));
    }

    #[test]
    fn 伺服器收到登入失敗回呼就回報原因() {
        let _g = loopback_guard();
        let (l, port) = bind_loopback().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        let h = std::thread::spawn(move || wait_for_code(l, port, "S", Duration::from_secs(10), &c2));
        let page = get(port, "/callback?state=S&error=access_denied&error_description=nope");
        assert!(page.contains("登入沒有完成"));
        assert!(h.join().unwrap().unwrap_err().contains("nope"));
    }

    // ----- 權杖 JSON -----
    #[test]
    fn 權杖_json_解析() {
        let s = session_from_json(r#"{"access_token":"A","refresh_token":"R","expires_in":3600,"user":{"id":"u","email":"a@b.c"}}"#, 1000).unwrap();
        assert_eq!((s.access_token.as_str(), s.refresh_token.as_str(), s.expires_at_ms), ("A", "R", 1000 + 3_600_000));
        assert_eq!(s.email.as_deref(), Some("a@b.c"));
        assert!(s.fresh(1000, 60_000) && !s.fresh(1000 + 3_600_000 - 59_000, 60_000));
        assert!(session_from_json(r#"{"access_token":"","refresh_token":"R"}"#, 0).is_err());
        assert!(session_from_json("not json", 0).is_err());
    }

    // ----- 儲存層（假的記憶體儲存） -----
    #[derive(Default)]
    struct MemStore(Mutex<Option<StoredLogin>>);
    impl TokenStore for MemStore {
        fn load(&self) -> Result<Option<StoredLogin>, String> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn save(&self, l: &StoredLogin) -> Result<(), String> {
            *self.0.lock().unwrap() = Some(l.clone());
            Ok(())
        }
        fn clear(&self) -> Result<(), String> {
            *self.0.lock().unwrap() = None;
            Ok(())
        }
    }

    fn sess(rt: &str, exp: u64) -> Session {
        Session { access_token: "AT".into(), refresh_token: rt.into(), expires_at_ms: exp, email: Some("me@x.y".into()), avatar_url: None }
    }

    #[test]
    fn 狀態_登入後有_email_登出清乾淨且只存更新憑證() {
        let a = AuthState::new(Box::new(MemStore::default()));
        assert_eq!(a.status(), AuthStatus { signed_in: false, email: None, login_not_saved: false });
        a.set_session(sess("RT1", now_ms() + 3_600_000)).unwrap();
        assert_eq!(a.status(), AuthStatus { signed_in: true, email: Some("me@x.y".into()), login_not_saved: false });
        let stored = a.store.load().unwrap().unwrap();
        assert_eq!(stored.refresh_token, "RT1");
        a.sign_out().unwrap();
        assert_eq!(a.status(), AuthStatus { signed_in: false, email: None, login_not_saved: false });
        assert!(a.store.load().unwrap().is_none());
    }

    #[test]
    fn 狀態_重開程式後從存檔得知已登入() {
        let store = MemStore::default();
        store.save(&StoredLogin { refresh_token: "RT".into(), email: Some("a@b.c".into()) }).unwrap();
        let a = AuthState::new(Box::new(store));
        assert_eq!(a.status(), AuthStatus { signed_in: true, email: Some("a@b.c".into()), login_not_saved: false });
    }

    #[tokio::test]
    async fn 存取憑證還新就直接用_不連網() {
        let a = AuthState::new(Box::new(MemStore::default()));
        a.set_session(sess("RT", now_ms() + 3_600_000)).unwrap();
        // 位址不通：若真的去換會失敗
        let t = a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "anon").await.unwrap();
        assert_eq!(t, "AT");
    }

    #[tokio::test]
    async fn 沒登入要憑證會失敗() {
        let a = AuthState::new(Box::new(MemStore::default()));
        assert!(a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "anon").await.is_err());
    }

    /// 假的登入服務：回固定的 HTTP 回應（只連 127.0.0.1），並把請求內容記下來
    fn fake_auth_server(status: &str, body: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        fake_auth_server_after(0, status, body)
    }

    /// 收到請求後等 delay_ms 才回：測呼叫端中途走掉
    fn fake_auth_server_after(delay_ms: u64, status: &str, body: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let status = status.to_string();
        let h = std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut buf = vec![0u8; 8192];
            let mut n = 0;
            let mut want = usize::MAX;
            while n < buf.len() {
                let k = s.read(&mut buf[n..]).unwrap();
                if k == 0 {
                    break;
                }
                n += k;
                let t = String::from_utf8_lossy(&buf[..n]).to_string();
                if let Some(i) = t.find("\r\n\r\n") {
                    if want == usize::MAX {
                        let len = t.to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.trim().split("\r\n").next().and_then(|x| x.trim().parse::<usize>().ok())).unwrap_or(0);
                        want = i + 4 + len;
                    }
                    if n >= want {
                        break;
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(delay_ms));
            write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (port, h)
    }

    #[tokio::test]
    async fn 換取權杖_送驗證碼與授權碼_成功() {
        let (port, h) = fake_auth_server("200 OK", r#"{"access_token":"NEWAT","refresh_token":"NEWRT","expires_in":3600,"user":{"email":"z@z.z"}}"#);
        let s = exchange_code(&reqwest::Client::new(), &format!("http://127.0.0.1:{port}"), "ANON", "CODE1", "VERIF1").await.unwrap();
        assert_eq!((s.access_token.as_str(), s.refresh_token.as_str()), ("NEWAT", "NEWRT"));
        let seen = h.join().unwrap();
        assert!(seen.starts_with("POST /auth/v1/token?grant_type=pkce"));
        assert!(seen.to_ascii_lowercase().contains("apikey: anon"));
        assert!(seen.contains("\"auth_code\":\"CODE1\"") && seen.contains("\"code_verifier\":\"VERIF1\""));
    }

    #[tokio::test]
    async fn 換取權杖_後台拒絕與暫時錯誤要分開() {
        let (p1, h1) = fake_auth_server("400 Bad Request", r#"{"error_description":"invalid flow state"}"#);
        match exchange_code(&reqwest::Client::new(), &format!("http://127.0.0.1:{p1}"), "A", "c", "v").await {
            Err(AuthFail::Rejected(m, _)) => assert!(m.contains("invalid flow state")),
            _ => panic!("應該是被拒絕"),
        }
        let _ = h1.join();
        let (p2, h2) = fake_auth_server("503 Service Unavailable", "{}");
        assert!(matches!(exchange_code(&reqwest::Client::new(), &format!("http://127.0.0.1:{p2}"), "A", "c", "v").await, Err(AuthFail::Transient(_))));
        let _ = h2.join();
    }

    #[tokio::test]
    async fn 存取憑證過期就用更新憑證換_換到的新更新憑證存回去() {
        let store = MemStore::default();
        store.save(&StoredLogin { refresh_token: "OLDRT".into(), email: Some("keep@x.y".into()) }).unwrap();
        let a = AuthState::new(Box::new(store));
        let (port, h) = fake_auth_server("200 OK", r#"{"access_token":"AT2","refresh_token":"RT2","expires_in":3600}"#);
        let t = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{port}"), "ANON").await.unwrap();
        assert_eq!(t, "AT2");
        assert!(h.join().unwrap().contains("\"refresh_token\":\"OLDRT\""));
        let s = a.store.load().unwrap().unwrap();
        assert_eq!((s.refresh_token.as_str(), s.email.as_deref()), ("RT2", Some("keep@x.y")), "輪替後的更新憑證存回去、email 保留");
    }

    #[tokio::test]
    async fn 更新憑證被拒絕就登出_暫時錯誤則保留() {
        let store = MemStore::default();
        store.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
        let a = AuthState::new(Box::new(store));
        let (p, h) = fake_auth_server("503 Service Unavailable", "{}");
        assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
        let _ = h.join();
        assert!(a.status().signed_in, "暫時錯誤不登出");
        let (p, h) = fake_auth_server("400 Bad Request", r#"{"error_code":"refresh_token_not_found","error_description":"Invalid Refresh Token"}"#);
        let e = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap_err();
        let _ = h.join();
        assert!(e.contains("重新登入"));
        assert!(!a.status().signed_in, "被拒絕就清掉");
    }

    const RENEWED: &str = r#"{"access_token":"AT2","refresh_token":"RT2","expires_in":3600}"#;

    fn signed_in_with(rt: &str) -> AuthState {
        let store = MemStore::default();
        store.save(&StoredLogin { refresh_token: rt.into(), email: None }).unwrap();
        AuthState::new(Box::new(store))
    }

    /// 呼叫一次、50 毫秒就放棄（像 signing_token 的逾時）
    async fn give_up_early(a: &AuthState, port: u16) {
        let c = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{port}");
        assert!(tokio::time::timeout(Duration::from_millis(50), a.access_token(&c, &base, "A")).await.is_err());
    }

    #[tokio::test]
    async fn 同時要憑證_只換一次() {
        let a = signed_in_with("RT");
        let (p, h) = fake_auth_server_after(100, "200 OK", RENEWED); // 只收一個請求：第二個會等到逾時而失敗
        let (c, base) = (reqwest::Client::new(), format!("http://127.0.0.1:{p}"));
        let got = tokio::join!(a.access_token(&c, &base, "A"), a.access_token(&c, &base, "A"), a.access_token(&c, &base, "A"));
        assert_eq!((got.0.unwrap(), got.1.unwrap(), got.2.unwrap()), ("AT2".to_string(), "AT2".to_string(), "AT2".to_string()));
        assert!(h.join().unwrap().contains("\"refresh_token\":\"RT\""));
    }

    #[tokio::test]
    async fn 呼叫端逾時走掉_新憑證不會弄丟() {
        let a = signed_in_with("RT");
        let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
        give_up_early(&a, p).await;
        h.join().unwrap();
        for _ in 0..100 {
            if a.store.load().unwrap().unwrap().refresh_token == "RT2" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2", "沒有人再呼叫也已存檔");
        // 伺服器只收一個請求：下一次呼叫接手結果，不再送
        let t = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap();
        assert_eq!(t, "AT2");
    }

    #[tokio::test]
    async fn 換到一半登出_不會復活() {
        let a = signed_in_with("RT");
        let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
        give_up_early(&a, p).await;
        a.sign_out().unwrap();
        h.join().unwrap();
        let e = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap_err();
        assert_eq!(e, "還沒有登入");
        assert!(a.store.load().unwrap().is_none());
        assert!(!a.status().signed_in);
    }

    #[tokio::test]
    async fn 換到一半重新登入_舊憑證被拒不登出() {
        let a = signed_in_with("OLD");
        let (p, h) = fake_auth_server_after(200, "400 Bad Request", r#"{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#);
        give_up_early(&a, p).await;
        a.store.save(&StoredLogin { refresh_token: "NEW".into(), email: None }).unwrap();
        h.join().unwrap();
        let (p2, h2) = fake_auth_server("200 OK", RENEWED);
        let t = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p2}"), "A").await.unwrap();
        assert_eq!(t, "AT2");
        assert!(h2.join().unwrap().contains("\"refresh_token\":\"NEW\""));
        assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2");
    }

    #[tokio::test]
    async fn 暫時失敗後_等待期間不打登入服務_過了才再試() {
        let mut a = signed_in_with("RT");
        a.retry_wait_ms = 60_000;
        let (p, h) = fake_auth_server("503 Service Unavailable", "{}"); // 只收一個請求：再打就會等到逾時
        let (c, base) = (reqwest::Client::new(), format!("http://127.0.0.1:{p}"));
        assert!(a.access_token(&c, &base, "A").await.is_err());
        h.join().unwrap();
        let t0 = std::time::Instant::now();
        let e = a.access_token(&c, &base, "A").await.unwrap_err();
        assert!(e.contains("稍後會自動再試"), "{e}");
        assert!(t0.elapsed() < Duration::from_secs(1), "等待期間不連線");
        assert!(a.status().signed_in, "等待期間不登出");
        a.retry_after_ms.store(1, Ordering::SeqCst); // 等待時間到
        let (p2, h2) = fake_auth_server("200 OK", RENEWED);
        assert_eq!(a.access_token(&c, &format!("http://127.0.0.1:{p2}"), "A").await.unwrap(), "AT2");
        h2.join().unwrap();
        assert_eq!(a.retry_after_ms.load(Ordering::SeqCst), 0, "成功後清掉");
    }

    #[test]
    fn 正式版的等待時間大於畫面查詢間隔() {
        assert!(RETRY_WAIT_MS > 15_000);
    }

    #[tokio::test]
    async fn 逾時衝突太頻繁不登出_下次重試成功() {
        let store = MemStore::default();
        store.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
        let a = AuthState::new(Box::new(store));
        for status in ["408 Request Timeout", "409 Conflict", "425 Too Early", "429 Too Many Requests"] {
            let (p, h) = fake_auth_server(status, r#"{"error_code":"conflict","msg":"Too many concurrent token refresh requests"}"#);
            let e = a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap_err();
            let _ = h.join();
            assert!(!e.contains("重新登入"), "{status}: {e}");
            assert!(a.status().signed_in, "{status} 不登出");
        }
        let (p, h) = fake_auth_server("200 OK", r#"{"access_token":"AT2","refresh_token":"RT2","expires_in":3600}"#);
        assert_eq!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.unwrap(), "AT2", "下次呼叫會重試");
        assert!(h.join().unwrap().contains("\"refresh_token\":\"RT\""), "重試用的是原本的更新憑證");
    }

    #[tokio::test]
    async fn 檔案儲存_409_不刪登入檔_400_才刪() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("login.bin");
        #[cfg(windows)]
        let st = FileStore { path: path.clone(), prot: Dpapi };
        #[cfg(not(windows))]
        let st = FileStore { path: path.clone(), prot: PlainFile };
        st.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
        let a = AuthState::new(Box::new(st));
        let (p, h) = fake_auth_server("409 Conflict", "{}");
        assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
        let _ = h.join();
        assert!(path.exists(), "暫時錯誤要留著登入檔");
        let (p, h) = fake_auth_server("400 Bad Request", r#"{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#);
        assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
        let _ = h.join();
        assert!(!path.exists(), "憑證無效才刪");
    }

    #[cfg(all(feature = "gui", desktop))]
    #[tokio::test]
    async fn 清掉登入時_狀態碼寫進_ui_log_暫時錯誤不寫_不含憑證與_email() {
        let d = tempfile::tempdir().unwrap();
        let store = MemStore::default();
        store.save(&StoredLogin { refresh_token: "RT-SECRET".into(), email: Some("a@b.c".into()) }).unwrap();
        let mut a = AuthState::new(Box::new(store));
        a.on_signout = Some(crate::ui_log::signout_logger(d.path().to_path_buf()));
        let log = crate::ui_log::path(d.path());
        let (p, h) = fake_auth_server("409 Conflict", r#"{"error_code":"conflict"}"#);
        assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
        let _ = h.join();
        assert!(!log.exists(), "暫時錯誤沒有清登入，不寫");
        let (p, h) = fake_auth_server("400 Bad Request", r#"{"error_code":"refresh_token_not_found","msg":"secret-message"}"#);
        assert!(a.access_token(&reqwest::Client::new(), &format!("http://127.0.0.1:{p}"), "A").await.is_err());
        let _ = h.join();
        let t = std::fs::read_to_string(&log).unwrap();
        assert!(t.contains("status=400") && t.contains("error_code=refresh_token_not_found"), "{t}");
        for leak in ["RT-SECRET", "a@b.c", "secret-message"] {
            assert!(!t.contains(leak), "{t}");
        }
    }

    #[test]
    fn 暫時錯誤的狀態碼與錯誤代碼過濾() {
        for c in [408, 409, 425, 429] {
            assert!(temporary_client_error(c), "{c}");
        }
        for c in [400, 401, 403, 404, 422, 500] {
            assert!(!temporary_client_error(c), "{c}");
        }
        assert_eq!(token_error_code(r#"{"error_code":"refresh_token_not_found"}"#), "refresh_token_not_found");
        assert_eq!(token_error_code(r#"{"error":"invalid_grant"}"#), "invalid_grant");
        assert_eq!(token_error_code(r#"{"error_code":"a b@c.d"}"#), "abcd", "只留英數與底線");
        assert_eq!(token_error_code("不是 JSON"), "");
    }

    // ----- 檔案儲存 -----
    #[test]
    fn 檔案儲存_存讀清_檔案裡看不到明文() {
        let d = tempfile::tempdir().unwrap();
        #[cfg(windows)]
        let st = FileStore { path: d.path().join("login.bin"), prot: Dpapi };
        #[cfg(not(windows))]
        let st = FileStore { path: d.path().join("login.bin"), prot: PlainFile };
        assert!(st.load().unwrap().is_none());
        let l = StoredLogin { refresh_token: "SECRET-REFRESH-TOKEN-123".into(), email: Some("a@b.c".into()) };
        st.save(&l).unwrap();
        assert!(st.load().unwrap().unwrap() == l);
        #[cfg(windows)]
        {
            let raw = std::fs::read(d.path().join("login.bin")).unwrap();
            assert!(!String::from_utf8_lossy(&raw).contains("SECRET-REFRESH-TOKEN-123"), "Windows 上存檔是 DPAPI 加密的");
        }
        st.clear().unwrap();
        st.clear().unwrap();
        assert!(st.load().unwrap().is_none());
    }

    #[test]
    fn 檔案儲存_壞檔當作沒登入() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("login.bin"), b"garbage").unwrap();
        #[cfg(windows)]
        let st = FileStore { path: d.path().join("login.bin"), prot: Dpapi };
        #[cfg(not(windows))]
        let st = FileStore { path: d.path().join("login.bin"), prot: PlainFile };
        assert!(st.load().unwrap().is_none());
    }

    #[test]
    fn 後台回應帶帳號頭像網址_avatar_url_優先_沒有就用_picture() {
        let a = session_from_json(r#"{"access_token":"A","refresh_token":"R","user":{"email":"a@b.c","user_metadata":{"avatar_url":"https://x/a.png","picture":"https://x/p.png"}}}"#, 1).unwrap();
        assert_eq!(a.avatar_url.as_deref(), Some("https://x/a.png"));
        let b = session_from_json(r#"{"access_token":"A","refresh_token":"R","user":{"user_metadata":{"picture":"https://x/p.png"}}}"#, 1).unwrap();
        assert_eq!(b.avatar_url.as_deref(), Some("https://x/p.png"));
        let c = session_from_json(r#"{"access_token":"A","refresh_token":"R","user":{"email":"a@b.c"}}"#, 1).unwrap();
        assert_eq!(c.avatar_url, None);
    }

    #[test]
    fn 權杖類型不能被印出或序列化() {
        // 守門：Session、StoredLogin 不准 derive Debug／Serialize（會讓權杖不小心進 log 或傳給前端）
        let src = include_str!("auth.rs");
        for name in ["pub struct Session", "pub struct StoredLogin"] {
            let at = src.find(name).unwrap();
            let before = &src[at.saturating_sub(300)..at];
            let derive = before.lines().rev().find(|l| l.trim_start().starts_with("#[derive")).unwrap_or("");
            assert!(!derive.contains("Debug") && !derive.contains("Serialize"), "{name} 不能 derive Debug／Serialize：{derive}");
        }
    }

    // ===== #1764 B：降低誤清登入 =====

    /// 依序回應的假登入服務：每一筆＝（回應前先等幾毫秒、狀態、內容）；回每個請求的原文
    fn fake_seq(resp: Vec<(u64, &'static str, &'static str)>) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            let mut seen = vec![];
            for (delay, status, body) in resp {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = vec![0u8; 8192];
                let mut n = 0;
                while n < buf.len() {
                    let k = s.read(&mut buf[n..]).unwrap();
                    if k == 0 {
                        break;
                    }
                    n += k;
                    let t = String::from_utf8_lossy(&buf[..n]).to_string();
                    if let Some(i) = t.find("\r\n\r\n") {
                        let len = t.to_ascii_lowercase().split("content-length:").nth(1).and_then(|r| r.trim().split("\r\n").next().and_then(|x| x.trim().parse::<usize>().ok())).unwrap_or(0);
                        if n >= i + 4 + len {
                            break;
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(delay));
                let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                seen.push(String::from_utf8_lossy(&buf[..n]).into_owned());
            }
            seen
        });
        (port, h)
    }

    const RENEWED3: &str = r#"{"access_token":"AT3","refresh_token":"RT3","expires_in":3600}"#;

    /// 存檔會失敗的儲存層：fail 大於 0＝再失敗這麼多次；-1＝一直失敗；0＝正常
    struct FlakyInner {
        cur: Mutex<Option<StoredLogin>>,
        fail: std::sync::atomic::AtomicI32,
    }
    struct Flaky(Arc<FlakyInner>);
    impl TokenStore for Flaky {
        fn load(&self) -> Result<Option<StoredLogin>, String> {
            Ok(self.0.cur.lock().unwrap().clone())
        }
        fn save(&self, l: &StoredLogin) -> Result<(), String> {
            let n = self.0.fail.load(Ordering::SeqCst);
            if n != 0 {
                if n > 0 {
                    self.0.fail.fetch_sub(1, Ordering::SeqCst);
                }
                return Err("磁碟寫不進去".into());
            }
            *self.0.cur.lock().unwrap() = Some(l.clone());
            Ok(())
        }
        fn clear(&self) -> Result<(), String> {
            *self.0.cur.lock().unwrap() = None;
            Ok(())
        }
    }
    fn flaky_with(rt: &str, fail: i32) -> (AuthState, Arc<FlakyInner>) {
        let inner = Arc::new(FlakyInner { cur: Mutex::new(Some(StoredLogin { refresh_token: rt.into(), email: None })), fail: std::sync::atomic::AtomicI32::new(fail) });
        (AuthState::new(Box::new(Flaky(inner.clone()))), inner)
    }
    fn rt_in(inner: &FlakyInner) -> String {
        inner.cur.lock().unwrap().as_ref().map(|l| l.refresh_token.clone()).unwrap_or_default()
    }
    fn noted(a: &mut AuthState) -> Arc<Mutex<Vec<String>>> {
        let v = Arc::new(Mutex::new(Vec::<String>::new()));
        let v2 = v.clone();
        a.on_note = Some(Arc::new(move |m| v2.lock().unwrap().push(m.to_string())));
        v
    }
    fn base(p: u16) -> String {
        format!("http://127.0.0.1:{p}")
    }

    #[test]
    fn 錯誤代碼對照_只有明確的才算失效() {
        for c in ["refresh_token_not_found", "session_not_found", "session_expired", "invalid_grant", "user_banned", "user_not_found"] {
            assert_eq!(refresh_verdict(c, ""), RefreshVerdict::Definitive, "{c}");
        }
        assert_eq!(refresh_verdict("refresh_token_already_used", ""), RefreshVerdict::Reused);
        assert_eq!(refresh_verdict("invalid_grant", "Invalid Refresh Token: Already Used"), RefreshVerdict::Reused, "舊版後台的寫法");
        for c in ["", "bad_jwt", "validation_failed", "no_authorization", "something_new"] {
            assert_eq!(refresh_verdict(c, "Invalid Refresh Token"), RefreshVerdict::Doubtful, "{c}");
        }
    }

    #[tokio::test]
    async fn 明確的錯誤代碼才清掉登入() {
        for body in [
            r#"{"error_code":"refresh_token_not_found"}"#,
            r#"{"error_code":"session_not_found"}"#,
            r#"{"error_code":"session_expired"}"#,
            r#"{"error_code":"user_banned"}"#,
            r#"{"error_code":"user_not_found"}"#,
            r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token: Refresh Token Not Found"}"#,
        ] {
            let a = signed_in_with("RT");
            let (p, h) = fake_seq(vec![(0, "400 Bad Request", body)]);
            let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
            let _ = h.join();
            assert_eq!(e, ERR_LOGIN_EXPIRED, "{body}");
            assert!(!a.status().signed_in, "{body} 要清掉登入");
        }
    }

    #[tokio::test]
    async fn 四零一_四零三_四零四與不認得的四開頭_保留登入並記錄() {
        for (status, body) in [
            ("401 Unauthorized", r#"{"msg":"gateway"}"#),
            ("403 Forbidden", r#"{"error_code":"bad_jwt"}"#),
            ("404 Not Found", "{}"),
            ("418 Teapot", r#"{"error_code":"something_new"}"#),
            ("400 Bad Request", r#"{"error_description":"Invalid Refresh Token"}"#),
        ] {
            let mut a = signed_in_with("RT");
            let log = noted(&mut a);
            let (p, h) = fake_seq(vec![(0, status, body)]);
            let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
            let _ = h.join();
            assert!(!e.contains("重新登入"), "{status}：{e}");
            assert!(a.status().signed_in, "{status} 不能清掉登入");
            assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT", "{status} 登入檔原封不動");
            let l = log.lock().unwrap().join("|");
            assert!(l.contains("保留登入") && l.contains(&format!("status={}", &status[..3])), "{status}：{l}");
        }
    }

    #[tokio::test]
    async fn 五開頭與網路錯誤也保留登入() {
        let a = signed_in_with("RT");
        let (p, h) = fake_seq(vec![(0, "500 Internal Server Error", "{}")]);
        assert!(a.access_token(&reqwest::Client::new(), &base(p), "A").await.is_err());
        let _ = h.join();
        assert!(a.status().signed_in);
        // 連不上（沒人在聽的埠）
        let a = signed_in_with("RT");
        let e = a.access_token(&reqwest::Client::new(), "http://127.0.0.1:9", "A").await.unwrap_err();
        assert!(!e.contains("重新登入"), "{e}");
        assert!(a.status().signed_in);
    }

    #[tokio::test]
    async fn 連續不確定的錯誤_第五次通知畫面_仍不清登入檔() {
        let mut a = signed_in_with("RT");
        let hits = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let h2 = hits.clone();
        a.on_trouble = Some(Box::new(move || {
            h2.fetch_add(1, Ordering::SeqCst);
        }));
        let (p, h) = fake_seq(vec![(0, "403 Forbidden", "{}"); 5]);
        let c = reqwest::Client::new();
        let mut last = String::new();
        for i in 0..5 {
            last = a.access_token(&c, &base(p), "A").await.unwrap_err();
            if i < 4 {
                assert!(!last.contains("重新登入"), "第 {} 次還只是暫時錯誤：{last}", i + 1);
                assert_eq!(hits.load(Ordering::SeqCst), 0);
            }
        }
        let _ = h.join();
        assert_eq!(last, ERR_LOGIN_EXPIRED, "第五次起交給畫面提示重新登入");
        assert_eq!(hits.load(Ordering::SeqCst), 1, "只通知一次");
        assert!(a.status().signed_in && a.store.load().unwrap().is_some(), "登入檔留著");
        assert_eq!(crate::auth_notice::classify(&last, true), crate::auth_notice::SigningFail::LoginExpired);
    }

    #[tokio::test]
    async fn 中間成功一次_不確定錯誤的連續次數歸零() {
        let a = signed_in_with("RT");
        let (p, h) = fake_seq(vec![(0, "403 Forbidden", "{}"), (0, "403 Forbidden", "{}"), (0, "200 OK", RENEWED)]);
        let c = reqwest::Client::new();
        assert!(a.access_token(&c, &base(p), "A").await.is_err());
        assert!(a.access_token(&c, &base(p), "A").await.is_err());
        assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
        let _ = h.join();
        assert_eq!(a.doubtful_streak.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn 換登入碼被拒照舊算被拒絕_不受更新憑證的新規則影響() {
        let (p, h) = fake_seq(vec![(0, "403 Forbidden", r#"{"error_description":"nope"}"#)]);
        let r = exchange_code(&reqwest::Client::new(), &base(p), "A", "c", "v").await;
        let _ = h.join();
        assert!(matches!(r, Err(AuthFail::Rejected(_, _))));
    }

    #[tokio::test]
    async fn 已經用過_重讀存檔有新憑證就改用新的_不登出() {
        let a = signed_in_with("OLD");
        // 第一個請求慢慢回「已用過」；等它的時候，別條路已經把新憑證存進檔案
        let (p, h) = fake_seq(vec![(200, "400 Bad Request", r#"{"error_code":"refresh_token_already_used"}"#), (0, "200 OK", RENEWED)]);
        give_up_early(&a, p).await;
        a.store.save(&StoredLogin { refresh_token: "NEW".into(), email: None }).unwrap();
        let t = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap();
        let seen = h.join().unwrap();
        assert_eq!(t, "AT2");
        assert!(seen[1].contains("\"refresh_token\":\"NEW\""), "第二次用新的那把換：{}", seen[1]);
        assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2");
        assert!(a.status().signed_in);
    }

    #[tokio::test]
    async fn 已經用過_重讀後還是同一把_才當登入失效() {
        let mut a = signed_in_with("RT");
        let gone = Arc::new(Mutex::new(Vec::<String>::new()));
        let g2 = gone.clone();
        a.on_signout = Some(Box::new(move |d| g2.lock().unwrap().push(d.to_string())));
        let (p, h) = fake_seq(vec![(0, "400 Bad Request", r#"{"error_code":"refresh_token_already_used"}"#)]);
        let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
        let _ = h.join();
        assert_eq!(e, ERR_LOGIN_EXPIRED);
        assert!(!a.status().signed_in);
        assert_eq!(gone.lock().unwrap().as_slice(), ["status=400 error_code=refresh_token_already_used"]);
    }

    #[tokio::test]
    async fn 存檔失敗_新憑證留在記憶體_不再用舊憑證重換() {
        let (mut a, inner) = flaky_with("RT1", -1);
        let log = noted(&mut a);
        // 第二個回應若被用到（舊程式會再換一次）就是「已經用過」
        let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED), (0, "400 Bad Request", r#"{"error_code":"refresh_token_already_used"}"#)]);
        let c = reqwest::Client::new();
        let t = a.access_token(&c, &base(p), "A").await.expect("存檔失敗也要拿到新憑證");
        assert_eq!(t, "AT2");
        assert!(a.status().signed_in, "不能因為存檔失敗就登出");
        assert_eq!(rt_in(&inner), "RT1", "存檔沒成功：檔案裡還是舊的");
        assert_eq!(a.pending().unwrap().refresh_token, "RT2", "新的留在記憶體等著再存");
        let l = log.lock().unwrap().join("|");
        assert!(l.contains("存檔失敗") && !l.contains("RT2"), "{l}");
        // 記憶體裡的憑證還新：不連網
        assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT2");
        drop(h); // 第二個請求沒有人送，伺服器執行緒留著無妨
    }

    #[tokio::test]
    async fn 存檔失敗後下次換憑證用記憶體裡的新那把_檔案恢復後補存() {
        let (a, inner) = flaky_with("RT1", -1);
        let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED), (0, "200 OK", RENEWED3)]);
        let c = reqwest::Client::new();
        assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
        // 存取憑證過期了
        if let Ok(mut g) = a.mem.lock() {
            if let Some(s) = g.as_mut() {
                s.expires_at_ms = 0;
            }
        }
        assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT3");
        let seen = h.join().unwrap();
        assert!(seen[1].contains("\"refresh_token\":\"RT2\"") && !seen[1].contains("RT1"), "要用新的 RT2，不是存檔裡作廢的 RT1：{}", seen[1]);
        assert_eq!(a.pending().unwrap().refresh_token, "RT3");
        // 磁碟恢復：下次取憑證時補存
        inner.fail.store(0, Ordering::SeqCst);
        assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT3");
        assert_eq!(rt_in(&inner), "RT3");
        assert!(a.pending().is_none());
    }

    #[tokio::test]
    async fn 存檔失敗後重試成功_登入檔是新的_有記錄() {
        let (mut a, inner) = flaky_with("RT1", 2); // 前兩次存檔失敗，第三次成功
        let log = noted(&mut a);
        let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED)]);
        assert_eq!(a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap(), "AT2");
        let _ = h.join();
        assert_eq!(rt_in(&inner), "RT2", "重試後存好了");
        assert!(a.pending().is_none());
        assert!(log.lock().unwrap().join("|").contains("重試後成功"));
    }

    #[tokio::test]
    async fn 換憑證存檔失敗_狀態帶旗標_存好或登出就清掉() {
        let (a, inner) = flaky_with("RT1", -1);
        assert!(!a.status().login_not_saved, "還沒換憑證：沒有旗標");
        let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED)]);
        let c = reqwest::Client::new();
        assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
        let _ = h.join();
        let s = a.status();
        assert!(s.signed_in && s.login_not_saved, "存檔失敗：還是登入中，但要提示這次沒存下來");
        // 磁碟恢復：下次取憑證時補存，旗標清掉
        inner.fail.store(0, Ordering::SeqCst);
        assert_eq!(a.access_token(&c, "http://127.0.0.1:9", "A").await.unwrap(), "AT2");
        assert!(!a.status().login_not_saved, "存好了：旗標清掉");
        // 登出也清掉
        a.set_pending(Some(StoredLogin { refresh_token: "RT9".into(), email: None }));
        assert!(a.status().login_not_saved);
        a.sign_out().unwrap();
        assert!(!a.status().login_not_saved, "登出後沒有東西要提示");
    }

    /// 手機的登入存檔（加密壞掉時）：和電腦版一樣，新憑證留在記憶體（pending）、資料夾裡不多出任何檔
    #[tokio::test]
    async fn 手機登入存檔_加密失敗_新憑證留在記憶體_不寫檔() {
        use crate::android_keywrap::Aead;
        struct Xor(Arc<AtomicBool>);
        impl Aead for Xor {
            fn seal(&self, _aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
                if self.0.load(Ordering::SeqCst) {
                    return Err("加密".into());
                }
                Ok(plain.iter().map(|b| b ^ 0x5a).collect())
            }
            fn open(&self, _aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
                Ok(sealed.iter().map(|b| b ^ 0x5a).collect())
            }
        }
        let d = tempfile::tempdir().unwrap();
        let broken = Arc::new(AtomicBool::new(false));
        let store = crate::secret_file::SealedLoginStore { path: d.path().join("login.bin"), aead: Box::new(Xor(broken.clone())) };
        store.save(&StoredLogin { refresh_token: "RT1".into(), email: None }).unwrap();
        let before = std::fs::read(d.path().join("login.bin")).unwrap();
        broken.store(true, Ordering::SeqCst);
        let a = AuthState::new(Box::new(store));
        let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED)]);
        assert_eq!(a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap(), "AT2", "存檔失敗也要拿到新憑證");
        let _ = h.join();
        assert_eq!(a.pending().unwrap().refresh_token, "RT2", "新的留在記憶體，和電腦版一樣");
        assert!(a.status().login_not_saved, "畫面要提示這次沒存下來");
        assert_eq!(std::fs::read(d.path().join("login.bin")).unwrap(), before, "沒有寫檔：原本的檔原封不動");
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "資料夾裡沒有多出任何檔案");
    }

    #[test]
    fn 新規則的記錄不含憑證() {
        let src = include_str!("auth.rs");
        let at = src.find("Err(AuthFail::Doubtful(m, detail)) =>").unwrap();
        let end = src[at..].find("Err(AuthFail::Transient").unwrap();
        let body = &src[at..at + end];
        assert!(!body.contains("refresh_token") && !body.contains("access_token"), "不確定錯誤的記錄只能有狀態碼與錯誤代碼");
    }

    #[tokio::test]
    async fn 帳號停用或刪除的四開頭_即使是四零三與四零四也清掉登入() {
        for (status, body) in [("403 Forbidden", r#"{"error_code":"user_banned","msg":"User is banned"}"#), ("404 Not Found", r#"{"error_code":"user_not_found"}"#)] {
            let a = signed_in_with("RT");
            let (p, h) = fake_seq(vec![(0, status, body)]);
            let e = a.access_token(&reqwest::Client::new(), &base(p), "A").await.unwrap_err();
            let _ = h.join();
            assert_eq!(e, ERR_LOGIN_EXPIRED, "{status}");
            assert!(!a.status().signed_in, "{status}：帳號已停用或刪除，登入不可能恢復");
        }
    }

    #[tokio::test]
    async fn 存檔曾失敗_換憑證進行中重新登入_舊的換完不能蓋掉新登入() {
        let (a, inner) = flaky_with("RT1", -1);
        // 第一次換成功但存檔失敗：RT2 留在記憶體；第二次（慢慢回）是用 RT2 換 RT3
        let (p, h) = fake_seq(vec![(0, "200 OK", RENEWED), (250, "200 OK", RENEWED3)]);
        let c = reqwest::Client::new();
        assert_eq!(a.access_token(&c, &base(p), "A").await.unwrap(), "AT2");
        assert_eq!(a.pending().unwrap().refresh_token, "RT2");
        if let Ok(mut g) = a.mem.lock() {
            if let Some(s) = g.as_mut() {
                s.expires_at_ms = 0;
            }
        }
        inner.fail.store(0, Ordering::SeqCst); // 磁碟恢復
        give_up_early(&a, p).await; // 換憑證開始（用的是 pending 的 RT2），伺服器還沒回
        a.set_session(sess("NEWLOGIN", now_ms() + 3_600_000)).unwrap(); // 這時使用者重新登入
        h.join().unwrap();
        // 背景工作換完、準備寫檔
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(rt_in(&inner), "NEWLOGIN", "舊登入換出來的 RT3 不能蓋掉剛登入的");
        assert!(a.pending().is_none(), "舊的 pending 也要作廢");
        assert!(a.status().signed_in);
    }
}
