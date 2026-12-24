use serde::Serialize;
use std::time::Duration;

#[path = "media/image_uri.rs"]
pub mod image_uri;

const SITE: &str = "https://relay.myasn.app";
const CONTENT_PATH: &str = "/explore/content.json";
const IMAGE_DIR: &str = "/explore/img/";
const MAX_CONTENT: usize = 256 * 1024;
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ETAG: usize = 200;

#[derive(Debug, PartialEq, Serialize)]
pub struct Content {
    same: bool,
    etag: String,
    text: String,
}

struct Got {
    etag: String,
    bytes: Vec<u8>,
}

fn client(https_only: bool, timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())
}

fn etag_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= MAX_ETAG && s.bytes().all(|b| (0x21..0x7f).contains(&b))
}

async fn get(client: &reqwest::Client, url: &str, etag: Option<&str>, max: usize) -> Result<Option<Got>, String> {
    let mut req = client.get(url);
    if let Some(tag) = etag.filter(|t| etag_ok(t)) {
        req = req.header(reqwest::header::IF_NONE_MATCH, tag);
    }
    let mut resp = req.send().await.map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(None);
    }
    if resp.status() != reqwest::StatusCode::OK {
        return Err(format!("狀態碼 {}", resp.status()));
    }
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Err("內容太大".into());
    }
    let etag = resp.headers().get(reqwest::header::ETAG).and_then(|v| v.to_str().ok()).filter(|t| etag_ok(t)).unwrap_or_default().to_string();
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > max {
            return Err("內容太大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some(Got { etag, bytes }))
}

async fn content(client: &reqwest::Client, url: &str, etag: Option<&str>) -> Result<Content, String> {
    let Some(got) = get(client, url, etag, MAX_CONTENT).await? else {
        return Ok(Content { same: true, etag: String::new(), text: String::new() });
    };
    let text = String::from_utf8(got.bytes).map_err(|_| "內容不是文字".to_string())?;
    Ok(Content { same: false, etag: got.etag, text })
}

fn image_url(path: &str) -> Option<String> {
    let name = path.strip_prefix(IMAGE_DIR)?;
    let stem = name.strip_suffix(".webp").or_else(|| name.strip_suffix(".png"))?;
    let ok = !stem.is_empty()
        && stem.len() <= 61
        && stem.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'));
    ok.then(|| format!("{SITE}{path}"))
}

#[tauri::command]
pub async fn explore_fetch(etag: Option<String>) -> Result<Content, String> {
    content(&client(true, TIMEOUT)?, &format!("{SITE}{CONTENT_PATH}"), etag.as_deref()).await
}

#[tauri::command]
pub async fn explore_image(path: String) -> Result<String, String> {
    let url = image_url(&path).ok_or("圖檔的路徑不對")?;
    let got = get(&client(true, TIMEOUT)?, &url, None, image_uri::MAX_IMAGE_BYTES).await?.ok_or("沒有圖檔")?;
    image_uri::image_data_uri(&got.bytes).ok_or_else(|| "圖檔不是 png 或 webp".to_string())
}

#[cfg(test)]
#[path = "explore/tests.rs"]
mod tests;
