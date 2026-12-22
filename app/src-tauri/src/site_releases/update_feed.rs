use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const LINUX_KEY: &str = "linux-x86_64";
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_BODY: usize = 64 * 1024;
static CACHE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

pub fn feed_url() -> Result<String, String> {
    let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).map_err(|e| format!("tauri.conf.json：{e}"))?;
    conf["plugins"]["updater"]["endpoints"][0].as_str().map(str::to_string).ok_or_else(|| "tauri.conf.json 沒有更新器網址".to_string())
}

pub fn parse_feed(body: &Value) -> Option<Value> {
    let version = body.get("version").and_then(Value::as_str).filter(|v| super::valid_version(v))?;
    let linux = body.get("platforms").and_then(|p| p.get(LINUX_KEY)).is_some_and(Value::is_object);
    Some(json!({ "version": version, "linux": linux }))
}

async fn fetch() -> Result<Value, String> {
    let res = reqwest::Client::new()
        .get(feed_url()?)
        .header("accept", "application/json")
        .header("cache-control", "no-cache")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("{}：{e}", crate::err_code::CONNECT_FAILED))?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let text = res.text().await.map_err(|e| format!("回應讀不到：{e}"))?;
    if text.len() > MAX_BODY {
        return Err(format!("回應太大：{} 位元組", text.len()));
    }
    let body: Value = serde_json::from_str(&text).map_err(|e| format!("回應讀不懂：{e}"))?;
    parse_feed(&body).ok_or_else(|| "latest.json 讀不出版號".to_string())
}

fn cached(now: Instant) -> Option<Value> {
    let g = CACHE.lock().ok()?;
    g.as_ref().filter(|(at, _)| now.duration_since(*at) < CACHE_TTL).map(|(_, v)| v.clone())
}

#[cfg_attr(feature = "gui", tauri::command)]
pub async fn update_feed() -> Option<Value> {
    if let Some(v) = cached(Instant::now()) {
        return Some(v);
    }
    match fetch().await {
        Ok(v) => {
            if let Ok(mut g) = CACHE.lock() {
                *g = Some((Instant::now(), v.clone()));
            }
            Some(v)
        }
        Err(e) => {
            elog!("[ASN] 更新器的 latest.json 讀取失敗：{e}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE_LATEST: &str = include_str!("../../../../site_official/public/update/latest.json");

    #[test]
    fn 官網的_latest_json_原樣解析出版號與_linux_項() {
        let body: Value = serde_json::from_str(SITE_LATEST).unwrap();
        let want = body["version"].as_str().unwrap().to_string();
        let has_linux = body["platforms"][LINUX_KEY].is_object();
        assert_eq!(parse_feed(&body), Some(json!({ "version": want, "linux": has_linux })));
    }

    #[test]
    fn 只有電腦版項目時_linux_為_false() {
        let mut body: Value = serde_json::from_str(SITE_LATEST).unwrap();
        body["version"] = json!("0.4.3");
        body["platforms"].as_object_mut().unwrap().remove(LINUX_KEY);
        assert!(body["platforms"]["windows-x86_64"].is_object());
        assert_eq!(parse_feed(&body), Some(json!({ "version": "0.4.3", "linux": false })));
        body["platforms"][LINUX_KEY] = json!({ "signature": "s", "url": "https://myasn.app/update/ASN_0.4.3_amd64.AppImage" });
        assert_eq!(parse_feed(&body), Some(json!({ "version": "0.4.3", "linux": true })));
        body["platforms"][LINUX_KEY] = json!("不是物件");
        assert_eq!(parse_feed(&body), Some(json!({ "version": "0.4.3", "linux": false })));
    }

    #[test]
    fn 版號不對或形狀不對回_none() {
        for bad in [json!({ "version": "v0.4.3", "platforms": {} }), json!({ "version": "0.4", "platforms": {} }), json!({ "platforms": {} }), json!({ "version": 4 }), json!([]), json!(null), json!("0.4.3")] {
            assert_eq!(parse_feed(&bad), None, "{bad}");
        }
    }

    #[test]
    fn 網址取自更新器設定_與電腦版更新器同一份() {
        let conf: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(feed_url().unwrap(), conf["plugins"]["updater"]["endpoints"][0].as_str().unwrap());
        assert!(feed_url().unwrap().starts_with("https://"));
    }

    #[cfg(desktop)]
    #[test]
    fn 網址與無視窗版自我更新讀的是同一份() {
        assert_eq!(feed_url().unwrap(), crate::self_update::Source::official().unwrap().latest_url);
    }

    #[test]
    fn linux_項的鍵與發版腳本同一個() {
        let names = include_str!("../../../../release/linux_latest_lib.mjs");
        assert!(names.contains(&format!("export const LINUX_PLATFORM = '{LINUX_KEY}'")));
    }
}
