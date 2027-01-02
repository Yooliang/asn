use super::acp_client::{token_count, Compacted, ContextRead};
use super::acp_config::WorkerCfg;
use super::acp_policy::{agy_brain, agy_internal_read, agy_own_step_output, agy_user_home, describe_agy_tool, is_registered_agy_tool, no_path_note, redact, sensitive_write, WorkerError};
use super::acp_sensitive::ReadTool;
use super::acp_worker::{Denied, Driver, DriverArgs, TurnResult};
use super::rpc::{Rpc, SpawnOpts, UnparsedLine};
use super::{acp_clean_env, agy_quiet, BoxFut};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

use crate::bridge::clock_step::steady_ms;
use crate::heartbeat::now_ms;
use crate::vendor_adapter::{ChannelStart, VendorAdapter};
use crate::vendor_agy::Agy;

pub fn agy_args(cfg: &WorkerCfg, session_id: &str, full_access: bool) -> Vec<String> {
    Agy.channel_args(&ChannelStart { before: &cfg.args, model: &cfg.model, session_id, full_access })
}

struct Cur {
    began: u64,
    tx: Option<oneshot::Sender<Result<TurnResult, WorkerError>>>,
    denied: Vec<Denied>,
    seen: crate::key_tables::StepIdSet,
    violation: Option<(String, String, Option<String>, Option<String>)>,
    tools: bool,
    wait_until: u64,
    timers: crate::key_tables::StepIdSet,
    counted: crate::key_tables::StepIdSet,
    compacted: crate::key_tables::StepIdSet,
}

impl Cur {
    fn new(tx: Option<oneshot::Sender<Result<TurnResult, WorkerError>>>) -> Cur {
        Cur { began: steady_ms(), tx, denied: vec![], seen: HashSet::new(), violation: None, tools: false, wait_until: 0, timers: HashSet::new(), counted: HashSet::new(), compacted: HashSet::new() }
    }
}

struct Shared {
    sid: Mutex<String>,
    resume_lost: AtomicBool,
    rpc: Mutex<Option<Rpc>>,
    cur: Mutex<Option<Cur>>,
    last_activity: AtomicU64,
    context: Mutex<Option<(String, u64)>>,
    compact_count: Mutex<Option<(String, u64)>>,
    usage_told: AtomicBool,
    compacted_at: AtomicU64,
}

impl Shared {
    fn new(sid: String, compactions: Option<u64>) -> Shared {
        let compact_count = compactions.filter(|_| !sid.is_empty()).map(|n| (sid.clone(), n));
        Shared { sid: Mutex::new(sid), resume_lost: AtomicBool::new(false), rpc: Mutex::new(None), cur: Mutex::new(None), last_activity: AtomicU64::new(0), context: Mutex::new(None), compact_count: Mutex::new(compact_count), usage_told: AtomicBool::new(false), compacted_at: AtomicU64::new(0) }
    }

    fn note_conversation(&self, conv: &str, fresh: bool) {
        if conv.is_empty() {
            return;
        }
        let mut sid = self.sid.lock().unwrap();
        if *sid == conv {
            return;
        }
        *sid = conv.to_string();
        *self.compact_count.lock().unwrap() = fresh.then(|| (conv.to_string(), 0));
    }

    fn context_read(&self) -> ContextRead {
        let sid = self.sid.lock().unwrap().clone();
        self.context.lock().unwrap().as_ref().filter(|(s, _)| *s == sid).map_or(ContextRead::Unheard, |(_, used)| ContextRead::UsedOnly(*used))
    }

    fn compactions(&self) -> Option<u64> {
        let sid = self.sid.lock().unwrap().clone();
        self.compact_count.lock().unwrap().as_ref().filter(|(s, _)| *s == sid).map(|(_, n)| *n)
    }

    fn finish(&self, r: Result<TurnResult, WorkerError>) {
        let c = self.cur.lock().unwrap().take();
        if let Some(mut c) = c {
            let mut r = r;
            if let Err(e) = &mut r {
                e.had_steps |= c.tools;
            }
            if let Some(tx) = c.tx.take() {
                let _ = tx.send(r);
            }
        }
    }
}

pub struct AgyDriver {
    a: DriverArgs,
    sh: Arc<Shared>,
}

impl AgyDriver {
    pub fn new(a: DriverArgs) -> AgyDriver {
        let sid = a.session_id.clone();
        let compactions = a.compactions;
        AgyDriver { a, sh: Arc::new(Shared::new(sid, compactions)) }
    }

    fn kill(&self, why: &'static str) {
        kill_with(&self.sh, why);
    }

