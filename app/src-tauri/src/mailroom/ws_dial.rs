use hyper_util::client::proxy::matcher::{Intercept, Matcher};
use std::io::{Error as IoError, ErrorKind};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Response;
use tokio_tungstenite::tungstenite::http::Uri;
use tokio_tungstenite::tungstenite::Error;
use tokio_tungstenite::{client_async_tls, connect_async, MaybeTlsStream, WebSocketStream};

type Dialed = (WebSocketStream<MaybeTlsStream<TcpStream>>, Response);

const MAX_ANSWER: usize = 8 * 1024;
const PROXY_WAIT: Duration = if cfg!(test) { Duration::from_secs(2) } else { Duration::from_secs(20) };

pub async fn dial(req: impl IntoClientRequest + Unpin) -> Result<Dialed, Error> {
    dial_via(req, &Matcher::from_system()).await
}

async fn dial_via(req: impl IntoClientRequest + Unpin, proxies: &Matcher) -> Result<Dialed, Error> {
    let req = req.into_client_request()?;
    let Some((proxy, to)) = way(proxies, req.uri()) else { return connect_async(req).await };
    let through = async { client_async_tls(req, tunnel(&proxy, &to).await.map_err(Error::Io)?).await };
    tokio::time::timeout(PROXY_WAIT, through).await.unwrap_or_else(|_| Err(Error::Io(ErrorKind::TimedOut.into())))
}

fn way(proxies: &Matcher, uri: &Uri) -> Option<(Intercept, String)> {
    let (scheme, port) = if uri.scheme_str()? == "wss" { ("https", 443) } else { ("http", 80) };
    let host = uri.host()?;
    if host == "localhost" || host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback()) {
        return None;
    }
    let to = format!("{host}:{}", uri.port_u16().unwrap_or(port));
    let proxy = proxies.intercept(&format!("{scheme}://{to}/").parse().ok()?)?;
    (proxy.uri().scheme_str() == Some("http")).then_some((proxy, to))
}

async fn tunnel(proxy: &Intercept, to: &str) -> std::io::Result<TcpStream> {
    let host = proxy.uri().host().unwrap_or("").trim_matches(['[', ']']);
    let mut s = TcpStream::connect((host, proxy.uri().port_u16().unwrap_or(80))).await?;
    let mut ask = format!("CONNECT {to} HTTP/1.1\r\nHost: {to}\r\n").into_bytes();
    if let Some(auth) = proxy.basic_auth() {
        ask.extend_from_slice(b"Proxy-Authorization: ");
        ask.extend_from_slice(auth.as_bytes());
        ask.extend_from_slice(b"\r\n");
    }
    ask.extend_from_slice(b"\r\n");
    s.write_all(&ask).await?;
    let mut answer = vec![];
    while !answer.ends_with(b"\r\n\r\n") {
        if answer.len() >= MAX_ANSWER {
            return Err(IoError::other("proxy answer too long"));
        }
        answer.push(s.read_u8().await?);
    }
    let first = String::from_utf8_lossy(&answer);
    let code = first.split_whitespace().nth(1).unwrap_or("");
    if !(code.len() == 3 && code.starts_with('2')) {
        return Err(IoError::other(format!("proxy said {code}")));
    }
    Ok(s)
}

#[cfg(test)]
#[path = "ws_dial_tests.rs"]
mod tests;
