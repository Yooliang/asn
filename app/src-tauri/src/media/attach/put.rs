use std::time::Duration;

const PUT_TIMEOUT: Duration = Duration::from_secs(120);

pub async fn put(http: &reqwest::Client, url: &str, mime: &str, bytes: &[u8], waits: &[u64]) -> Result<(), String> {
    let mut tried = 0;
    loop {
        let sent = http.put(url).header("content-type", mime).timeout(PUT_TIMEOUT).body(bytes.to_vec()).send().await;
        let (why, flaky) = match sent.map(|r| r.status()) {
            Ok(s) if s.is_success() => return Ok(()),
            Ok(s) if tried > 0 && s.is_client_error() => return Ok(()),
            Ok(s) => (format!("上傳失敗（HTTP {}）", s.as_u16()), matches!(s.as_u16(), 502..=504)),
            Err(e) => {
                let flaky = !e.is_timeout();
                (format!("上傳失敗（{}）", crate::relay::net_err(e)), flaky)
            }
        };
        let Some(wait) = waits.get(tried).filter(|_| flaky) else { return Err(why) };
        tokio::time::sleep(Duration::from_millis(*wait)).await;
        tried += 1;
    }
}
