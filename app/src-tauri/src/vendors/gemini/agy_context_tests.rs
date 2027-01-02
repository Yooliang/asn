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
        compactions: None,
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
    *d.sh.cur.lock().unwrap() = Some(Cur::new(None));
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

#[test]
fn _6489_壓縮次數_只數做完的壓縮步驟_同一步重送不重複_子代理不算_換對話歸零() {
    let dir = tempfile::tempdir().unwrap();
    let d = driver(dir.path());
    let on = |conv: &str, index: u64, kind: &str, state: &str| {
        on_event(&d.sh, &d.a, json!({"event": "step_update", "step_update": {"conversation_id": conv, "step_index": index, "state": state, "step_type": kind, "usage": {"input_tokens": 2407, "cache_read_tokens": 10119, "output_tokens": 1726}}}));
    };
    assert_eq!(d.compactions(), Some(0), "還沒壓縮過是 0 次，不是沒有這個數字");
    on("c1", 2, "checkpoint", "ACTIVE");
    on("c1", 3, "agent_response", "DONE");
    on("sub-a", 4, "checkpoint", "DONE");
    assert_eq!(d.compactions(), Some(0), "沒做完的、回話的、子代理那段的都不算");
    on("c1", 2, "checkpoint", "DONE");
    on("c1", 2, "checkpoint", "DONE");
    assert_eq!(d.compactions(), Some(1), "同一步重送只算一次");
    on("c1", 5, "checkpoint", "DONE");
    assert_eq!(d.compactions(), Some(2));
    begin(&d);
    on("c1", 2, "checkpoint", "DONE");
    assert_eq!(d.compactions(), Some(3), "下一輪步驟編號重頭算，新的壓縮不能當重送");
    on_event(&d.sh, &d.a, json!({"event": "init", "conversation_id": "c2"}));
    assert_eq!(d.compactions(), Some(0), "換了對話不沿用上一段的次數");
    begin(&d);
    on("c2", 1, "checkpoint", "DONE");
    assert_eq!(d.compactions(), Some(1));
    let no_index = json!({"event": "step_update", "step_update": {"conversation_id": "c2", "state": "DONE", "step_type": "checkpoint", "usage": {"input_tokens": 2407, "cache_read_tokens": 10119, "output_tokens": 1726}}});
    on_event(&d.sh, &d.a, no_index.clone());
    on_event(&d.sh, &d.a, no_index.clone());
    assert_eq!(d.compactions(), Some(2), "沒帶步驟編號的同一步重送只算一次，跟用量合計同樣用空字串當鍵");
    begin(&d);
    on_event(&d.sh, &d.a, no_index);
    assert_eq!(d.compactions(), Some(3), "下一輪沒帶編號的是新的一次，不能當上一輪的重送");
}

#[test]
fn _6489_壓縮次數_換驅動接著數_舊對話沒紀錄就不列() {
    let dir = tempfile::tempdir().unwrap();
    let checkpoint = |d: &AgyDriver, index: u64| {
        on_event(&d.sh, &d.a, json!({"event": "step_update", "step_update": {"conversation_id": "c1", "step_index": index, "state": "DONE", "step_type": "checkpoint", "usage": {"input_tokens": 2407, "cache_read_tokens": 10119, "output_tokens": 1726}}}));
    };
    let resumed = |compactions: Option<u64>| {
        let mut a = args(dir.path());
        a.session_id = "c1".to_string();
        a.compactions = compactions;
        let d = AgyDriver::new(a);
        begin(&d);
        d
    };
    let d = resumed(Some(2));
    assert_eq!(d.compactions(), Some(2), "接回同一段對話，次數從帳本接著");
    checkpoint(&d, 1);
    assert_eq!(d.compactions(), Some(3), "換了驅動也不歸零");
    let d = resumed(d.compactions());
    checkpoint(&d, 1);
    assert_eq!(d.compactions(), Some(4), "再換一個驅動還是接著數");
    let d = resumed(None);
    assert_eq!(d.compactions(), None, "舊對話帳本沒有這個數字，整列不列，不寫 0");
    checkpoint(&d, 1);
    assert_eq!(d.compactions(), None, "不知道之前壓縮過幾次，看到一次也不能寫成總共 1 次");
}

