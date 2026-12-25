//! 子程序的「一行一則 JSON」雙向通道（ACP 與 Codex app-server 共用）。
//! 行程管理：spawn（無視窗、乾淨環境）、
//! 一行一則 JSON 的請求／回應配對與逾時、伺服器主動送來的通知／請求交給 `on_incoming`、行程結束時讓等待中的請求失敗。
//! 不依賴任何 AI 的細節，也不知道橋；測試用 node 寫的假程式驅動它。
use crate::bridge::orphans::{lead_own_group, OwnGroup};
use crate::nowin::NoWindow;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader}; // stderr 仍用 lines()
use tokio::sync::{mpsc, oneshot, Notify};

pub type Log = Arc<dyn Fn(String) + Send + Sync>;

/// 行程結束之後，等 stdout／stderr 讀完的上限（#752）。行程結束的處理不能比「最後一行輸出」和 stderr 尾巴更早：
/// agy 登入失效時是「先寫 status=ERROR 的結果、再結束」，兩個讀取任務與等行程的任務各自排程，負載高時行程結束先被處理，
/// 結果被忽略、stderr 尾巴也還沒讀進來，登入失效就被判成 crash（不通知本人、不引導登入、不自動重開）。
/// 子程序自己結束了、卻把管線留給還活著的孫行程時，管線不會 EOF：只等到上限，逾時照舊往下走，不卡住
const DRAIN_MAX: std::time::Duration = std::time::Duration::from_millis(1500);

#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub message: String,
    pub code: Option<i64>,
}

/// 一行解析不了的輸出：只描述它，不帶內容（可能含檔案內容或路徑）
#[derive(Debug, Clone, PartialEq)]
pub struct UnparsedLine {
    /// 第幾行（從 1 起，含空行）
    pub line_no: usize,
    /// 去掉頭尾空白後的字元數
    pub len: usize,
    /// 錯誤類別（白話）
    pub kind: &'static str,
}

/// serde_json 錯誤的類別（只回固定字串，不帶原文）。巢狀超過 128 層會報 recursion limit
fn parse_error_kind(e: &serde_json::Error) -> &'static str {
    if e.to_string().contains("recursion limit") {
        return "巢狀超過深度上限";
    }
    match e.classify() {
        serde_json::error::Category::Eof => "內容被截斷",
        serde_json::error::Category::Syntax => "語法錯誤",
        serde_json::error::Category::Data => "資料型別不符",
        serde_json::error::Category::Io => "讀取錯誤",
    }
}

fn log_unparsed(log: &Log, u: &UnparsedLine) {
    log(format!("輸出第 {} 行解析不了（長度 {}，{}），已略過", u.line_no, u.len, u.kind));
}

/// 解析不了的一行：一律記 log；`notify`（有 on_json_line）且呼叫端給了 on_unparsed_line 才通知。標準模式不通知，行為不變（只記 log）
fn report_unparsed(log: &Log, bad: &Option<Arc<dyn Fn(UnparsedLine) + Send + Sync>>, notify: bool, u: UnparsedLine) {
    log_unparsed(log, &u);
    if notify {
        if let Some(b) = bad {
            b(u);
        }
    }
}

/// 逐位元組讀行：某一行不是有效的文字編碼時，照樣當成「解析不了的一行」處理並繼續讀後面的行。
/// 讀到檔尾回 None；讀取本身出錯回 Some((出錯的行號, 錯誤))
async fn read_output_lines<R, T, B>(out: R, mut on_text: T, mut on_bad: B) -> Option<(usize, std::io::Error)>
where
    R: tokio::io::AsyncRead + Unpin,
    T: FnMut(usize, &str),
    B: FnMut(UnparsedLine),
{
    let mut reader = BufReader::new(out);
    let mut buf: Vec<u8> = Vec::new();
    let mut line_no = 0usize;
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) => return None,
            Ok(_) => {
                line_no += 1;
                match std::str::from_utf8(&buf) {
                    Ok(s) => on_text(line_no, s),
                    // 只看原始位元組是不是合法 UTF-8；合法的（含字面上的替換字元 U+FFFD）照常處理。這一類的長度以位元組計
                    Err(_) => on_bad(UnparsedLine { line_no, len: buf.trim_ascii().len(), kind: "不是有效的文字編碼" }),
                }
            }
            Err(e) => return Some((line_no + 1, e)),
        }
    }
}