    fn quiet_since(&self) -> u64 {
        let timer = self.sh.cur.lock().unwrap().as_ref().map_or(0, |c| c.wait_until);
        self.sh.last_activity.load(Ordering::SeqCst).max(timer)
    }

    fn subagents_still_writing(&self, timeout_ms: u64) -> bool {
        let brain = agy_brain(&agy_user_home(&self.a.env));
        let conv = self.sh.sid.lock().unwrap().clone();
        let Some(quiet_ms) = agy_quiet::subagents_quiet_ms(&brain, &conv, now_ms()).filter(|ms| *ms < timeout_ms) else { return false };
        self.sh.last_activity.store(steady_ms().saturating_sub(quiet_ms), Ordering::SeqCst);
        (self.a.log)("agy 主輸出安靜、子代理還在寫記錄，繼續等".to_string());
        true
    }
}

fn kill_with(sh: &Arc<Shared>, why: &'static str) {
    let violation = sh.cur.lock().unwrap().as_ref().and_then(|c| c.violation.clone());
    let err = match (why, violation) {
        ("violation", Some((reason, summary, redirect, reread))) => {
            let mut e = WorkerError::new("violation", reason);
            e.summary = Some(summary);
            e.redirect = redirect;
            e.reread = reread;
            e
        }
        ("stop", _) => WorkerError::new("stopped", "背景夥伴被停止"),
        ("turn-too-long", _) => WorkerError::new("turn-too-long", crate::err_code::TIMED_OUT),
        _ => WorkerError::new("timeout", crate::err_code::TIMED_OUT),
    };
    sh.finish(Err(err));
    if let Some(r) = sh.rpc.lock().unwrap().as_ref() {
        r.kill_now();
    }
}

fn on_event(sh: &Arc<Shared>, a: &DriverArgs, ev: Value) {
    if sh.cur.lock().unwrap().is_some() {
        sh.last_activity.store(steady_ms(), Ordering::SeqCst);
    }
    let kind = ev.get("event").and_then(Value::as_str).unwrap_or("");
    match kind {
        "init" => {
            let conv = ev.get("conversation_id").and_then(Value::as_str).unwrap_or("");
            if !a.session_id.is_empty() && !conv.is_empty() && conv != a.session_id {
                sh.resume_lost.store(true, Ordering::SeqCst);
                (a.log)(format!("agy 找不到先前的 conversation {}，已開新的 {conv}", a.session_id));
            }
            sh.note_conversation(conv, a.session_id.is_empty() || conv != a.session_id);
        }
        "step_update" => {
            if sh.cur.lock().unwrap().is_some() {
                on_step(sh, a, ev.get("step_update").cloned().unwrap_or(Value::Null));
            }
        }
        "result" => {
            if sh.cur.lock().unwrap().is_some() {
                on_result(sh, a, ev.get("result").cloned().unwrap_or(Value::Null));
            }
        }
        _ => {}
    }
}

/// 解析不了的一行：那一步沒經過任何檢查，當成沒通過、照違反政策的同一條路整輪中止（log 由 rpc 層記，這裡只記中止這件事）。
/// 沒有進行中的一輪就只略過（沒有可中止的對象）
fn on_unparsed(sh: &Arc<Shared>, a: &DriverArgs, u: UnparsedLine) {
    let mut g = sh.cur.lock().unwrap();
    let Some(c) = g.as_mut() else { return };
    c.violation = Some(("工具步驟無法解讀，這一輪已中止".to_string(), "無法解讀的工具步驟".to_string(), None, None));
    drop(g);
    (a.log)(format!("policy violation: 輸出第 {} 行無法解讀（{}）→ kill agy", u.line_no, u.kind));
    kill_with(sh, "violation");
}

fn context_of_response(s: &Value) -> Option<u64> {
    let text = |k: &str| s.get(k).and_then(Value::as_str);
    if text("step_type") != Some("agent_response") || text("state") != Some("DONE") {
        return None;
    }
    let usage = s.get("usage")?;
    let cached = if usage.get("cache_read_tokens").is_some() { token_count(usage, "cache_read_tokens")? } else { 0 };
    Some(token_count(usage, "input_tokens")?.saturating_add(cached)).filter(|n| *n > 0)
}

