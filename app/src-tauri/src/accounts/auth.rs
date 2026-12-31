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
use std::time::{Duration, Instant};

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

pub use crate::heartbeat::now_ms;

fn mono_ms() -> i64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    1_000 + START.get_or_init(Instant::now).elapsed().as_millis() as i64
}

impl Session {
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

// ---------- 登入狀態 ----------

/// `access_token` 的兩種固定失敗訊息；auth_notice 靠它們分辨「沒登入」與「登入已失效」（#1764）
pub const ERR_NOT_SIGNED_IN: &str = "還沒有登入";
pub const ERR_LOGIN_EXPIRED: &str = "登入已過期，請重新登入";

const RETRY_WAIT_MS: i64 = 60_000;

type RefreshTask = tokio::task::JoinHandle<(String, Result<Session, AuthFail>, bool, u64)>;

pub struct AuthState {
    pub store: Arc<dyn TokenStore>,
    mem: Mutex<Option<Session>>,
    refresh_task: tokio::sync::Mutex<Option<RefreshTask>>,
    retry_after_ms: std::sync::atomic::AtomicI64,
    retry_wait_ms: i64,
    good_until_ms: std::sync::atomic::AtomicI64,
    pub cancel: Arc<AtomicBool>,
    busy: AtomicBool,
    pub on_signout: Option<Box<dyn Fn(&str) + Send + Sync>>,
    pub on_note: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    pub on_trouble: Option<Box<dyn Fn() + Send + Sync>>,
    pub on_login_change: Option<Box<dyn Fn() + Send + Sync>>,
    doubtful_streak: std::sync::atomic::AtomicU32,
    pending_save: Mutex<Option<StoredLogin>>,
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
        Self { store: Arc::from(store), mem: Mutex::new(None), refresh_task: tokio::sync::Mutex::new(None), retry_after_ms: std::sync::atomic::AtomicI64::new(0), good_until_ms: std::sync::atomic::AtomicI64::new(0), retry_wait_ms: if cfg!(test) { 0 } else { RETRY_WAIT_MS }, cancel: Arc::new(AtomicBool::new(false)), busy: AtomicBool::new(false), on_signout: None, on_note: None, on_trouble: None, on_login_change: None, doubtful_streak: std::sync::atomic::AtomicU32::new(0), pending_save: Mutex::new(None), gate: Arc::new(Gate::new()) }
    }

    pub fn seed_shot_session(&self, email: &str) {
        let s = Session { access_token: "shot-access".into(), refresh_token: "shot-refresh".into(), expires_at_ms: now_ms() + 24 * 3600 * 1000, email: Some(email.to_string()), avatar_url: None };
        self.hold(s);
    }

    fn hold(&self, s: Session) {
        let life = i64::try_from(s.expires_at_ms.saturating_sub(now_ms())).unwrap_or(i64::MAX / 2);
        self.good_until_ms.store(mono_ms().saturating_add(life), Ordering::SeqCst);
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
        self.hold(s);
        let ok = saved || save_with_retry(&self.store, &l, &self.on_note, &self.gate, epoch).await;
        let _g = self.gate.guard();
        if self.gate.epoch() != epoch {
            return; // 收下的途中登入變了：什麼都不留
        }
        self.set_pending(if ok { None } else { Some(l) });
    }

