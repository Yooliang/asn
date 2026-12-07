//! term-server 的 server 骨架：Unix socket 的建立（權限、殘留處理）、收連線（身分檢查、連線數上限、讀取逾時）、把請求分派給 `PtyBackend`。
//! 限流：`launch/cli_gate.rs` 管的是「同時幾條 wezterm cli、例行工作冷卻」，綁死 wezterm 子程序（`#![cfg(desktop)]`、依賴 `wezterm::RunOutput`），
//! 不能沿用；這裡的對象是本機連線，只做連線數上限。
use super::backend::PtyBackend;
use super::proto::{decode_request, encode_response, read_frame, write_frame, FrameError, Reply, Request, Response};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub const SOCK_NAME: &str = "term.sock";
pub const ALREADY_RUNNING: &str = "已有 term-server 在跑";
pub const TOO_MANY: &str = "連線太多，請稍後再試";
/// 同時最多幾條連線
pub const MAX_CONNS: usize = 8;
/// 一條連線多久沒收到完整訊框就關掉
pub const READ_TIMEOUT: Duration = Duration::from_secs(30);

/// `<ASN 資料夾>/term/`
pub fn term_dir(home: &Path) -> PathBuf {
    home.join("term")
}

pub fn sock_path(dir: &Path) -> PathBuf {
    dir.join(SOCK_NAME)
}

/// 本行程的有效使用者編號
pub fn my_uid() -> u32 {
    // SAFETY: geteuid 沒有參數、不會失敗、不碰記憶體
    unsafe { libc::geteuid() }
}

/// 身分檢查：對端使用者編號要等於自己的。獨立成純函式，接受連線的程式碼（`serve`）一定要呼叫它
pub fn peer_uid_allowed(peer: u32, mine: u32) -> bool {
    peer == mine
}

/// 身分檢查的型別（對端編號、自己的編號 → 放不放行）。測試可以注入別的，正式只用 `peer_uid_allowed`
pub type PeerCheck = Arc<dyn Fn(u32, u32) -> bool + Send + Sync>;

#[derive(Clone)]
pub struct ServerConfig {
    pub max_conns: usize,
    pub read_timeout: Duration,
    pub my_uid: u32,
    pub peer_check: PeerCheck,
}

impl ServerConfig {
    pub fn production() -> Self {
        ServerConfig { max_conns: MAX_CONNS, read_timeout: READ_TIMEOUT, my_uid: my_uid(), peer_check: Arc::new(peer_uid_allowed) }
    }
}

/// 建立 socket。
/// 權限怎麼避免 race：先把 `term/` 收成 0700（並確認真的是自己的、沒有別人的權限位），再在這個目錄裡 bind。
/// bind 出來的檔案權限看 umask，所以 bind 之後立刻改成 0600；這中間的空檔，別的使用者也進不了 0700 目錄，連不到
pub async fn bind(dir: &Path) -> Result<UnixListener, String> {
    std::fs::create_dir_all(dir).map_err(|e| fail("建不了 term 資料夾", &e))?;
    crate::private_fs::restrict_dir(dir);
    let md = std::fs::metadata(dir).map_err(|e| fail("讀不到 term 資料夾", &e))?;
    if md.uid() != my_uid() || md.permissions().mode() & 0o077 != 0 {
        return Err("term 資料夾不是只有本人能進（擁有者或權限不對），不啟動".into());
    }
    let path = sock_path(dir);
    if let Ok(m) = std::fs::symlink_metadata(&path) {
        if !m.file_type().is_socket() {
            return Err("term 資料夾裡的 term.sock 不是 socket，不動它，請自行檢查".into());
        }
        // 用連線測試判斷有沒有人在聽（不用 pid 檔）：連得上就是活的；被拒絕或找不到才是上次殘留
        match tokio::time::timeout(Duration::from_secs(1), UnixStream::connect(&path)).await {
            Ok(Ok(_)) => return Err(ALREADY_RUNNING.into()),
            Ok(Err(e)) if matches!(e.kind(), std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::NotFound) => {
                std::fs::remove_file(&path).map_err(|e| fail("清不掉上次殘留的 term.sock", &e))?;
            }
            Ok(Err(e)) => return Err(fail("連線測試失敗", &e)),
            Err(_) => return Err("連線測試逾時，對方可能卡住了，不刪它".into()),
        }
    }
    let listener = UnixListener::bind(&path).map_err(|e| fail("建不了 term.sock", &e))?;
    if let Err(e) = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)) {
        let _ = std::fs::remove_file(&path);
        return Err(fail("收不緊 term.sock 的權限", &e));
    }
    Ok(listener)
}

