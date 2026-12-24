//! 請求端：產生一次性鑰匙對 → 送請求（只有公鑰與說明）→ 等本人在自己的設備確認 → 取回密文 → 解密。
//! 回傳的密碼位元組由呼叫者直接交給要密碼的程式（`asn-cli secret request` 印到標準輸出，與第一期小幫手同一種方式）。
//!
//! 私鑰只存在這個函式的區域變數 `key`：它沒有 Clone、不能序列化，`open` 以值接收（解密當下即消耗）。
//! 請求中途失敗、逾時、被拒絕、這個 future 被丟棄時，`key` 隨著離開作用域一起銷毀。
use super::crypto::{fingerprint, CryptoError, RequestKey};
use super::wire::{self, Backend, Fetched};
use std::time::Duration;
use tokio::time::Instant;
use zeroize::Zeroizing;

pub struct Opts {
    /// 請求端自報：哪個程式要密碼
    pub program: String,
    /// 請求端自報：要做什麼
    pub purpose: String,
    pub ttl_secs: u64,
    /// 輪詢間隔
    pub poll: Duration,
    /// 登入網址與本人簽章（登入憑證）。兩個一起有、一起沒有；只有 `agent_setup` 能設（見 [`Opts::with_link`]）
    link: Option<(String, String)>,
    /// 有人取消了嗎？等待期間每輪看一次，回來的密文也先看一次。取消了就不交出任何東西
    cancel: Option<fn() -> bool>,
}

impl Opts {
    pub fn new(program: &str, purpose: &str) -> Opts {
        Opts { program: program.into(), purpose: purpose.into(), ttl_secs: wire::TTL_DEFAULT, poll: Duration::from_secs(2), link: None, cancel: None }
    }

    /// 取消旗標：回 true 就停止等待並丟棄回來的密文（`Failure::Cancelled`）
    pub fn with_cancel(mut self, cancel: fn() -> bool) -> Opts {
        self.cancel = Some(cancel);
        self
    }

    /// 附上登入網址（桌面專用）。型別只有 `agent_setup` 建得出來，所以 `asn-cli` 與其他模組沒辦法呼叫這個方法；
    /// 這種請求後台一定要本人簽章，所以同時要交登入憑證。憑證不進 log、不進錯誤訊息
    #[cfg(desktop)]
    pub fn with_link(mut self, link: &crate::agent_setup::link::LoginLink, sign_token: String) -> Opts {
        self.link = Some((link.as_str().to_string(), sign_token));
        self
    }
}

/// 失敗原因。訊息都是固定文字或後台的錯誤代碼，不含任何密文或密碼
#[derive(Debug, PartialEq)]
pub enum Failure {
    /// 本人按了取消
    Denied,
    /// 沒有人在期限內確認
    Expired,
    /// 後台或網路的問題
    Backend(String),
    /// 這邊（請求端）取消了：不再等，回來的密文也丟棄不開封
    Cancelled,
    /// 取回的密文解不開（金鑰不對、被竄改、編號對不上）：**不交付任何東西**
    DecryptFailed,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Failure::Denied => f.write_str("你的設備上有人按了取消，沒有取得密碼"),
            Failure::Expired => f.write_str("等不到確認，請求已過期"),
            Failure::Cancelled => f.write_str("已取消，沒有取得密碼"),
            Failure::Backend(e) => write!(f, "{}", crate::err_code::strip_code(e)),
            Failure::DecryptFailed => f.write_str("收到的內容解不開，已丟棄，沒有交付任何東西"),
        }
    }
}

/// 送出請求後、等待前通知呼叫者一次（讓它在標準錯誤印「請去你的設備確認，指紋是…」）。只給請求編號與指紋，不給公鑰以外的東西
pub struct StartInfo<'a> {
    pub id: &'a str,
    pub fingerprint: &'a str,
    pub seconds_left: u64,
}

const NET_GRACE: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 10_000 });

pub async fn request_secret(be: &dyn Backend, opts: &Opts, on_start: &mut dyn FnMut(&StartInfo)) -> Result<Zeroizing<Vec<u8>>, Failure> {
    let is_cancelled = || opts.cancel.is_some_and(|c| c());
    if is_cancelled() {
        return Err(Failure::Cancelled);
    }
    let key = RequestKey::generate().map_err(|e| Failure::Backend(e.to_string()))?;
    let pub_b64 = key.public_b64();
    let started_json = match &opts.link {
        Some((link, token)) => {
            let body = wire::build_request_body_link(&pub_b64, &opts.program, &opts.purpose, opts.ttl_secs, link).map_err(Failure::Backend)?;
            be.request_signed(body, token).await.map_err(Failure::Backend)?
        }
        None => {
            let body = wire::build_request_body(&pub_b64, &opts.program, &opts.purpose, opts.ttl_secs).map_err(Failure::Backend)?;
            be.request(body).await.map_err(Failure::Backend)?
        }
    };
    let started = wire::parse_started(&started_json).map_err(Failure::Backend)?;
    on_start(&StartInfo { id: &started.id, fingerprint: &fingerprint(&pub_b64), seconds_left: started.seconds_left });
    let deadline = Instant::now() + Duration::from_secs(started.seconds_left) + NET_GRACE;
    let fetch_body = wire::build_fetch_body(&started.id).map_err(Failure::Backend)?;
    loop {
        if is_cancelled() {
            return Err(Failure::Cancelled);
        }
        let fetched = match be.fetch(fetch_body.clone()).await {
            Ok(v) => v,
            Err(e) if crate::relay::is_transient_api_err(&e) && Instant::now() < deadline => {
                tokio::time::sleep(opts.poll).await;
                continue;
            }
            Err(e) => return Err(Failure::Backend(e)),
        };
        match wire::parse_fetched(&fetched).map_err(Failure::Backend)? {
            Fetched::Pending => {
                if Instant::now() >= deadline {
                    return Err(Failure::Expired);
                }
                tokio::time::sleep(opts.poll).await;
            }
            Fetched::Denied => return Err(Failure::Denied),
            Fetched::Expired => return Err(Failure::Expired),
            Fetched::Delivered => return Err(Failure::Backend("你已經送出，但剛好斷線沒收到，請再要一次".into())),
            Fetched::Answered(cipher) => {
                if is_cancelled() {
                    return Err(Failure::Cancelled);
                }
                return key.open(&started.id, &cipher).map_err(|e: CryptoError| {
                    let _ = e;
                    Failure::DecryptFailed
                });
            }
        }
    }
}
