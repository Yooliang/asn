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
    first_region(&MINIMAX_URLS, |url| async move {
        let req = client()?.get(url).bearer_auth(key).header("user-agent", "asn-quota-reader");
        parse_minimax(&get_json(req).await?, now_ms)
    })
    .await
}

pub(super) async fn first_region<T, Fut>(urls: &[&'static str], read: impl Fn(&'static str) -> Fut) -> Result<T, Failure>
where
    Fut: std::future::Future<Output = Result<T, Failure>>,
{
    let mut told = Failure::Auth;
    for url in urls {
        match read(url).await {
            Err(Failure::Auth) => {}
            Err(f) if told == Failure::Auth || (told == Failure::WrongKey && f != Failure::WrongKey) => told = f,
            Err(_) => {}
            ok => return ok,
        }
    }
    Err(told)
}

pub(super) async fn read_agy(home: &Path, bin: &Path, now_ms: i64) -> Result<(), Failure> {
    read_agy_with(home, now_ms, |log| async move {
        let args = ["--log-file".into(), log.into_os_string(), std::ffi::OsString::from("usage"), "--json".into()];
        run_with_timeout(bin.as_os_str(), &args, &[("AGY_CLI_DISABLE_AUTO_UPDATE", "true")], std::time::Duration::from_secs(AGY_TIMEOUT_SECS)).await
    })
    .await
}

/// 跑外部程式，逾時就收掉自己開的這一棵。`kill_on_drop` 只收得到直接的程序，
/// `resolve_binary` 可能回包裝腳本（npm 的 `.cmd`），底下還有子程序，所以要趁它還在時用 taskkill /T。
pub(super) async fn run_with_timeout<A: AsRef<std::ffi::OsStr>>(program: &std::ffi::OsStr, args: &[A], envs: &[(&str, &str)], limit: std::time::Duration) -> Result<std::process::Output, Cut> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .envs(envs.iter().copied())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .no_window();
    #[cfg(unix)]
    crate::bridge::orphans::lead_own_group(&mut command);
    let mut child = command.spawn().map_err(|_| Failure::Other("無法執行".into()))?;
    #[cfg(unix)]
    let group = crate::bridge::orphans::OwnGroup::of(&child);
    let pid = child.id();
    let (mut out_pipe, mut err_pipe) = (child.stdout.take(), child.stderr.take());
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    let ended = tokio::time::timeout(limit, async {
        let exit = async {
            #[cfg(unix)]
            group.exit(&mut child).await;
            #[cfg(not(unix))]
            let _ = child.wait().await;
        };
        tokio::join!(drain(&mut out_pipe, &mut stdout), drain(&mut err_pipe, &mut stderr), exit);
    })
    .await;
    if ended.is_err() {
        #[cfg(unix)]
        group.finish().await;
        kill_tree(pid).await;
    }
    #[cfg(unix)]
    group.release();
    let status = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
    match (ended, status) {
        (Ok(()), Ok(Ok(status))) => Ok(std::process::Output { status, stdout, stderr }),
        (Ok(()), _) => Err(Failure::Other("無法執行".into()).into()),
        (Err(_), _) => Err(Cut { failure: Failure::Other(crate::err_code::TIMED_OUT.into()), stdout, stderr }),
    }
}

pub(super) struct Cut {
    pub(super) failure: Failure,
    pub(super) stdout: Vec<u8>,
    pub(super) stderr: Vec<u8>,
}

impl From<Failure> for Cut {
    fn from(failure: Failure) -> Self {
        Cut { failure, stdout: Vec::new(), stderr: Vec::new() }
    }
}

async fn drain<R: tokio::io::AsyncRead + Unpin>(pipe: &mut Option<R>, into: &mut Vec<u8>) {
    use tokio::io::AsyncReadExt;
    let Some(pipe) = pipe else { return };
    let mut chunk = [0u8; 4096];
    while let Ok(n @ 1..) = pipe.read(&mut chunk).await {
        into.extend_from_slice(&chunk[..n]);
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
