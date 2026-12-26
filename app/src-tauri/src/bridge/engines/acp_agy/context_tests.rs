use super::*;
use crate::bridge::engines::acp_config::normalize_worker;
use crate::bridge::engines::acp_policy::Req;
use crate::bridge::engines::acp_worker::Guard;
use crate::bridge::engines::PidBook;

struct AllowAll;

impl Guard for AllowAll {
    fn aside(&self, _: crate::bridge::engines::acp_aside::Aside) {}
    fn ask_plan(&self, _: String) -> BoxFut<'static, bool> {
        Box::pin(async { true })
    }
    fn ask_permission(&self, _info: Req) -> BoxFut<'static, bool> {
        Box::pin(async { true })
    }
    fn check_tool(&self, _info: &Req, _state: &str, _full_access: bool, _brain: Option<&std::path::Path>) -> Result<(), String> {
        Ok(())
    }
}

fn args(dir: &std::path::Path) -> DriverArgs {
    let cfg = normalize_worker(&json!({"name": "A", "worker_id": "k1", "engine": "acp", "command": "x", "protocol": "agy-stream"}), std::path::Path::new("/wd"), 0).unwrap().0;
    DriverArgs {
        cfg: Arc::new(cfg),
        env: Arc::new(crate::bridge::engines::acp_sensitive::env_without_homes()),
        log: Arc::new(|_| {}),
        session_id: String::new(),
        full_access: false,
        guard: Arc::new(AllowAll),
        on_exit: Arc::new(|_| {}),
        pids: PidBook::new(dir),
    }
}

fn driver(dir: &std::path::Path) -> AgyDriver {
    let d = AgyDriver::new(args(dir));
    on_event(&d.sh, &d.a, json!({"event": "init", "conversation_id": "c1"}));
    begin(&d);
    d
}

fn begin(d: &AgyDriver) {
    *d.sh.cur.lock().unwrap() = Some(Cur { tx: None, denied: vec![], seen: HashSet::new(), violation: None, tools: false, wait_until: 0, timers: HashSet::new() });
}

fn step(kind: &str, state: &str, usage: Value) -> Value {
    json!({"event": "step_update", "step_update": {"conversation_id": "c1", "step_index": 1, "state": state, "step_type": kind, "usage": usage}})
}

fn feed(d: &AgyDriver, ev: Value) -> ContextRead {
    on_event(&d.sh, &d.a, ev);
    d.context_read()
}

#[test]
fn _6492_目前上下文_照實測四輪_是輸入加快取讀取_不是合計也不是累計() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    assert_eq!(d.context_read(), ContextRead::Unheard, "還沒回話前沒有數字");
    assert_eq!(feed(&d, step("agent_response", "DONE", json!({"input_tokens": 2184, "cache_read_tokens": 7934, "output_tokens": 24, "total_tokens": 2208}))), ContextRead::UsedOnly(10_118));
    on_event(&d.sh, &d.a, json!({"event": "result", "result": {"conversation_id": "c1", "status": "SUCCESS", "response": "", "usage": {"input_tokens": 900000, "cache_read_tokens": 90000}}}));
    assert_eq!(d.context_read(), ContextRead::UsedOnly(10_118), "一輪結束帶的是整段累計，不能當目前大小");
    begin(&d);
    assert_eq!(feed(&d, step("agent_response", "DONE", json!({"input_tokens": 2954, "cache_read_tokens": 8608}))), ContextRead::UsedOnly(11_562));
    assert_eq!(feed(&d, step("checkpoint", "DONE", json!({"input_tokens": 2407, "cache_read_tokens": 10119, "output_tokens": 1726}))), ContextRead::UsedOnly(11_562), "壓縮那一步的數字是壓縮前的大小");
    assert_eq!(feed(&d, step("agent_response", "DONE", json!({"input_tokens": 11886, "cache_read_tokens": 0}))), ContextRead::UsedOnly(11_886));
}

#[test]
fn _6492_還沒講完_缺欄位或亂填的不改目前值_沒有快取欄位只算輸入() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    assert_eq!(feed(&d, step("agent_response", "DONE", json!({"input_tokens": 500}))), ContextRead::UsedOnly(500));
    for (kind, state, usage) in [
        ("agent_response", "ACTIVE", json!({"input_tokens": 7, "cache_read_tokens": 7})),
        ("tool", "DONE", json!({"input_tokens": 7, "cache_read_tokens": 7})),
        ("agent_response", "DONE", Value::Null),
        ("agent_response", "DONE", json!({"cache_read_tokens": 7})),
        ("agent_response", "DONE", json!({"input_tokens": "7", "cache_read_tokens": 7})),
        ("agent_response", "DONE", json!({"input_tokens": -7, "cache_read_tokens": 7})),
        ("agent_response", "DONE", json!({"input_tokens": 7, "cache_read_tokens": "7"})),
        ("agent_response", "DONE", json!({"input_tokens": 0, "cache_read_tokens": 0})),
    ] {
        assert_eq!(feed(&d, step(kind, state, usage.clone())), ContextRead::UsedOnly(500), "{kind} {state} {usage}");
    }
}

#[test]
fn _6492_子代理那段對話的用量不算_改開新對話就歸零() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    assert_eq!(feed(&d, step("agent_response", "DONE", json!({"input_tokens": 500}))), ContextRead::UsedOnly(500));
    let mut sub = step("agent_response", "DONE", json!({"input_tokens": 9000}));
    sub["step_update"]["conversation_id"] = json!("sub-a");
    assert_eq!(feed(&d, sub), ContextRead::UsedOnly(500), "別段對話的步驟不能蓋掉這位的數字");
    assert_eq!(feed(&d, json!({"event": "init", "conversation_id": "c2"})), ContextRead::Unheard, "換了對話不沿用上一段");
}
