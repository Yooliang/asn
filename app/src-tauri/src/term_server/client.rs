//! term-server 的 client 端：和 server 同一份編解碼（`proto`），連線、送請求、收回應，每一步都有逾時。
//! PR2-2 的 PtyTerms 會用它；錯誤一律是白話字串，原文寫 log。
use super::proto::{decode_response_body, read_frame, write_frame, Request, Response};
use std::path::Path;
use std::time::Duration;
use tokio::net::UnixStream;

pub struct Client {
    stream: UnixStream,
    timeout: Duration,
}

impl Client {
    pub async fn connect(path: &Path, timeout: Duration) -> Result<Client, String> {
        match tokio::time::timeout(timeout, UnixStream::connect(path)).await {
            Ok(Ok(stream)) => Ok(Client { stream, timeout }),
            Ok(Err(e)) => {
                elog!("[term-client] 連不上 {}：{e}", path.display());
                Err("連不上終端服務，它可能沒有在跑".into())
            }
            Err(_) => Err("連終端服務逾時".into()),
        }
    }

    /// 送一個請求、等一個回應。失敗後這條連線就不能再用（server 會關掉它），要重新 `connect`
    pub async fn call(&mut self, req: &Request) -> Result<Response, String> {
        let body = serde_json::to_vec(req).map_err(|e| format!("請求編碼失敗：{e}"))?;
        let t = self.timeout;
        let io = async {
            write_frame(&mut self.stream, &body).await.map_err(|e| e.message())?;
            read_frame(&mut self.stream).await.map_err(|e| e.message())
        };
        let raw = tokio::time::timeout(t, io).await.map_err(|_| "終端服務太久沒有回應".to_string())??;
        decode_response_body(&raw)
    }
}

/// 連線、送一個請求、收回應、斷線
pub async fn call_once(path: &Path, req: &Request, timeout: Duration) -> Result<Response, String> {
    Client::connect(path, timeout).await?.call(req).await
}