mod totals_3322 {
    use super::*;
    use crate::bridge::usage_totals::{self, agy};

    fn on(d: &AgyDriver, conv: &str, index: Value, kind: &str, state: &str, usage: Value) {
        on_event(&d.sh, &d.a, json!({"event": "step_update", "step_update": {"conversation_id": conv, "step_index": index, "state": state, "step_type": kind, "usage": usage}}));
    }

    fn started(dir: &std::path::Path, sid: &str) -> AgyDriver {
        let d = AgyDriver::new(args(dir));
        on_event(&d.sh, &d.a, json!({"event": "init", "conversation_id": sid}));
        begin(&d);
        d
    }

    fn total(dir: &std::path::Path, sid: &str) -> Option<(u64, u64, u64)> {
        let who = format!("p_{}", "f".repeat(20)).parse().unwrap();
        usage_totals::recalc_agy(dir, &who, sid, 1).ok().map(|v| (v.total, v.sub, v.cache_read))
    }

    #[test]
    fn 每一步都加_壓縮那一步也算_不拿整段累計_同一步重送只算一次() {
        let dir = tempfile::tempdir().unwrap();
        let sid = "agy-steps-1";
        let d = started(dir.path(), sid);
        on(&d, sid, json!(1), "agent_response", "ACTIVE", json!({"input_tokens": 5, "output_tokens": 5}));
        for _ in 0..2 {
            on(&d, sid, json!(1), "agent_response", "DONE", json!({"input_tokens": 2184, "cache_read_tokens": 7934, "output_tokens": 24, "total_tokens": 2208}));
        }
        on(&d, sid, json!(2), "checkpoint", "DONE", json!({"input_tokens": 2407, "cache_read_tokens": 10119, "output_tokens": 1726}));
        on_event(&d.sh, &d.a, json!({"event": "result", "result": {"conversation_id": sid, "status": "SUCCESS", "response": "", "usage": {"input_tokens": 900000, "output_tokens": 9}}}));
        assert_eq!(total(dir.path(), sid), Some((2184 + 24 + 2407 + 1726, 0, 7934 + 10119)));
        begin(&d);
        on(&d, sid, json!(1), "agent_response", "DONE", json!({"input_tokens": 100}));
        assert_eq!(total(dir.path(), sid).unwrap().0, 6341 + 100, "下一輪的步驟編號若重頭算，也不能當成重送");
    }

    #[test]
    fn 子代理的步驟記在子代理_讀不懂的不算_只記一次() {
        let dir = tempfile::tempdir().unwrap();
        let sid = "agy-steps-2";
        let logs: Arc<Mutex<Vec<String>>> = Default::default();
        let mut d = started(dir.path(), sid);
        let sink = logs.clone();
        d.a.log = Arc::new(move |m| sink.lock().unwrap().push(m));
        on(&d, sid, json!(1), "agent_response", "DONE", json!({"input_tokens": 10, "output_tokens": 1}));
        on(&d, "sub-a", json!(1), "agent_response", "DONE", json!({"input_tokens": 300, "output_tokens": 3}));
        for (i, bad) in [json!({"input_tokens": -1}), json!({"input_tokens": 1, "output_tokens": "2"}), json!({"cache_read_tokens": null, "input_tokens": 1})].into_iter().enumerate() {
            on(&d, sid, json!(10 + i), "agent_response", "DONE", bad);
        }
        on(&d, sid, json!(20), "tool", "DONE", Value::Null);
        assert_eq!(total(dir.path(), sid), Some((314, 303, 0)));
        assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("用量讀不懂")).count(), 1);
        assert!(agy::is_counted(sid) && !agy::is_counted("sub-a"));
    }
}