/// 處理 stdout：逐行讀、逐行處理；讀取本身出錯就走 `on_read_failed`（記 log、通知、結束行程）
async fn drain_stdout<R: tokio::io::AsyncRead + Unpin>(
    out: R,
    r: Rpc,
    inc: Arc<dyn Fn(Rpc, Value) + Send + Sync>,
    raw: Option<Arc<dyn Fn(Value) + Send + Sync>>,
    bad: Option<Arc<dyn Fn(UnparsedLine) + Send + Sync>>,
    log: Log,
) {
    let failed = read_output_lines(
        out,
        |line_no, l| {
            let l = l.trim();
            if l.is_empty() {
                return;
            }
            match &raw {
                Some(f) => match serde_json::from_str::<Value>(l) {
                    Ok(v) => f(v),
                    Err(e) => report_unparsed(&log, &bad, true, UnparsedLine { line_no, len: l.chars().count(), kind: parse_error_kind(&e) }),
                },
                None => r.on_line(l, &inc, &log, line_no),
            }
        },
        |u| report_unparsed(&log, &bad, raw.is_some(), u),
    )
    .await;
    if let Some((line_no, e)) = failed {
        r.on_read_failed(&log, &bad, line_no, &e);
    }
}

pub struct SpawnOpts {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// 子程序的完整環境（呼叫端已過濾；這裡一律先 env_clear 再套用）
    pub env: Vec<(String, String)>,
    /// 送出的訊息是否帶 "jsonrpc":"2.0"（ACP 帶，Codex app-server 不帶）
    pub jsonrpc: bool,
    pub log: Log,
    /// 伺服器主動送來的通知或請求（有 method 欄位的訊息）
    pub on_incoming: Arc<dyn Fn(Rpc, Value) + Send + Sync>,
    /// 行程自己結束了（被 stop() 停掉的不呼叫）。參數是原因文字
    pub on_exit: Arc<dyn Fn(String) + Send + Sync>,
    /// 有值＝每一行（已解析成 JSON）都直接交給它，不做請求／回應配對（agy 原生 stream-json 用）
    pub on_json_line: Option<Arc<dyn Fn(Value) + Send + Sync>>,
    /// 有 `on_json_line` 時，解析不了的那一行交給它（只有行號、長度、錯誤類別，不含行內容）。
    /// 解析不了的行沒經過任何檢查，呼叫端要自己決定怎麼處理；不給就只記 log
    pub on_unparsed_line: Option<Arc<dyn Fn(UnparsedLine) + Send + Sync>>,
    /// 行程確實結束後一定呼叫（含被 stop 停掉的）：記錄 PID 的帳本在這裡劃掉
    pub on_end: Option<Arc<dyn Fn() + Send + Sync>>,
}

struct Inner {
    tx: Mutex<Option<mpsc::UnboundedSender<String>>>,
    pending: Mutex<HashMap<u64, (String, oneshot::Sender<Result<Value, RpcError>>)>>,
    next: AtomicU64,
    alive: AtomicBool,
    stopped: AtomicBool,
    pid: u32,
    stderr_tail: Mutex<Vec<String>>,
    jsonrpc: bool,
    kill: Notify,
    /// 強制結束時連子孫一起收（停止流程用；絆線要的是「立刻」，不走這條）
    kill_tree: AtomicBool,
    /// 子程序自己的群組（Linux／macOS 是 process group，Windows 是 Job）：停止時整組收
    group: OwnGroup,
}

#[derive(Clone)]
pub struct Rpc(Arc<Inner>);