/// 白話給人看，原文寫 log
fn fail(what: &str, e: &std::io::Error) -> String {
    elog!("[term-server] {what}：{e}");
    format!("{what}（細節見 log）")
}

/// 收連線的迴圈，不會自己結束（要停就丟掉這個 future）。
/// 每條連線依序：身分檢查（不符就直接關，不回任何內容）→ 連線數上限（超過回「連線太多」再關）→ 另開工作處理請求
pub async fn serve(listener: UnixListener, backend: Arc<dyn PtyBackend>, cfg: ServerConfig) {
    let slots = Arc::new(Semaphore::new(cfg.max_conns));
    let cfg = Arc::new(cfg);
    loop {
        let (mut stream, _) = match listener.accept().await {
            Ok(x) => x,
            Err(e) => {
                elog!("[term-server] accept 失敗：{e}");
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }
        };
        // 內核回報的對端身分（SO_PEERCRED）；拿不到也當作不符
        let allowed = stream.peer_cred().map(|c| (cfg.peer_check)(c.uid(), cfg.my_uid)).unwrap_or(false);
        if !allowed {
            continue; // stream 在這裡被丟掉＝關閉，不回任何內容
        }
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            let msg = encode_response(&Response::err(TOO_MANY));
            let _ = tokio::time::timeout(Duration::from_secs(1), write_frame(&mut stream, &msg)).await;
            continue;
        };
        tokio::spawn(handle_conn(stream, backend.clone(), cfg.clone(), permit));
    }
}

async fn handle_conn(mut stream: UnixStream, backend: Arc<dyn PtyBackend>, cfg: Arc<ServerConfig>, _permit: OwnedSemaphorePermit) {
    loop {
        let body = match tokio::time::timeout(cfg.read_timeout, read_frame(&mut stream)).await {
            Err(_) => return reply_and_close(&mut stream, "太久沒有收到完整的訊息，已中斷連線").await,
            Ok(Err(FrameError::Closed)) => return,
            Ok(Err(e)) => return reply_and_close(&mut stream, &e.message()).await,
            Ok(Ok(b)) => b,
        };
        let req = match decode_request(&body) {
            Ok(r) => r,
            Err(m) => return reply_and_close(&mut stream, &m).await,
        };
        let b = backend.clone();
        let resp = tokio::task::spawn_blocking(move || dispatch(&*b, req)).await.unwrap_or_else(|e| {
            elog!("[term-server] 後端當掉：{e}");
            Response::err("終端服務內部出錯了（細節見 log）")
        });
        if write_frame(&mut stream, &encode_response(&resp)).await.is_err() {
            return;
        }
    }
}

async fn reply_and_close(stream: &mut UnixStream, message: &str) {
    let _ = tokio::time::timeout(Duration::from_secs(1), write_frame(stream, &encode_response(&Response::err(message)))).await;
}

/// 一個請求交給後端，結果包成回應
pub fn dispatch(b: &dyn PtyBackend, req: Request) -> Response {
    fn done(r: Result<(), String>) -> Response {
        r.map_or_else(Response::err, |_| Response::Ok(Reply::Done))
    }
    match req {
        Request::List => Response::Ok(Reply::Listed { items: b.list() }),
        Request::Spawn(spec) => b.spawn(spec).map_or_else(Response::err, |id| Response::Ok(Reply::Spawned { id })),
        Request::Send { id, data, paste } => done(b.send(&id, &data, paste)),
        Request::Text { id } => b.text(&id).map_or_else(Response::err, |text| Response::Ok(Reply::Text { text })),
        Request::Meta { id } => b.meta(&id).map_or_else(Response::err, |meta| Response::Ok(Reply::Meta { meta })),
        Request::Resize { id, cols, rows } => done(b.resize(&id, cols, rows)),
        Request::Kill { id } => done(b.kill(&id)),
    }
}
