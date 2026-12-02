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
mod tests;