    pub(crate) fn login_watch(&self) -> impl Fn() -> bool + Send + Sync + 'static {
        let (gate, epoch) = (self.gate.clone(), self.gate.epoch());
        move || gate.epoch() == epoch
    }

    fn login_changed(&self) {
        self.gate.epoch.fetch_add(1, Ordering::SeqCst);
        if let Some(f) = &self.on_login_change {
            f();
        }
    }

    fn set_session(&self, s: Session) -> Result<(), String> {
        let _g = self.gate.guard();
        self.login_changed();
        self.set_pending(None);
        self.retry_after_ms.store(0, Ordering::SeqCst);
        self.store.save(&StoredLogin { refresh_token: s.refresh_token.clone(), email: s.email.clone() })?;
        self.hold(s);
        Ok(())
    }

    pub fn sign_out(&self) -> Result<(), String> {
        let _g = self.gate.guard();
        self.login_changed();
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
                if mono_ms() < self.retry_after_ms.load(Ordering::SeqCst) {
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
            let (used, res, saved, epoch) = joined.map_err(|e| format!("背景工作失敗：{e}"))?;
            let current = match self.store.load() {
                Err(_) if res.is_ok() && self.gate.epoch() == epoch => Some(StoredLogin { refresh_token: used.clone(), email: None }),
                r => r?,
            };
            let pending_rt = self.pending().map(|l| l.refresh_token);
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
                    self.note(&format!("登入服務回了不確定的錯誤，保留登入、稍後重試：{detail}"));
                    let n = self.doubtful_streak.fetch_add(1, Ordering::SeqCst) + 1;
                    self.retry_after_ms.store(mono_ms() + self.retry_wait_ms, Ordering::SeqCst);
                    if n == DOUBTFUL_LIMIT {
                        if let Some(t) = &self.on_trouble {
                            t();
                        }
                    }
                    return Err(if n >= DOUBTFUL_LIMIT { ERR_LOGIN_EXPIRED.into() } else { m });
                }
                Err(AuthFail::Transient(m)) => {
                    self.retry_after_ms.store(mono_ms() + self.retry_wait_ms, Ordering::SeqCst);
                    return Err(m);
                }
            }
        }
        Err("登入狀態剛變更，請再試一次".into())
    }

    fn fresh_token(&self) -> Option<String> {
        let s = self.mem.lock().ok().and_then(|g| g.clone())?;
        let alive = s.fresh(now_ms(), 60_000) && self.good_until_ms.load(Ordering::SeqCst) > mono_ms() + 60_000;
        alive.then_some(s.access_token)
    }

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
            (used, res, saved, epoch)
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

pub(crate) fn jwt_sub(token: &str) -> Option<String> {
    use base64::Engine as _;
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let sub = v.get("sub")?.as_str()?;
    crate::attach::is_uuid(sub).then(|| sub.to_ascii_lowercase())
}

#[path = "auth/tests.rs"]
#[cfg(test)]
pub(crate) mod tests;

#[path = "auth/clock_tests.rs"]
#[cfg(test)]
mod clock_tests;

#[path = "auth/login_change_tests.rs"]
#[cfg(test)]
mod login_change_tests;

#[path = "auth/pkce_loopback.rs"]
mod pkce_loopback;
#[path = "auth/token_store.rs"]
mod token_store;
#[allow(unused_imports)]
use self::pkce_loopback::{PAGE_BAD, PAGE_FAIL, PAGE_OK, b64u, hex_val, random_b64u, respond};
#[allow(unused_imports)]
pub use self::pkce_loopback::{CALLBACK_PATH, CallbackKind, LOGIN_TIMEOUT, PAGE_OK_ANDROID, PORT_FIRST, PORT_LAST, PROVIDERS, auth_base_from, authorize_url, bind_loopback, challenge_of, classify_request, new_device_id, new_state, new_verifier, page_ok, parse_query, percent_decode, provider_ok, redirect_to, same_secret, wait_for_code};
#[allow(unused_imports)]
#[cfg(windows)]
use self::token_store::{DPAPI_ENTROPY, DPAPI_LOG_DIR, dpapi_log};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
use self::token_store::{dpapi_first_seen};
#[allow(unused_imports)]
pub use self::token_store::{Protector, StoredLogin, TokenStore, default_store};
#[allow(unused_imports)]
#[cfg(windows)]
pub use self::token_store::{Dpapi, set_dpapi_log_dir};
#[allow(unused_imports)]
#[cfg_attr(any(windows, target_os = "android"), allow(dead_code))]
pub use self::token_store::{PlainFile};
#[allow(unused_imports)]
#[cfg_attr(target_os = "android", allow(dead_code))]
pub use self::token_store::{FileStore};
#[allow(unused_imports)]
pub(crate) use self::token_store::{decode_login, encode_login};
#[allow(unused_imports)]
#[cfg(windows)]
pub(crate) use self::token_store::{dpapi_protect, dpapi_unprotect};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) use self::token_store::{SAVE_FAIL_TEXT, dpapi_err_line};
