//! 開 Codex 夥伴前要用的 app-server：自己開、自己關（#2485）。
//! 只做幾件事：看某段對話在不在、有沒有紀錄檔，建新對話、取名並放種子訊息（種子只放進剛建好的新對話）。注入種子不會讓模型回話，也不用額度。
//! 關閉＝關掉輸入讓它自己結束（結束後 Codex 才會放掉對話的寫入鎖，之後 `codex resume <代號>` 才接得上）；
//! 逾時才強制結束，而且只結束自己開的這一個（用持有的子程序把手，不靠名稱）。
use crate::bridge::engines::rpc::{Log, Rpc, RpcError, SpawnOpts};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

const REQUEST_MS: u64 = 15_000;
const EXIT_WAIT: Duration = Duration::from_secs(4);
const NOT_FOUND_CODE: i64 = -32600;

pub(super) trait Server {
    fn thread_state(&mut self, id: &str) -> Result<ThreadState, String>;
    fn start_thread(&mut self, cwd: &str, model: Option<&str>) -> Result<String, String>;
    fn set_name(&mut self, id: &str, name: &str) -> Result<(), String>;
    fn inject_seed(&mut self, id: &str, text: &str) -> Result<(), String>;
    fn close(&mut self);
}

pub(super) fn is_not_found(e: &RpcError) -> bool {
    e.code == Some(NOT_FOUND_CODE) && e.message.contains(NOT_LOADED)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ThreadState {
    Missing,
    NoRollout,
    Ready,
}

pub(super) use crate::bridge::engines::codex_state::{is_no_rollout, NOT_LOADED};

pub(super) struct Launch {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub log: Log,
}

pub(super) struct AppServer {
    rpc: Rpc,
    log: Log,
    closed: bool,
    wait_ms: u64,
}

fn call(rpc: &Rpc, method: &str, params: Value, wait_ms: u64) -> Result<Value, RpcError> {
    crate::rt::block_on(rpc.request(method, params, wait_ms))
}

impl AppServer {
    pub(super) fn open(l: Launch) -> Result<AppServer, String> {
        Self::open_within(l, REQUEST_MS)
    }

    pub(super) fn open_within(l: Launch, wait_ms: u64) -> Result<AppServer, String> {
        let log = l.log.clone();
        let rpc = crate::rt::block_on(async move {
            Rpc::spawn(SpawnOpts {
                command: l.command,
                args: l.args,
                cwd: l.cwd,
                env: l.env,
                jsonrpc: false,
                log: l.log,
                on_incoming: Arc::new(|_, _| {}), // 這裡只問答，伺服器主動送來的通知與請求一律不理
                on_exit: Arc::new(|_| {}),
                on_json_line: None,
                on_unparsed_line: None,
                on_end: None,
            })
        })?;
        log(format!("[Codex 開窗] app-server 已啟動（PID {}）", rpc.pid()));
        let mut me = AppServer { rpc, log, closed: false, wait_ms };
        let init = call(&me.rpc, "initialize", json!({ "clientInfo": { "name": "asn", "title": "asn", "version": "0.1.0" } }), wait_ms);
        if let Err(e) = init {
            me.close();
            return Err(e.message);
        }
        me.rpc.notify("initialized", Value::Null);
        Ok(me)
    }

    #[cfg(test)]
    pub(super) fn is_alive(&self) -> bool {
        self.rpc.alive()
    }

    pub(super) fn account(&self) -> Result<Value, String> {
        self.req("account/read", json!({ "refreshToken": false })).map_err(|e| e.message)
    }

    fn req(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        call(&self.rpc, method, params, self.wait_ms)
    }

    pub(super) fn read_thread(&self, id: &str) -> Result<Option<(Value, Result<Value, String>)>, String> {
        let read = match self.req("thread/read", json!({ "threadId": id, "includeTurns": false })) {
            Ok(v) => v,
            Err(e) if is_not_found(&e) || is_no_rollout(&e.message) => return Ok(None),
            Err(e) => return Err(e.message),
        };
        let turns = self.turns(id, 1);
        if turns.as_ref().err().is_some_and(|e| is_no_rollout(e)) {
            return Ok(None);
        }
        Ok(Some((read.get("thread").cloned().unwrap_or(Value::Null), turns)))
    }

    pub(super) fn turns(&self, id: &str, limit: u32) -> Result<Value, String> {
        self.req("thread/turns/list", json!({ "threadId": id, "limit": limit, "sortDirection": "desc" })).map_err(|e| e.message)
    }

    pub(super) fn start_like(&self, cwd: &str, model: Option<&str>, effort: Option<&str>) -> Result<String, String> {
        let mut p = json!({ "cwd": cwd, "sandbox": "read-only", "approvalPolicy": "on-request", "serviceName": "asn" });
        if let Some(m) = model {
            p["model"] = json!(m);
        }
        if let Some(e) = effort {
            p["config"] = json!({ "model_reasoning_effort": e });
        }
        let r = self.req("thread/start", p).map_err(|e| e.message)?;
        r.pointer("/thread/id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "thread/start 沒有回對話代號".to_string())
    }
}

impl Server for AppServer {
    fn thread_state(&mut self, id: &str) -> Result<ThreadState, String> {
        match self.req("thread/read", json!({ "threadId": id, "includeTurns": false })) {
            Ok(_) => {}
            Err(e) if is_not_found(&e) => return Ok(ThreadState::Missing),
            Err(e) if is_no_rollout(&e.message) => return Ok(ThreadState::NoRollout),
            Err(e) => return Err(e.message),
        }
        // 讀得到對話本身不代表有紀錄檔：問一輪（只有種子的回 0 筆也算有紀錄檔，沒有紀錄檔才回錯誤）
        match self.req("thread/turns/list", json!({ "threadId": id, "limit": 1, "sortDirection": "desc" })) {
            Ok(_) => Ok(ThreadState::Ready),
            Err(e) if is_no_rollout(&e.message) => Ok(ThreadState::NoRollout),
            Err(e) => Err(e.message),
        }
    }

    fn start_thread(&mut self, cwd: &str, model: Option<&str>) -> Result<String, String> {
        self.start_like(cwd, model, None)
    }

    fn set_name(&mut self, id: &str, name: &str) -> Result<(), String> {
        self.req("thread/name/set", json!({ "threadId": id, "name": name })).map(|_| ()).map_err(|e| e.message)
    }

    fn inject_seed(&mut self, id: &str, text: &str) -> Result<(), String> {
        let items = json!([{ "type": "message", "role": "user", "content": [{ "type": "input_text", "text": text }] }]);
        self.req("thread/inject_items", json!({ "threadId": id, "items": items })).map(|_| ()).map_err(|e| e.message)
    }

    fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        let pid = self.rpc.pid();
        self.rpc.stop(); // 關輸入：app-server 自己結束（結束碼 0），寫入鎖才會放掉
        if wait_gone(&self.rpc, EXIT_WAIT) {
            (self.log)(format!("[Codex 開窗] app-server 已結束（PID {pid}）"));
            return;
        }
        (self.log)(format!("[Codex 開窗] app-server（PID {pid}）{}秒內沒有自己結束，強制結束", EXIT_WAIT.as_secs()));
        self.rpc.kill_now();
        let gone = wait_gone(&self.rpc, EXIT_WAIT);
        (self.log)(format!("[Codex 開窗] app-server（PID {pid}）強制結束{}", if gone { "完成" } else { "後仍沒有結束，請到工作管理員確認" }));
    }
}

/// 失敗、提早離開、發生 panic 時也關掉自己開的 app-server
impl Drop for AppServer {
    fn drop(&mut self) {
        self.close();
    }
}

fn wait_gone(rpc: &Rpc, max: Duration) -> bool {
    let t = Instant::now();
    while rpc.alive() {
        if t.elapsed() >= max {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    true
}
