//! 登入流程的前半：PKCE 與狀態碼、網址組裝與解析、本機回呼伺服器等網頁登入的回呼。
use crate::err_code::coded;
use super::*;

/// 回呼埠範圍：要在 Supabase 後台逐個加進 Redirect URLs 白名單（見 docs/AUTH.md）
pub const PORT_FIRST: u16 = 49200;

pub const PORT_LAST: u16 = 49219;

pub const CALLBACK_PATH: &str = "/callback";

pub const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

pub const PROVIDERS: [&str; 2] = ["google", "github"];

// ---------- 亂數、PKCE、state ----------

pub(super) fn b64u(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub(super) fn random_b64u(n: usize) -> String {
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
        return Err(coded("login", "no_provider", &[]));
    }
    Ok(format!(
        "{auth_base}/auth/v1/authorize?provider={provider}&redirect_to={}&code_challenge={challenge}&code_challenge_method=s256",
        crate::relay::encode_component(redirect)
    ))
}

// ---------- 回呼解析 ----------

pub(super) fn hex_val(b: u8) -> Option<u8> {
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

pub(super) const PAGE_OK: &str = "<!doctype html><meta charset=\"utf-8\"><title>ASN</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>登入完成</h2><p>可以回到 ASN 了，這個分頁可以關掉。</p>";

/// 安卓版的完成頁：瀏覽器停在這一頁，要把使用者帶回 ASN。先用 meta 轉址自動帶回；被瀏覽器擋下（沒有點擊動作）時，
/// 大按鈕用 intent 網址（指定套件名）叫回 ASN。回 ASN 用的是 AndroidManifest 裡 MainActivity 的 `tw.yooliang.asn` 網址協定，不帶任何權杖。
pub const PAGE_OK_ANDROID: &str = "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"refresh\" content=\"1;url=intent://login-done#Intent;scheme=tw.yooliang.asn;package=tw.yooliang.asn;end\"><title>ASN</title><body style=\"font-family:sans-serif;text-align:center;margin-top:18vh\"><h2>登入完成</h2><p>正在回到 ASN…</p><p><a href=\"intent://login-done#Intent;scheme=tw.yooliang.asn;package=tw.yooliang.asn;end\" style=\"display:inline-block;padding:14px 28px;border-radius:10px;background:#2f6fb5;color:#fff;font-size:18px;text-decoration:none\">回到 ASN</a></p>";

/// 回呼成功時回給瀏覽器的頁面：電腦版是「可以回到 ASN 了」，安卓版多帶一個回 App 的按鈕
pub fn page_ok() -> &'static str {
    if cfg!(target_os = "android") { PAGE_OK_ANDROID } else { PAGE_OK }
}

pub(super) const PAGE_FAIL: &str = "<!doctype html><meta charset=\"utf-8\"><title>ASN</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\"><h2>登入沒有完成</h2><p>請回到 ASN 再試一次。</p>";

pub(super) const PAGE_BAD: &str = "<!doctype html><meta charset=\"utf-8\"><title>ASN</title><body><p>無效的請求。</p>";

pub(super) fn respond(stream: &mut TcpStream, status: u16, body: &str) {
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
    Err(coded("login", "ports_taken", &[("first", &PORT_FIRST.to_string()), ("last", &PORT_LAST.to_string())]))
}

/// 等一次有效回呼。回授權碼；逾時、被取消、登入失敗都回錯誤字串。最多處理 30 條連線（防亂打），整個伺服器隨函式結束關閉。
pub fn wait_for_code(listener: TcpListener, port: u16, expect_state: &str, timeout: Duration, cancel: &AtomicBool) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + timeout;
    let mut handled = 0;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(coded("login", "cancelled", &[]));
        }
        if Instant::now() >= deadline {
            return Err(coded("login", "timed_out", &[]));
        }
        match listener.accept() {
            Ok((mut s, _)) => {
                handled += 1;
                if handled > 30 {
                    return Err(coded("login", "too_many", &[]));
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
