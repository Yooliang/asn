use super::{is_uuid, same_host};
use crate::relay::Relay;
use serde_json::{json, Value};
use std::time::Duration;

pub const UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, PartialEq)]
pub struct Uploaded {
    pub id: String,
    pub expires_at: Value,
}

#[derive(Debug, PartialEq)]
pub enum UploadFail {
    Api(String),
    NoId,
    NoUrl,
    OffHost,
    PutNet(String),
    PutStatus(u16),
}

impl UploadFail {
    pub fn text(&self, explain: impl Fn(&str) -> String, put_label: &str) -> String {
        match self {
            UploadFail::Api(e) => explain(e),
            UploadFail::NoId => "ASN 沒有給附件編號".into(),
            UploadFail::NoUrl => "ASN 沒有給上傳網址".into(),
            UploadFail::OffHost => "上傳網址不在 ASN 的主機上，已取消".into(),
            UploadFail::PutNet(why) => crate::err_code::connect_failed(put_label, why),
            UploadFail::PutStatus(s) => format!("{put_label}失敗（HTTP {s}）"),
        }
    }
}

pub fn already_uploaded(status: u16, body: &str) -> bool {
    status == 409 || (status == 400 && body.contains("\"409\""))
}

pub async fn upload_one(relay: &Relay, http: &reqwest::Client, init: Value, mime: &str, bytes: &[u8], token: Option<&str>) -> Result<Uploaded, UploadFail> {
    let got = relay.api_resend("attach_init", Some(init), token).await.map_err(UploadFail::Api)?;
    let id = got.get("id").and_then(Value::as_str).filter(|s| is_uuid(s)).ok_or(UploadFail::NoId)?.to_string();
    let url = got.get("upload_url").and_then(Value::as_str).filter(|u| reqwest::Url::parse(u).is_ok()).ok_or(UploadFail::NoUrl)?;
    if !same_host(url, relay.base()) {
        return Err(UploadFail::OffHost);
    }
    put_bytes(relay.send_backoff_ms(), http, url, mime, bytes, UPLOAD_TIMEOUT).await?;
    relay.api_resend("attach_commit", Some(json!({ "id": id })), None).await.map_err(UploadFail::Api)?;
    Ok(Uploaded { id, expires_at: got.get("expires_at").cloned().unwrap_or(Value::Null) })
}

async fn put_bytes(backoff: &[u64], http: &reqwest::Client, url: &str, mime: &str, bytes: &[u8], timeout: Duration) -> Result<(), UploadFail> {
    let mut tries = 0;
    loop {
        let sent = http.put(url).header("content-type", mime).timeout(timeout).body(bytes.to_vec()).send().await;
        let (wait, why) = match sent {
            Ok(r) if r.status().is_success() => return Ok(()),
            Ok(r) => {
                let status = r.status().as_u16();
                let body = r.text().await.unwrap_or_default();
                if tries > 0 && already_uploaded(status, &body) {
                    return Ok(());
                }
                match backoff.get(tries) {
                    Some(ms) if matches!(status, 502..=504) => (*ms, format!("HTTP {status}")),
                    _ => return Err(UploadFail::PutStatus(status)),
                }
            }
            Err(e) => {
                let final_kind = e.is_timeout() || e.is_builder();
                let why = crate::relay::net_err(e);
                match backoff.get(tries) {
                    Some(ms) if !final_kind => (*ms, why),
                    _ => return Err(UploadFail::PutNet(why)),
                }
            }
        };
        elog!("附件上傳第 {} 次沒成功（{why}），{wait} 毫秒後再試", tries + 1);
        tokio::time::sleep(Duration::from_millis(wait)).await;
        tries += 1;
    }
}

#[path = "upload_retry_7948_tests.rs"]
#[cfg(test)]
mod retry_tests;
