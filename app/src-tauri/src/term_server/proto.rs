//! term-server 的協定：長度前綴訊框（4 位元組大端長度＋serde_json 內容），請求與回應的型別。
//! 資料型別沿用 `launch::term_port` 的 `TermListed`、`ViewMeta`，不另造一份。
use crate::env_table::EnvVars;
use crate::launch::term_port::{TermListed, ViewMeta};
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// 單筆訊框內容的上限（位元組）。
/// 比畫面文字上限（`view_frame::MAX_FRAME_BYTES` 128 KiB）和一次送字上限（`term_frame::INPUT_CALL_MAX_BYTES` 256 KiB）都大：
/// 內容是 JSON，一個跳脫字元（例如 Esc）會變成 6 個位元組，256 KiB 會裝不下帶顏色的畫面與大段貼上
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;

/// 開一個終端要的東西
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpawnSpec {
    pub title: String,
    pub cwd: String,
    pub argv: Vec<String>,
    pub env: EnvVars,
}

/// 請求。JSON 長相：`{"act":"send","id":"t1","data":"ls\r","paste":false}`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "act", rename_all = "snake_case")]
pub enum Request {
    List,
    Spawn(SpawnSpec),
    Send { id: String, data: String, paste: bool },
    Text { id: String },
    Meta { id: String },
    Resize { id: String, cols: u32, rows: u32 },
    Kill { id: String },
}

/// 成功時帶回的資料（一個動作一種）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Reply {
    Listed { items: Vec<TermListed> },
    Spawned { id: String },
    Text { text: String },
    Meta { meta: ViewMeta },
    /// Send、Resize、Kill 成功
    Done,
}

/// 回應。JSON 長相：`{"status":"ok","data":{"kind":"done"}}` 或 `{"status":"err","data":{"message":"…"}}`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", content = "data", rename_all = "snake_case")]
pub enum Response {
    Ok(Reply),
    Err { message: String },
}

impl Response {
    pub fn err(message: impl Into<String>) -> Self {
        Response::Err { message: message.into() }
    }
}

/// 讀訊框失敗的種類
#[derive(Debug, PartialEq, Eq)]
pub enum FrameError {
    /// 對方在訊框之間乾淨地斷線（不是錯誤，連線正常結束）
    Closed,
    /// 長度超過上限（內容一個位元組都不讀）
    TooLong(usize),
    /// 訊框只來了一半就斷線
    Truncated,
    /// 其他讀寫錯誤
    Io(String),
}

impl FrameError {
    /// 給對方看的白話
    pub fn message(&self) -> String {
        match self {
            FrameError::Closed => "連線已結束".into(),
            FrameError::TooLong(n) => format!("訊息太大（{n} 位元組，上限 {MAX_FRAME_BYTES}），已中斷連線"),
            FrameError::Truncated => "訊息只收到一半，已中斷連線".into(),
            FrameError::Io(e) => format!("讀取失敗：{e}"),
        }
    }
}

/// 讀一筆訊框的內容（不含長度前綴）。長度超過上限就回 `TooLong`，不配置、不讀內容
pub async fn read_frame<R: AsyncRead + Unpin>(r: &mut R) -> Result<Vec<u8>, FrameError> {
    let mut head = [0u8; 4];
    // 先讀第一個位元組，分辨「乾淨斷線」與「長度前綴只來一半」
    match r.read(&mut head[..1]).await {
        Ok(0) => return Err(FrameError::Closed),
        Ok(_) => {}
        Err(e) => return Err(FrameError::Io(e.to_string())),
    }
    read_exact_or(r, &mut head[1..]).await?;
    let n = u32::from_be_bytes(head) as usize;
    if n > MAX_FRAME_BYTES {
        return Err(FrameError::TooLong(n));
    }
    let mut body = vec![0u8; n];
    read_exact_or(r, &mut body).await?;
    Ok(body)
}

async fn read_exact_or<R: AsyncRead + Unpin>(r: &mut R, buf: &mut [u8]) -> Result<(), FrameError> {
    match r.read_exact(buf).await {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => Err(FrameError::Truncated),
        Err(e) => Err(FrameError::Io(e.to_string())),
    }
}

/// 寫一筆訊框；內容超過上限不寫（回 `TooLong`）
pub async fn write_frame<W: AsyncWrite + Unpin>(w: &mut W, body: &[u8]) -> Result<(), FrameError> {
    if body.len() > MAX_FRAME_BYTES {
        return Err(FrameError::TooLong(body.len()));
    }
    let mut out = Vec::with_capacity(4 + body.len());
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(body);
    w.write_all(&out).await.map_err(|e| FrameError::Io(e.to_string()))?;
    w.flush().await.map_err(|e| FrameError::Io(e.to_string()))
}

/// 把內容解成請求。壞 JSON 與不認得的動作分開講，方便給人看
pub fn decode_request(body: &[u8]) -> Result<Request, String> {
    let v: serde_json::Value = serde_json::from_slice(body).map_err(|_| "訊息不是正確的 JSON，已中斷連線".to_string())?;
    serde_json::from_value(v).map_err(|e| format!("不認得的動作，或欄位不對：{e}"))
}

/// 回應寫成內容；太大就改成錯誤回應，不讓對方收到超過上限的訊框
pub fn encode_response(resp: &Response) -> Vec<u8> {
    match serde_json::to_vec(resp) {
        Ok(b) if b.len() <= MAX_FRAME_BYTES => b,
        Ok(_) => encode_response(&Response::err("回應太大，傳不出去")),
        Err(e) => encode_response(&Response::err(format!("回應編碼失敗：{e}"))),
    }
}

/// client 端把收到的內容解成回應
pub fn decode_response_body(body: &[u8]) -> Result<Response, String> {
    serde_json::from_slice(body).map_err(|e| {
        elog!("[term-client] 回應解不開：{e}");
        "終端服務的回應看不懂".to_string()
    })
}