fn count_compaction(sh: &Arc<Shared>, s: &Value) {
    let text = |k: &str| s.get(k).and_then(Value::as_str);
    if text("step_type") != Some("checkpoint") || text("state") != Some("DONE") {
        return;
    }
    let sid = sh.sid.lock().unwrap().clone();
    if sid.is_empty() || text("conversation_id").is_some_and(|c| !c.is_empty() && c != sid) {
        return;
    }
    let step = s.get("step_index").map(|v| v.to_string()).unwrap_or_default();
    if !sh.cur.lock().unwrap().as_mut().is_some_and(|c| c.compacted.insert(step)) {
        return;
    }
    let mut g = sh.compact_count.lock().unwrap();
    if let Some((owner, n)) = g.as_mut() {
        if *owner == sid {
            *n = n.saturating_add(1);
            sh.compacted_at.store(now_ms(), Ordering::SeqCst);
        }
    }
}

fn on_step(sh: &Arc<Shared>, a: &DriverArgs, s: Value) {
    if let Some(conv) = s.get("conversation_id").and_then(Value::as_str).filter(|c| !c.is_empty()) {
        if sh.sid.lock().unwrap().is_empty() {
            sh.note_conversation(conv, a.session_id.is_empty());
        }
    }
    totals::count_step(sh, a, &s);
    count_compaction(sh, &s);
    if let Some(used) = context_of_response(&s) {
        let sid = sh.sid.lock().unwrap().clone();
        if s.get("conversation_id").and_then(Value::as_str).is_none_or(|c| c.is_empty() || c == sid) {
            *sh.context.lock().unwrap() = Some((sid, used));
        }
    }
    if let Some(ms) = agy_quiet::timer_wait_ms(s.get("tool_name").and_then(Value::as_str).unwrap_or(""), s.pointer("/tool_info/parameters")).filter(|_| s.get("state").and_then(Value::as_str) != Some("ERROR")) {
        let step = s.get("step_index").map(|v| v.to_string());
        let longer = sh.cur.lock().unwrap().as_mut().is_some_and(|c| agy_quiet::arm_timer(&mut c.wait_until, &mut c.timers, step.as_deref(), ms, steady_ms()));
        if longer {
            (a.log)(format!("agy 排了 {} 秒的定時器，沒動靜的期限從它響的時候起算", ms / 1000));
        }
    }
    if s.get("step_type").and_then(Value::as_str) != Some("tool") {
        return;
    }
    if let Some(c) = sh.cur.lock().unwrap().as_mut() {
        c.tools = true;
    }
    let info = describe_agy_tool(s.get("tool_name").and_then(Value::as_str).unwrap_or(""), s.pointer("/tool_info/parameters"));
    let key = s.get("step_index").map(|v| v.to_string()).unwrap_or_default();
    let state = s.get("state").and_then(Value::as_str).unwrap_or("");
    let tell = || a.guard.aside(super::acp_aside::Aside::Step(super::acp_doing::of_agy(&s)));
    if state == "ERROR" {
        tell();
        let msg = s.pointer("/tool_info/error/message").and_then(Value::as_str).unwrap_or("").to_lowercase();
        if msg.contains("permission check failed") || msg.contains("user denied permission") {
            if let Some(c) = sh.cur.lock().unwrap().as_mut() {
                c.denied.push(Denied { category: info.category.clone(), summary: info.summary.clone() });
            }
        }
        return;
    }
    let first_time = sh.cur.lock().unwrap().as_mut().map(|c| c.seen.insert(key)).unwrap_or(false);
    // 沒登記的工具名：類別是用關鍵字猜的、猜不出來就照執行處理，記一行 log（只記工具名，不記參數）
    if first_time && !is_registered_agy_tool(&info.tool) {
        let how = match info.category.as_str() {
            "execute" => "執行",
            "write" => "寫入",
            "network" => "網路",
            "read" => "讀取",
            _ => "內部控制",
        };
        (a.log)(format!("agy 工具名沒登記，類別以{how}處理：{}", redact(&info.tool)));
    }
    if first_time {
        if let Some(note) = no_path_note(&info) {
            (a.log)(note);
        }
    }
    let home = agy_user_home(&a.env);
    let brain = agy_brain(&home);
    let conv = sh.sid.lock().unwrap().clone();
    let own_output = |c: &str| agy_own_step_output(&info.paths, &brain, c, &a.cfg.cwd);
    if info.category == "read" && info.read_tool == ReadTool::Single && (own_output(conv.as_str()) || agy_quiet::subagent_convs(&brain, &conv).iter().any(|c| own_output(c.as_str()))) {
        return;
    }
    tell();
    if let Err(reason) = a.guard.check_tool(&info, state, a.full_access, Some(brain.as_path())) {
        let redirect = (info.category == "write" && !info.paths.is_empty() && !sensitive_write(&info.paths, &home, &a.cfg.cwd, a.cfg.permissions.sensitive.as_deref())).then(|| info.paths.join("、"));
        let reread = (info.category == "read" && agy_internal_read(&info.paths, &brain, &a.cfg.cwd)).then(|| info.paths.join("、"));
        a.guard.aside(super::acp_aside::Aside::Step(super::acp_doing::Seen { how: Some(super::acp_doing::How::Failed), ..super::acp_doing::of_agy(&s) }));
        if let Some(c) = sh.cur.lock().unwrap().as_mut() {
            c.violation = Some((reason.clone(), info.summary.clone(), redirect, reread));
        }
        (a.log)(format!("policy violation: {} ({reason}) → kill agy", info.summary));
        kill_with(sh, "violation");
    }
}