pub(crate) fn command_name(command: &str) -> String {
    std::path::Path::new(command).file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| command.to_string())
}

fn why_not_spawned(e: &std::io::Error, cwd: &std::path::Path, command: &str) -> String {
    match e.kind() {
        _ if !cwd.is_dir() => "工作資料夾不見了（可能改了名字、搬走或刪掉），放回原來的位置就會自己恢復".into(),
        std::io::ErrorKind::NotFound => format!("這台電腦找不到 {}，裝好以後會自己恢復", command_name(command)),
        _ => e.to_string(),
    }
}

impl Rpc {
    pub fn spawn(o: SpawnOpts) -> Result<Rpc, String> {
        let mut cmd = tokio::process::Command::new(&o.command);
        cmd.no_window()
            .args(&o.args)
            .current_dir(&o.cwd)
            .env_clear()
            .envs(o.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        lead_own_group(&mut cmd);
        let mut child = crate::agent_setup::proc::spawn_retrying_busy(|| cmd.spawn()).map_err(|e| why_not_spawned(&e, &o.cwd, &o.command))?;
        let pid = child.id().unwrap_or(0);
        let group = OwnGroup::of(&child);
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let inner = Arc::new(Inner {
            tx: Mutex::new(Some(tx)),
            pending: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
            alive: AtomicBool::new(true),
            stopped: AtomicBool::new(false),
            pid,
            stderr_tail: Mutex::new(vec![]),
            jsonrpc: o.jsonrpc,
            kill: Notify::new(),
            kill_tree: AtomicBool::new(false),
            group,
        });
        let rpc = Rpc(inner.clone());
        let mut stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        // 寫入：寫不進去（對方已結束）就靜默放棄，結束由 wait 任務處理
        crate::rt::spawn(async move {
            while let Some(line) = rx.recv().await {
                let Some(s) = stdin.as_mut() else { break };
                if s.write_all(line.as_bytes()).await.is_err() || s.flush().await.is_err() {
                    break;
                }
            }
            drop(stdin); // 通道關了＝乾淨結束：關 stdin 讓對方自己收尾
        });
        // 讀取任務讀到檔尾（或讀不下去）就通知一聲，等行程的任務靠它知道「輸出讀完了」（#752）
        let mut drains: Vec<oneshot::Receiver<()>> = Vec::new();
        if let Some(out) = stdout {
            let (r, inc, raw) = (rpc.clone(), o.on_incoming.clone(), o.on_json_line.clone());
            let (bad, log) = (o.on_unparsed_line.clone(), o.log.clone());
            let (done_tx, done_rx) = oneshot::channel::<()>();
            drains.push(done_rx);
            crate::rt::spawn(async move {
                drain_stdout(out, r, inc, raw, bad, log).await;
                let _ = done_tx.send(());
            });
        }
        if let Some(err) = stderr {
            let (r, log) = (rpc.clone(), o.log.clone());
            let (done_tx, done_rx) = oneshot::channel::<()>();
            drains.push(done_rx);
            crate::rt::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                let mut n = 0;
                while let Ok(Some(l)) = lines.next_line().await {
                    let t: String = l.trim().chars().take(300).collect();
                    if t.is_empty() {
                        continue;
                    }
                    {
                        let mut g = r.0.stderr_tail.lock().unwrap();
                        g.push(t.clone());
                        let extra = g.len().saturating_sub(5);
                        g.drain(..extra);
                    }
                    if n < 8 {
                        log(format!("stderr: {t}"));
                    }
                    n += 1;
                }
                let _ = done_tx.send(());
            });
        }
        let (r, on_exit, on_end) = (rpc.clone(), o.on_exit.clone(), o.on_end.clone());
        crate::rt::spawn(async move {
            let group = r.0.group.clone();
            let why = tokio::select! {
                // 只看結束、先不回收：是我們叫它停的話，它留下的子孫要趁群組編號還是自己的時候收掉
                _ = group.exit(&mut child) => {
                    if r.0.stopped.load(Ordering::SeqCst) {
                        group.finish().await;
                    }
                    group.release();
                    match child.wait().await { Ok(s) => format!("行程結束了（code={}）", s.code().map(|c| c.to_string()).unwrap_or_else(|| "?".into())), Err(e) => format!("行程結束了：{e}") }
                }
                _ = r.0.kill.notified() => {
                    // 停止流程：只結束自己啟動並記下的這個 PID 與它的子孫（Windows 上 codex 是 node 包著原生程式）
                    let tree = r.0.kill_tree.load(Ordering::SeqCst);
                    if tree {
                        let pid = r.0.pid;
                        let _ = tokio::task::spawn_blocking(move || crate::bridge::orphans::kill_tree(pid)).await;
                        group.terminate();
                    }
                    // 根照舊立刻強制結束（絆線要的是立刻）；群組裡其他的給寬限
                    let _ = child.start_kill();
                    if tree {
                        group.finish().await;
                    }
                    group.release();
                    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), child.wait()).await;
                    "被停止了".to_string()
                }
            };
            // 行程已經結束：「還活著嗎」和 PID 帳本都跟輸出無關，馬上處理，不等讀取
            // （別人要判斷「這個驅動還能不能用」、帳本要劃掉，不該因為我們在等輸出而晚知道）
            r.0.alive.store(false, Ordering::SeqCst);
            if let Some(f) = on_end {
                f();
            }
            // 再等 stdout／stderr 讀完（有上限）：最後一行輸出與 stderr 尾巴要在下面的 fail_all／on_exit 之前處理完（#752）
            for d in drains {
                let _ = tokio::time::timeout(DRAIN_MAX, d).await;   // 逾時或對方已丟掉都照舊往下走
            }
            r.0.tx.lock().unwrap().take();
            let stopped = r.0.stopped.load(Ordering::SeqCst);
            r.fail_all(RpcError { message: if stopped { "被停止了".into() } else { why.clone() }, code: None });
            if !stopped {
                on_exit(why);
            }
        });
        Ok(rpc)
    }

    pub fn pid(&self) -> u32 {
        self.0.pid
    }
    pub fn alive(&self) -> bool {
        self.0.alive.load(Ordering::SeqCst)
    }
    /// 最近幾行 stderr（判斷是不是沒登入用）
    pub fn stderr_tail(&self) -> Vec<String> {
        self.0.stderr_tail.lock().unwrap().clone()
    }

    /// 讀輸出時出了讀取錯誤（不是編碼問題）：後面的輸出再也收不到，沒有檢查就不能讓行程繼續跑。
    /// 記 log、通知呼叫端（類別「讀取失敗」），並結束行程與它的子孫（行程結束後照常走 on_exit）
    fn on_read_failed(&self, log: &Log, bad: &Option<Arc<dyn Fn(UnparsedLine) + Send + Sync>>, line_no: usize, e: &std::io::Error) {
        log(format!("輸出第 {line_no} 行讀取失敗（{e}），結束行程"));
        if let Some(b) = bad {
            b(UnparsedLine { line_no, len: 0, kind: "讀取失敗" });
        }
        self.0.group.begin_stop();
        self.0.kill_tree.store(true, Ordering::SeqCst);
        self.0.kill.notify_one();
    }

    fn fail_all(&self, e: RpcError) {
        let all: Vec<_> = self.0.pending.lock().unwrap().drain().collect();
        for (_, (_, tx)) in all {
            let _ = tx.send(Err(e.clone()));
        }
    }

    /// 標準 JSON-RPC 模式：解析不了的行只記 log、照舊略過（權限請求要回覆才會執行，沒解析到＝沒回覆＝不會執行，不放行任何動作）
    fn on_line(&self, line: &str, inc: &Arc<dyn Fn(Rpc, Value) + Send + Sync>, log: &Log, line_no: usize) {
        let m = match serde_json::from_str::<Value>(line) {
            Ok(m) => m,
            Err(e) => {
                log_unparsed(log, &UnparsedLine { line_no, len: line.chars().count(), kind: parse_error_kind(&e) });
                return;
            }
        };
        if m.get("method").is_some() {
            inc(self.clone(), m);
            return;
        }
        let Some(id) = m.get("id").and_then(Value::as_u64) else { return };
        let Some((method, tx)) = self.0.pending.lock().unwrap().remove(&id) else { return };
        let r = match m.get("error") {
            Some(e) if !e.is_null() => {
                let msg = e.get("message").and_then(Value::as_str).map(String::from).unwrap_or_else(|| e.to_string());
                Err(RpcError { message: format!("{method}: {msg}"), code: e.get("code").and_then(Value::as_i64) })
            }
            _ => Ok(m.get("result").cloned().unwrap_or(Value::Null)),
        };
        let _ = tx.send(r);
    }

    fn write(&self, mut v: Value) -> Result<(), String> {
        if self.0.jsonrpc {
            v["jsonrpc"] = json!("2.0");
        }
        let g = self.0.tx.lock().unwrap();
        match g.as_ref() {
            Some(tx) => tx.send(v.to_string() + "\n").map_err(|_| "沒有在跑".to_string()),
            None => Err("沒有在跑".into()),
        }
    }

    /// 直接寫一則 JSON（不補 jsonrpc 欄位以外的任何東西）
    pub fn send(&self, v: Value) -> Result<(), String> {
        self.write(v)
    }
    pub fn notify(&self, method: &str, params: Value) {
        let _ = self.write(json!({ "method": method, "params": params }));
    }
    pub fn respond(&self, id: Value, result: Value) {
        let _ = self.write(json!({ "id": id, "result": result }));
    }
    pub fn respond_err(&self, id: Value, code: i64, message: &str) {
        let _ = self.write(json!({ "id": id, "error": { "code": code, "message": message } }));
    }

    pub async fn request(&self, method: &str, params: Value, timeout_ms: u64) -> Result<Value, RpcError> {
        if !self.alive() {
            return Err(RpcError { message: format!("{method}: 沒有在跑"), code: None });
        }
        let id = self.0.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.0.pending.lock().unwrap().insert(id, (method.to_string(), tx));
        let mut msg = json!({ "id": id, "method": method });
        if !params.is_null() {
            msg["params"] = params;
        }
        if let Err(e) = self.write(msg) {
            self.0.pending.lock().unwrap().remove(&id);
            return Err(RpcError { message: format!("{method}: {e}"), code: None });
        }
        match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(RpcError { message: format!("{method}: 通道關閉"), code: None }),
            Err(_) => {
                self.0.pending.lock().unwrap().remove(&id);
                Err(RpcError { message: format!("{method}: {}", crate::err_code::TIMED_OUT), code: None })
            }
        }
    }

    /// 停止：不再呼叫 on_exit；關 stdin 讓對方收尾，1.5 秒後仍沒結束就強制結束
    pub fn stop(&self) {
        if self.0.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        self.0.group.begin_stop();
        self.fail_all(RpcError { message: "被停止了".into(), code: None });
        self.0.tx.lock().unwrap().take();
        let me = self.clone();
        crate::rt::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            me.0.kill_tree.store(true, Ordering::SeqCst);
            me.0.kill.notify_one();
        });
    }

    /// 立刻強制結束（不等 1.5 秒），連子孫一起收（#2350）。
    /// 順序由等行程的任務保證：先列出並結束子孫（`orphans::kill_tree`）、再結束根；先殺根的話子孫會被改掛，之後就找不到了
    pub fn kill_now(&self) {
        self.0.group.begin_stop();
        self.0.stopped.store(true, Ordering::SeqCst);
        self.0.kill_tree.store(true, Ordering::SeqCst);
        self.0.kill.notify_one();
    }
}

#[cfg(test)]
mod tests;
#[cfg(all(test, target_os = "linux"))]
mod group_tests;
#[cfg(all(test, unix))]
mod busy_tests;
