//! 下載用的薄薄一層：只讓流程看到「取一段文字」「下載到寫入器」兩件事，測試用假的就不必連網。
//! 真的那份不跟轉址（官方清單與執行檔都在同一個網域，轉走一律當失敗），並限制大小與時間。

use std::io::Write;
use std::time::Duration;

pub trait Fetch {
    /// 取一小段文字（版本號、清單）；超過 `max` 位元組當失敗
    fn get_text(&self, url: &str, max: u64) -> Result<String, String>;
    /// 下載到 `out`，回傳實際寫入的位元組數；超過 `max` 位元組當失敗
    fn download(&self, url: &str, out: &mut dyn Write, max: u64) -> Result<u64, String>;
}

pub struct RealFetch;

fn client_with(connect: Duration, total: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(connect)
        .timeout(total)
        .build()
        .map_err(|e| format!("無法建立下載連線：{e}"))
}

fn client() -> Result<reqwest::Client, String> {
    client_with(Duration::from_secs(20), Duration::from_secs(600))
}

/// 只查版本號用的短逾時連線（設定頁「已安裝的工具」查最新版，#1548）：整個請求最多 `LATEST_TIMEOUT`，卡住就當查不到，不拖住畫面。
/// 其餘行為與 `RealFetch` 完全相同（不跟轉址、限制大小、只做 GET）
pub struct TimedFetch;
pub const LATEST_TIMEOUT: Duration = Duration::from_secs(10);

impl Fetch for TimedFetch {
    fn get_text(&self, url: &str, max: u64) -> Result<String, String> {
        let mut buf: Vec<u8> = Vec::new();
        self.download(url, &mut buf, max)?;
        String::from_utf8(buf).map_err(|_| "官方回的內容不是文字".to_string())
    }

    fn download(&self, url: &str, out: &mut dyn Write, max: u64) -> Result<u64, String> {
        download_with(client_with(Duration::from_secs(5), LATEST_TIMEOUT), url, out, max)
    }
}

impl Fetch for RealFetch {
    fn get_text(&self, url: &str, max: u64) -> Result<String, String> {
        let mut buf: Vec<u8> = Vec::new();
        self.download(url, &mut buf, max)?;
        String::from_utf8(buf).map_err(|_| "官方回的內容不是文字".to_string())
    }

    fn download(&self, url: &str, out: &mut dyn Write, max: u64) -> Result<u64, String> {
        download_with(client(), url, out, max)
    }
}

/// 跟轉址、但只跟到名單上主機的 https（GitHub Release 的下載會轉到它自己的檔案主機，#2863 無視窗版自己更新）。
/// 名單以外的轉址一律當失敗；起點網址由呼叫端先用 `verified_install::url_allowed` 檢查
pub struct RedirectFetch(pub &'static [&'static str]);

/// 這個轉址目的地跟不跟：https、主機完全等於名單上的一個、沒帶帳密與連接埠
pub fn redirect_allowed(url: &reqwest::Url, hosts: &[&str]) -> bool {
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.port().is_none() && url.host_str().is_some_and(|h| hosts.contains(&h))
}

/// 下載失敗的原因是不是「那個位置沒有這個檔」（還沒發出）
pub fn is_missing(error: &str) -> bool {
    error.starts_with("官方下載網站回 404")
}

impl Fetch for RedirectFetch {
    fn get_text(&self, url: &str, max: u64) -> Result<String, String> {
        let mut buf: Vec<u8> = Vec::new();
        self.download(url, &mut buf, max)?;
        String::from_utf8(buf).map_err(|_| "官方回的內容不是文字".to_string())
    }

    fn download(&self, url: &str, out: &mut dyn Write, max: u64) -> Result<u64, String> {
        let hosts = self.0;
        let policy = reqwest::redirect::Policy::custom(move |a| if a.previous().len() < 5 && redirect_allowed(a.url(), hosts) { a.follow() } else { a.stop() });
        let c = reqwest::Client::builder().redirect(policy).connect_timeout(Duration::from_secs(20)).timeout(Duration::from_secs(600)).build().map_err(|e| format!("無法建立下載連線：{e}"));
        download_with(c, url, out, max)
    }
}

fn download_with(c: Result<reqwest::Client, String>, url: &str, out: &mut dyn Write, max: u64) -> Result<u64, String> {
    crate::rt::block_on(async {
        let c = c?;
        let mut resp = c.get(url).send().await.map_err(|e| format!("連不上官方下載網站：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("官方下載網站回 {}（網址不在預期內或服務暫時不可用）", resp.status().as_u16()));
        }
        let mut total: u64 = 0;
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("下載中斷：{e}"))? {
            total += chunk.len() as u64;
            if total > max {
                return Err("下載的內容比預期的大，已中止".to_string());
            }
            out.write_all(&chunk).map_err(|e| format!("寫入下載檔失敗：{e}"))?;
        }
        Ok(total)
    })
}