fn on_result(sh: &Arc<Shared>, a: &DriverArgs, r: Value) {
    if let Some(conv) = r.get("conversation_id").and_then(Value::as_str).filter(|c| !c.is_empty()) {
        sh.note_conversation(conv, a.session_id.is_empty() || conv != a.session_id);
    }
    let (violation, mut denied) = {
        let g = sh.cur.lock().unwrap();
        let Some(c) = g.as_ref() else { return };
        (c.violation.clone(), c.denied.clone())
    };
    if let Some((reason, summary, redirect, reread)) = violation {
        let mut e = WorkerError::new("violation", reason);
        e.summary = Some(summary);
        e.redirect = redirect;
        e.reread = reread;
        return sh.finish(Err(e));
    }
    for d in r.get("denied_actions").and_then(Value::as_array).into_iter().flatten() {
        if denied.is_empty() {
            let action = d.get("action").and_then(Value::as_str).unwrap_or("");
            denied.push(Denied { category: if action == "command" { "execute".into() } else { "other".into() }, summary: redact(d.get("display_name").and_then(Value::as_str).unwrap_or(action)) });
        }
    }
    if r.get("status").and_then(Value::as_str).unwrap_or("").to_uppercase() == "SUCCESS" {
        return sh.finish(Ok(TurnResult { text: r.get("response").and_then(Value::as_str).unwrap_or("").to_string(), denied }));
    }
    let err = r.get("error").and_then(Value::as_str).or_else(|| r.get("status").and_then(Value::as_str)).unwrap_or("原因不明").to_string();
    sh.finish(Err(WorkerError::classify(&err, "agent", err.chars().take(400).collect::<String>())))
}

impl Driver for AgyDriver {
    fn full_access(&self) -> bool {
        self.a.full_access
    }
    fn supports_retry_with_grant(&self) -> bool {
        true
    }
    fn session_id(&self) -> String {
        self.sh.sid.lock().unwrap().clone()
    }
    fn resume_lost(&self) -> bool {
        self.sh.resume_lost.load(Ordering::SeqCst)
    }
    fn alive(&self) -> bool {
        self.sh.rpc.lock().unwrap().as_ref().map(|r| r.alive()).unwrap_or(false)
    }
    fn pid(&self) -> u32 {
        self.sh.rpc.lock().unwrap().as_ref().filter(|r| r.alive()).map(|r| r.pid()).unwrap_or(0)
    }
    fn load_session(&self) -> Option<bool> {
        Some(true)
    }
    fn context_read(&self) -> ContextRead {
        self.sh.context_read()
    }
    fn compactions(&self) -> Option<u64> {
        self.sh.compactions()
    }
    fn background(&self) -> Vec<super::acp_aside::Work> {
        let Some(began) = self.sh.cur.lock().unwrap().as_ref().map(|c| c.began) else { return vec![] };
        agy_quiet::subagents_at_work(&agy_brain(&agy_user_home(&self.a.env)), &self.session_id(), steady_ms().saturating_sub(began), now_ms())
    }
    fn compacted(&self) -> Option<Compacted> {
        Compacted::counted(self.sh.compactions()?, self.sh.compacted_at.load(Ordering::SeqCst))
    }
    fn touch(&self) {
        self.sh.last_activity.store(steady_ms(), Ordering::SeqCst);
    }

