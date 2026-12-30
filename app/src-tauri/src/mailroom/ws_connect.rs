use std::time::Duration;
use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Response;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::{client_async_tls, connect_async, MaybeTlsStream, WebSocketStream};

const PROXY_TIMEOUT: Duration = Duration::from_secs(15);

pub(crate) type WsSocket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Clone, PartialEq)]
pub(crate) struct Proxy {
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) auth: Option<String>,
}

impl std::fmt::Debug for Proxy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Proxy").field("host", &self.host).field("port", &self.port).field("auth", &self.auth.as_ref().map(|_| "***")).finish()
    }
}

fn percent_decode(raw: &str) -> Vec<u8> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

pub(crate) fn parse_proxy(raw: &str) -> Result<Option<Proxy>, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let rest = match raw.split_once("://") {
        Some((scheme, rest)) => {
            if !scheme.eq_ignore_ascii_case("http") {
                return Err(format!("unsupported proxy scheme: {scheme}"));
            }
            rest
        }
        None => raw,
    };
    let rest = rest.split('/').next().unwrap_or("");
    let (auth, hostport) = match rest.rsplit_once('@') {
        Some((userinfo, hostport)) => {
            let mut decoded = percent_decode(userinfo);
            if !decoded.contains(&b':') {
                decoded.push(b':');
            }
            (Some(STANDARD.encode(decoded)), hostport)
        }
        None => (None, rest),
    };
    let (host, port) = if let Some(stripped) = hostport.strip_prefix('[') {
        let (host, tail) = stripped.split_once(']').ok_or("invalid proxy address")?;
        let port = match tail.strip_prefix(':') {
            Some(p) => p.parse::<u16>().map_err(|_| "invalid proxy port")?,
            None if tail.is_empty() => 80,
            None => return Err("invalid proxy address".into()),
        };
        (host.to_string(), port)
    } else {
        match hostport.rsplit_once(':') {
            Some((host, p)) => (host.to_string(), p.parse::<u16>().map_err(|_| "invalid proxy port")?),
            None => (hostport.to_string(), 80),
        }
    };
    if host.is_empty() {
        return Err("invalid proxy address".into());
    }
    Ok(Some(Proxy { host, port, auth }))
}

fn no_proxy_matches(list: &str, host: &str, port: u16) -> bool {
    let host = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    list.split(|c: char| c == ',' || c.is_whitespace()).filter(|e| !e.is_empty()).any(|entry| {
        let entry = entry.to_ascii_lowercase();
        if entry == "*" {
            return true;
        }
        let (name, entry_port) = if let Some(rest) = entry.strip_prefix('[') {
            match rest.split_once(']') {
                Some((name, tail)) => (name, tail.strip_prefix(':').and_then(|p| p.parse::<u16>().ok())),
                None => (entry.as_str(), None),
            }
        } else if entry.matches(':').count() > 1 {
            (entry.as_str(), None)
        } else {
            match entry.rsplit_once(':') {
                Some((name, p)) if p.parse::<u16>().is_ok() && !name.is_empty() => (name, p.parse::<u16>().ok()),
                _ => (entry.as_str(), None),
            }
        };
        if entry_port.is_some_and(|p| p != port) {
            return false;
        }
        let name = name.strip_prefix("*.").unwrap_or(name).trim_start_matches('.');
        host == name || host.ends_with(&format!(".{name}"))
    })
}

pub(crate) fn proxy_from_env(scheme: &str, host: &str, port: u16, get: impl Fn(&str) -> Option<String>) -> Result<Option<Proxy>, String> {
    let keys: &[&str] = if scheme == "wss" || scheme == "https" {
        &["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
    } else {
        &["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
    };
    let Some(raw) = keys.iter().find_map(|k| get(k).filter(|v| !v.trim().is_empty())) else {
        return Ok(None);
    };
    if let Some(list) = get("NO_PROXY").or_else(|| get("no_proxy")) {
        if no_proxy_matches(&list, host, port) {
            return Ok(None);
        }
    }
    parse_proxy(&raw)
}

pub(crate) fn resolve_proxy(enabled: bool, scheme: &str, host: &str, port: u16, get: impl Fn(&str) -> Option<String>) -> Result<Option<Proxy>, String> {
    if !enabled {
        return Ok(None);
    }
    proxy_from_env(scheme, host, port, get)
}

pub(crate) fn connect_request(authority: &str, proxy: &Proxy) -> String {
    let mut req = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n");
    if let Some(auth) = &proxy.auth {
        req.push_str(&format!("Proxy-Authorization: Basic {auth}\r\n"));
    }
    req.push_str("\r\n");
    req
}

fn io_err(msg: String) -> WsError {
    WsError::Io(std::io::Error::new(std::io::ErrorKind::ConnectionRefused, msg))
}

async fn tunnel(proxy: &Proxy, authority: &str) -> Result<TcpStream, WsError> {
    let mut stream = TcpStream::connect((proxy.host.as_str(), proxy.port)).await.map_err(WsError::Io)?;
    stream.write_all(connect_request(authority, proxy).as_bytes()).await.map_err(WsError::Io)?;
    let mut head = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        if head.len() > 8192 {
            return Err(io_err("proxy response too long".into()));
        }
        stream.read_exact(&mut byte).await.map_err(WsError::Io)?;
        head.push(byte[0]);
        if head.ends_with(b"\r\n\r\n") || head.ends_with(b"\n\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&head);
    let status = text.split_whitespace().nth(1).and_then(|s| s.parse::<u16>().ok());
    match status {
        Some(200..=299) => Ok(stream),
        Some(code) => Err(io_err(format!("proxy CONNECT rejected (HTTP {code})"))),
        None => Err(io_err("unrecognized proxy response".into())),
    }
}

pub(crate) async fn connect_via<R>(request: R, proxy: Option<Proxy>) -> Result<(WsSocket, Response), WsError>
where
    R: IntoClientRequest + Unpin,
{
    connect_via_timeout(request, proxy, PROXY_TIMEOUT).await
}

pub(crate) async fn connect_via_timeout<R>(request: R, proxy: Option<Proxy>, limit: Duration) -> Result<(WsSocket, Response), WsError>
where
    R: IntoClientRequest + Unpin,
{
    let req = request.into_client_request()?;
    let Some(proxy) = proxy else {
        return connect_async(req).await;
    };
    let uri = req.uri().clone();
    let host = uri.host().ok_or_else(|| io_err("missing host in connect address".into()))?;
    let port = uri.port_u16().unwrap_or(if uri.scheme_str() == Some("wss") { 443 } else { 80 });
    let authority = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    let via_proxy = async {
        let stream = tunnel(&proxy, &authority).await?;
        client_async_tls(req, stream).await
    };
    tokio::time::timeout(limit, via_proxy).await.map_err(|_| WsError::Io(std::io::Error::new(std::io::ErrorKind::TimedOut, "proxy connect timed out")))?
}

pub(crate) async fn connect<R>(request: R) -> Result<(WsSocket, Response), WsError>
where
    R: IntoClientRequest + Unpin,
{
    let req = request.into_client_request()?;
    let uri = req.uri().clone();
    let scheme = uri.scheme_str().unwrap_or("wss");
    let host = uri.host().unwrap_or("");
    let port = uri.port_u16().unwrap_or(if scheme == "wss" { 443 } else { 80 });
    let proxy = resolve_proxy(cfg!(target_os = "linux"), scheme, host, port, |k| std::env::var(k).ok()).map_err(io_err)?;
    connect_via(req, proxy).await
}
