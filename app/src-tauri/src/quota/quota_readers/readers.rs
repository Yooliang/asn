//! 實際去讀：HTTP 用戶端、Grok／MiniMax／agy 的讀取、逾時處理與結束子程序。
use super::*;

// ---------- 連網 ----------
pub(crate) fn client() -> Result<reqwest::Client, Failure> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(HTTP_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Failure::Other(crate::err_code::CONNECT_FAILED.into()))
}

pub(crate) async fn get_json(req: reqwest::RequestBuilder) -> Result<Value, Failure> {
    let resp = req.send().await.map_err(|_| Failure::Other(crate::err_code::CONNECT_FAILED.into()))?;
    let status = resp.status();
    if status == 401 || status == 403 {
        return Err(Failure::Auth);
    }
    if !status.is_success() {
        return Err(Failure::Other(format!("HTTP {}", status.as_u16())));
    }
    resp.json().await.map_err(|_| Failure::Other("回應格式不對".into()))
}

/// 回（窗, 重置時間格式認不得時的形狀）
pub(super) async fn read_grok(key: &str, now_ms: i64) -> Result<(Vec<Value>, Option<String>), Failure> {
    let req = client()?.get(GROK_URL).bearer_auth(key).header("x-xai-token-auth", "xai-grok-cli").header("user-agent", "asn-quota-reader");
    let v = get_json(req).await?;
    Ok((parse_grok(&v, now_ms), grok_reset_shape(&v)))
}

pub(super) async fn read_minimax(key: &str, now_ms: i64) -> Result<Vec<Value>, Failure> {
    let req = client()?.get(MINIMAX_URL).bearer_auth(key).header("user-agent", "asn-quota-reader");
    parse_minimax(&get_json(req).await?, now_ms)
}

pub(super) async fn read_agy(home: &Path, email: &str, now_ms: i64) -> Result<(), Failure> {
    let bin = crate::agent_tools::resolve_binary("agy").ok_or(Failure::Other("找不到 agy".into()))?;
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let args = ["-p", "/quota", "--output-format", "json", "--log-file", null];
    let out = run_with_timeout(bin.as_os_str(), &args, &[("AGY_CLI_DISABLE_AUTO_UPDATE", "true")], std::time::Duration::from_secs(AGY_TIMEOUT_SECS)).await?;
    if !out.status.success() {
        return Err(Failure::Other("結束碼不是 0".into()));
    }
    let line = agy_statusline(&String::from_utf8_lossy(&out.stdout), email).ok_or(Failure::Other("沒有回傳額度資料".into()))?;
    let reading = crate::gemini_quota::parse_statusline(&line, now_ms).ok_or(Failure::Other("沒有回傳額度資料".into()))?;
    crate::gemini_quota::record(home, &reading, now_ms).map(|_| ()).map_err(|_| Failure::Other("寫入失敗".into()))
}

/// 跑外部程式，逾時就收掉自己開的這一棵。`kill_on_drop` 只收得到直接的程序，
/// `resolve_binary` 可能回包裝腳本（npm 的 `.cmd`），底下還有子程序，所以要趁它還在時用 taskkill /T。
pub(super) async fn run_with_timeout(program: &std::ffi::OsStr, args: &[&str], envs: &[(&str, &str)], limit: std::time::Duration) -> Result<std::process::Output, Failure> {
    let child = tokio::process::Command::new(program)
        .args(args)
        .envs(envs.iter().copied())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .no_window()
        .spawn()
        .map_err(|_| Failure::Other("無法執行".into()))?;
    let pid = child.id();
    let wait = child.wait_with_output();
    tokio::pin!(wait);
    match tokio::time::timeout(limit, &mut wait).await {
        Ok(r) => r.map_err(|_| Failure::Other("無法執行".into())),
        Err(_) => {
            kill_tree(pid).await;
            Err(Failure::Other(crate::err_code::TIMED_OUT.into()))
        }
    }
}

#[cfg(windows)]
pub(super) async fn kill_tree(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    let pid = pid.to_string();
    let _ = tokio::process::Command::new("taskkill").no_window().args(["/PID", &pid, "/T", "/F"]).output().await;
}

#[cfg(not(windows))]
pub(super) async fn kill_tree(_pid: Option<u32>) {}

/// 這一輪要不要因為空記憶體不夠跳過 agy。讀不到就照跑，跟其他背景工作一樣。
pub(super) fn agy_paused(free_bytes: Option<u64>) -> bool {
    free_bytes.is_some_and(|b| b < AGY_PAUSE_BELOW_BYTES)
}

pub(super) fn modified_ms(path: &Path) -> Option<i64> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    t.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}