    fn start(&self) -> BoxFut<'_, Result<(), WorkerError>> {
        Box::pin(async move {
            let cfg = self.a.cfg.clone();
            let env = acp_clean_env(&self.a.env, &cfg.env_pass);
            let (sh_ev, a_ev) = (self.sh.clone(), self.a.clone());
            let (sh_bad, a_bad) = (self.sh.clone(), self.a.clone());
            let (sh_exit, on_exit, rpc_cell) = (self.sh.clone(), self.a.on_exit.clone(), Arc::new(AtomicU64::new(0)));
            let (pids, rpc_cell2) = (self.a.pids.clone(), rpc_cell.clone());
            let command = crate::agy_install::launchable_async(cfg.command.clone().into()).await.map_err(|e| {
                let mut refused = WorkerError::new("crash", e);
                refused.spawn_failed = true;
                refused
            })?;
            let rpc = Rpc::spawn(SpawnOpts {
                command: command.to_string_lossy().into_owned(),
                args: agy_args(&cfg, &self.a.session_id, self.a.full_access),
                cwd: cfg.cwd.clone(),
                env,
                jsonrpc: false,
                log: self.a.log.clone(),
                on_incoming: Arc::new(|_, _| {}),
                on_json_line: Some(Arc::new(move |ev| on_event(&sh_ev, &a_ev, ev))),
                on_unparsed_line: Some(Arc::new(move |u| on_unparsed(&sh_bad, &a_bad, u))),
                on_exit: Arc::new(move |why| {
                    let rpc = sh_exit.rpc.lock().unwrap().clone();
                    let tail = rpc.map(|r| r.stderr_tail().join(" | ")).unwrap_or_default();
                    sh_exit.finish(Err(WorkerError::classify(&tail, "crash", format!("{why}{}", if tail.is_empty() { String::new() } else { format!("：{tail}") }))));
                    on_exit(tail);
                }),
                on_end: Some(Arc::new(move || pids.remove(rpc_cell2.load(Ordering::SeqCst) as u32))),
            });
            match rpc {
                Ok(r) => {
                    rpc_cell.store(r.pid() as u64, Ordering::SeqCst);
                    self.a.pids.add(r.pid());
                    *self.sh.rpc.lock().unwrap() = Some(r);
                    Ok(())
                }
                Err(e) => {
                    let mut err = WorkerError::new("crash", format!("起不來：{e}"));
                    err.spawn_failed = true;
                    Err(err)
                }
            }
        })
    }

    fn turn(&self, text: String, timeout_ms: u64, max_ms: u64) -> BoxFut<'_, Result<TurnResult, WorkerError>> {
        Box::pin(async move {
            let Some(rpc) = self.sh.rpc.lock().unwrap().clone().filter(|r| r.alive()) else { return Err(WorkerError::new("crash", "agy 行程沒有在跑")) };
            let (tx, mut rx) = oneshot::channel();
            {
                let mut g = self.sh.cur.lock().unwrap();
                if g.is_some() {
                    return Err(WorkerError::new("agent", "上一輪還沒結束"));
                }
                *g = Some(Cur::new(Some(tx)));
            }
            let started = steady_ms();
            self.touch();
            if let Err(e) = rpc.send(json!({ "event": "user", "message": { "content": text } })) {
                self.sh.finish(Err(WorkerError::new("crash", e)));
            }
            loop {
                let wait = self.quiet_since().saturating_add(timeout_ms).min(started + max_ms).saturating_sub(steady_ms()).max(1);
                tokio::select! {
                    r = &mut rx => return r.unwrap_or_else(|_| Err(WorkerError::new("crash", "agy 通道關閉"))),
                    _ = tokio::time::sleep(std::time::Duration::from_millis(wait)) => {
                        let n = steady_ms();
                        if n >= started + max_ms { self.kill("turn-too-long") } else if n >= self.quiet_since().saturating_add(timeout_ms) && !self.subagents_still_writing(timeout_ms) { self.kill("timeout") }
                    }
                }
            }
        })
    }

    fn stop(&self) {
        if self.sh.rpc.lock().unwrap().is_some() {
            self.kill("stop");
        }
    }
}

/// 測試用：把一串 agy 事件依序餵給 on_event（等於一輪），回傳這一輪被政策中止時的錯誤；沒中止回 None
#[cfg(test)]
pub(crate) fn run_events_for_test(a: &DriverArgs, events: Vec<Value>) -> Option<WorkerError> {
    run_lines_for_test(a, events.into_iter().map(Ok).collect())
}

#[cfg(test)]
pub(crate) fn run_lines_for_test(a: &DriverArgs, lines: Vec<Result<Value, UnparsedLine>>) -> Option<WorkerError> {
    let sh = Arc::new(Shared::new(String::new(), None));
    let (tx, mut rx) = oneshot::channel();
    *sh.cur.lock().unwrap() = Some(Cur::new(Some(tx)));
    for l in lines {
        match l {
            Ok(ev) => on_event(&sh, a, ev),
            Err(u) => on_unparsed(&sh, a, u),
        }
    }
    match rx.try_recv() {
        Ok(Err(e)) => Some(e),
        _ => None,
    }
}

#[path = "../../vendors/gemini/agy_totals.rs"]
mod totals;

#[cfg(test)]
#[path = "../../vendors/gemini/agy_context_tests.rs"]
mod context_tests;
