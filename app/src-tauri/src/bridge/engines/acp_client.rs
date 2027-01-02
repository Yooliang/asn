//! 最小 ACP（Agent Client Protocol）用戶端：spawn 一個 ACP agent 子行程，stdio 一行一則 JSON-RPC 2.0。
//! 對應 engines/acp-client.mjs。只實作「送一句、拿回覆」需要的：initialize → session/new（或 session/load）→ session/prompt，
//! 並收集 session/update 通知裡的 agent_message_chunk 文字；agent 要求權限（session/request_permission）交給呼叫端的政策判斷。
//! 沒宣告的用戶端能力（fs/*、terminal/*）一律回 method not found，所以 agent 只能用自己的工具。
use super::rpc::{Log, Rpc, RpcError, SpawnOpts};
use super::BoxFut;
use crate::key_tables::SessionIdTable;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use super::acp_aside::{Aside, Talk};
use super::acp_effort::{effort_of, model_efforts, no_effort, Effort, ModelLevels};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContextRead {
    Unheard,
    Unknown,
    UsedOnly(u64),
    Known(u64, u64),
}

pub struct AcpOpts {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub log: Log,
    /// agent 送來權限請求時問它：true＝放行（選 allow_once），false＝拒絕（選 reject_once）
    pub on_permission: Arc<dyn Fn(Value) -> BoxFut<'static, bool> + Send + Sync>,
    /// 收到 agent 的任何通知／請求時呼叫（看門狗用）
    pub on_activity: Arc<dyn Fn() + Send + Sync>,
    pub on_exit: Arc<dyn Fn(String) + Send + Sync>,
    pub on_end: Option<Arc<dyn Fn() + Send + Sync>>,
    pub on_plan: Arc<dyn Fn(String) -> BoxFut<'static, bool> + Send + Sync>,
    pub on_aside: Arc<dyn Fn(Aside) + Send + Sync>,
}

pub struct AcpClient {
    rpc: Rpc,
    chunks: Arc<Mutex<SessionIdTable<Talk>>>,
    main: Arc<Mutex<String>>,
    usage: Arc<Mutex<SessionIdTable<ContextRead>>>,
    meta: Arc<Mutex<SessionIdTable<MetaUsage>>>,
    effort: Arc<Mutex<SessionIdTable<Effort>>>,
    model_efforts: Mutex<Vec<ModelLevels>>,
    left: Left,
    children: Arc<children::Children>,
    spent: Arc<Mutex<Tally>>,
    packed: Packed,
}

#[derive(Clone)]
struct Left {
    chunks: Arc<Mutex<SessionIdTable<Talk>>>,
    said: Arc<Mutex<Vec<super::acp_aside::Work>>>,
    tell: Arc<dyn Fn(Aside) + Send + Sync>,
}

impl Left {
    fn check(&self) {
        let mut said = self.said.lock().unwrap();
        let now: Vec<_> = self.chunks.lock().unwrap().values().flat_map(Talk::running).collect();
        if *said != now {
            *said = now.clone();
            (self.tell)(Aside::Left(now.into_iter().map(|w| w.id).collect()));
        }
    }
}

const MAX_TOKENS: f64 = 9_007_199_254_740_992.0;

pub fn token_count(v: &Value, key: &str) -> Option<u64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0 && *n <= MAX_TOKENS).map(|n| n.round() as u64)
}

pub fn usage_of_update(u: &Value) -> Option<ContextRead> {
    if u.get("sessionUpdate").and_then(Value::as_str) != Some("usage_update") {
        return None;
    }
    Some(match (token_count(u, "used"), token_count(u, "size")) {
        (Some(used), Some(size)) if size > 0 => ContextRead::Known(used, size),
        _ => ContextRead::Unknown,
    })
}

#[derive(Clone, Default)]
struct MetaUsage {
    limit: Option<Option<u64>>,
    models: Vec<(String, Option<Option<u64>>)>,
    from_update: bool,
}

pub fn model_limits(r: &Value) -> Vec<(String, Option<Option<u64>>)> {
    let Some(list) = r.pointer("/models/availableModels").and_then(Value::as_array) else { return Vec::new() };
    list.iter()
        .filter_map(|m| {
            let id = m.get("modelId").and_then(Value::as_str)?;
            let limit = m.pointer("/_meta/totalContextTokens").map(|_| token_count(m.get("_meta").unwrap(), "totalContextTokens").filter(|n| *n > 0));
            Some((id.to_string(), limit))
        })
        .collect()
}

pub fn meta_limit(r: &Value) -> Option<Option<u64>> {
    let cur = r.pointer("/models/currentModelId").and_then(Value::as_str)?;
    model_limits(r).into_iter().find(|(id, _)| id == cur).and_then(|(_, limit)| limit)
}

pub fn usage_of_prompt(r: &Value, limit: Option<Option<u64>>) -> Option<ContextRead> {
    let meta = r.get("_meta")?;
    meta.get("totalTokens")?;
    Some(match (token_count(meta, "totalTokens"), limit) {
        (Some(used), Some(Some(size))) => ContextRead::Known(used, size),
        (Some(used), None) => ContextRead::UsedOnly(used),
        _ => ContextRead::Unknown,
    })
}

pub fn store_usage(t: &mut SessionIdTable<ContextRead>, sid: String, read: ContextRead) -> bool {
    if sid.is_empty() {
        return false;
    }
    let before = t.insert(sid, read);
    read == ContextRead::Unknown && before != Some(ContextRead::Unknown)
}

fn keep_effort(table: &Mutex<SessionIdTable<Effort>>, sid: &str, holder: &Value) {
    let Some(options) = holder.get("configOptions").filter(|_| !sid.is_empty()) else { return };
    let mut t = table.lock().unwrap();
    match effort_of(options) {
        Some(e) => t.insert(sid.to_string(), e),
        None => t.remove(sid),
    };
}

const REQUEST_TIMEOUT_MS: u64 = 60_000;

impl AcpClient {
    pub fn spawn(o: AcpOpts) -> Result<AcpClient, String> {
        let chunks: Arc<Mutex<SessionIdTable<Talk>>> = Arc::new(Mutex::new(HashMap::new()));
        let c2 = chunks.clone();
        let main: Arc<Mutex<String>> = Default::default();
        let (main2, aside) = (main.clone(), o.on_aside.clone());
        let spent: Arc<Mutex<Tally>> = Arc::default();
        let spent2 = spent.clone();
        let packed = Packed::of_program(&o.command);
        let packed2 = packed.clone();
        let left = Left { chunks: chunks.clone(), said: Default::default(), tell: o.on_aside.clone() };
        let left2 = left.clone();
        let usage: Arc<Mutex<SessionIdTable<ContextRead>>> = Arc::new(Mutex::new(HashMap::new()));
        let u2 = usage.clone();
        let meta: Arc<Mutex<SessionIdTable<MetaUsage>>> = Arc::new(Mutex::new(HashMap::new()));
        let m2 = meta.clone();
        let effort: Arc<Mutex<SessionIdTable<Effort>>> = Arc::default();
        let e2 = effort.clone();
        let ulog = o.log.clone();
        let (perm, plan, act) = (o.on_permission.clone(), o.on_plan.clone(), o.on_activity.clone());
        let children = children::Children::new(left.clone(), act.clone(), o.log.clone());
        let kids = children.clone();
        let asking: Mutex<asked_back::Asking> = Mutex::default();
        let rpc = Rpc::spawn(SpawnOpts {
            command: o.command,
            args: o.args,
            cwd: o.cwd,
            env: o.env,
            jsonrpc: true,
            log: o.log,
            on_incoming: Arc::new(move |rpc, m| {
                act();
                let method = m.get("method").and_then(Value::as_str).unwrap_or("");
                if method == "session/update" {
                    let u = m.pointer("/params/update").cloned().unwrap_or(Value::Null);
                    if u.get("sessionUpdate").and_then(Value::as_str) == Some("agent_message_chunk") && u.pointer("/content/type").and_then(Value::as_str) == Some("text") {
                        let sid = m.pointer("/params/sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                        c2.lock().unwrap().entry(sid).or_default().heard(m.get("params").unwrap_or(&Value::Null));
                    }
                    if let Some(t) = c2.lock().unwrap().get_mut(m.pointer("/params/sessionId").and_then(Value::as_str).unwrap_or("")) {
                        t.acted(&u);
                    }
                    let ours = m.pointer("/params/sessionId").and_then(Value::as_str).is_some_and(|s| !s.is_empty() && *main2.lock().unwrap() == s);
                    if let Some(step) = super::acp_doing::of_acp(&u).filter(|_| ours) {
                        aside(Aside::Step(step));
                    }
                    if u.get("sessionUpdate").and_then(Value::as_str) == Some("config_option_update") {
                        keep_effort(&e2, m.pointer("/params/sessionId").and_then(Value::as_str).unwrap_or(""), &u);
                    }
                    asking.lock().unwrap().note(&u);
                    let sid = m.pointer("/params/sessionId").and_then(Value::as_str).unwrap_or("");
                    if ours && kids.may_have_changed(sid, &u) {
                        kids.ask(rpc.clone(), sid.to_string());
                    }
                    if let Some(read) = usage_of_update(&u) {
                        let sid = m.pointer("/params/sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                        m2.lock().unwrap().entry(sid.clone()).or_default().from_update = true;
                        packed2.read(&sid, u2.lock().unwrap().get(&sid).copied(), read);
                        if store_usage(&mut u2.lock().unwrap(), sid, read) {
                            ulog(format!("ACP 內容用量不合理，名單先不顯示用量：{u}"));
                        }
                    }
                    return;
                }
                let Some(id) = m.get("id").cloned().filter(|i| !i.is_null()) else {
                    let params = m.get("params").unwrap_or(&Value::Null);
                    let sid = params.get("sessionId").and_then(Value::as_str).unwrap_or("");
                    if !sid.is_empty() && *main2.lock().unwrap() == sid {
                        spent2.lock().unwrap().noted(params);
                        packed2.heard(sid, params);
                        let told = c2.lock().unwrap().entry(sid.to_string()).or_default().note(method, params);
                        told.into_iter().for_each(|a| aside(a));
                        left2.check();
                    }
                    return;
                };
                if method == "session/request_permission" {
                    let params = m.get("params").cloned().unwrap_or(Value::Null);
                    let fut = if asked_back::is_question(&params) {
                        aside(Aside::Asked(asking.lock().unwrap().take(&params)));
                        Box::pin(async { false })
                    } else {
                        perm(params.clone())
                    };
                    crate::rt::spawn(async move {
                        let allow = fut.await;
                        let opts = params.get("options").and_then(Value::as_array).cloned().unwrap_or_default();
                        let kind = |o: &Value| o.get("kind").and_then(Value::as_str).unwrap_or("").to_string();
                        let pick = if allow {
                            opts.iter().find(|o| kind(o) == "allow_once").or_else(|| opts.iter().find(|o| kind(o).to_lowercase().starts_with("allow")))
                        } else {
                            opts.iter().find(|o| kind(o) == "reject_once").or_else(|| opts.iter().find(|o| kind(o).to_lowercase().contains("reject")))
                        };
                        let outcome = match pick.and_then(|o| o.get("optionId")) {
                            Some(oid) => json!({ "outcome": "selected", "optionId": oid }),
                            None => json!({ "outcome": "cancelled" }),
                        };
                        rpc.respond(id, json!({ "outcome": outcome }));
                    });
                    return;
                }
                if method.trim_start_matches('_') == PLAN_READY {
                    let fut = plan(m.pointer("/params/planContent").and_then(Value::as_str).unwrap_or("").trim().to_string());
                    crate::rt::spawn(async move {
                        let outcome = if fut.await { "approved" } else { "abandoned" };
                        rpc.respond(id, json!({ "outcome": outcome }));
                    });
                    return;
                }
                rpc.respond_err(id, -32601, &format!("Method not found: {method}"));
            }),
            on_exit: o.on_exit,
            on_json_line: None,
            on_unparsed_line: None,
            on_end: o.on_end,
        })?;
        Ok(AcpClient { rpc, chunks, main, usage, meta, effort, model_efforts: Mutex::default(), left, children, spent, packed })
    }

    pub fn pid(&self) -> u32 {
        self.rpc.pid()
    }
    pub fn alive(&self) -> bool {
        self.rpc.alive()
    }
    pub fn stderr_tail(&self) -> Vec<String> {
        self.rpc.stderr_tail()
    }

    pub async fn initialize(&self) -> Result<Value, RpcError> {
        self.rpc
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    // 不提供 fs／terminal：agent 只能用自己的工具（且權限由政策決定）
                    "clientCapabilities": {},
                    "clientInfo": { "name": "asn", "title": "ASN", "version": "0.1.0" },
                }),
                REQUEST_TIMEOUT_MS,
            )
            .await
    }
    /// 有些 agent 在 session/new 之前要先 authenticate
    pub async fn authenticate(&self, method_id: &str) -> Result<Value, RpcError> {
        self.rpc.request("authenticate", json!({ "methodId": method_id }), 30_000).await
    }
    pub async fn new_session(&self, cwd: &str) -> Result<String, RpcError> {
        Ok(self.new_session_full(cwd).await?.0)
    }
    /// 開新對話，連同回應一起回（回應裡可能有 models：可選的模型與目前的模型）
    pub async fn new_session_full(&self, cwd: &str) -> Result<(String, Value), RpcError> {
        let r = self.rpc.request("session/new", json!({ "cwd": cwd, "mcpServers": [] }), REQUEST_TIMEOUT_MS).await?;
        let sid = r.get("sessionId").and_then(Value::as_str).map(String::from).ok_or(RpcError { message: "session/new: 沒有回 sessionId".into(), code: None })?;
        self.keep_only(&sid);
        self.remember_limit(&sid, &r);
        self.remember_efforts(&sid, &r);
        Ok((sid, r))
    }
    pub async fn set_model(&self, sid: &str, model_id: &str) -> Result<(), RpcError> {
        let r = self.rpc.request("session/set_model", json!({ "sessionId": sid, "modelId": model_id }), REQUEST_TIMEOUT_MS).await?;
        match r.get("configOptions") {
            Some(_) => keep_effort(&self.effort, sid, &r),
            None => self.effort_of_model(sid, model_id),
        }
        let limit = self.meta.lock().unwrap().get(sid).and_then(|m| m.models.iter().find(|(id, _)| id == model_id).and_then(|(_, limit)| *limit));
        self.apply_limit(sid, limit);
        Ok(())
    }
    pub async fn set_option(&self, sid: &str, option_id: &str, value: &str) -> Result<Value, RpcError> {
        let r = self.send_option(sid, option_id, value).await?;
        self.apply_limit(sid, None);
        Ok(r)
    }
    async fn send_option(&self, sid: &str, option_id: &str, value: &str) -> Result<Value, RpcError> {
        let r = self.rpc.request("session/set_config_option", json!({ "sessionId": sid, "configId": option_id, "value": value }), REQUEST_TIMEOUT_MS).await?;
        keep_effort(&self.effort, sid, &r);
        Ok(r)
    }
    pub async fn set_effort(&self, sid: &str, level: &str) -> Result<(), RpcError> {
        let option = self.effort(sid).ok_or_else(|| RpcError { message: no_effort(), code: None })?.option;
        self.send_option(sid, &option, level).await.map(|_| ())
    }
    pub fn effort(&self, sid: &str) -> Option<Effort> {
        self.effort.lock().unwrap().get(sid).cloned()
    }
    fn effort_of_model(&self, sid: &str, model_id: &str) {
        let known = self.model_efforts.lock().unwrap().clone();
        if known.is_empty() {
            return;
        }
        let mut t = self.effort.lock().unwrap();
        match known.iter().find(|m| m.model == model_id) {
            Some(m) => t.entry(sid.to_string()).or_insert_with(Effort::unnamed).offer(&m.levels),
            None => {
                t.remove(sid);
            }
        }
    }
    pub fn model_efforts(&self) -> Vec<ModelLevels> {
        self.model_efforts.lock().unwrap().clone()
    }
    fn remember_efforts(&self, sid: &str, r: &Value) {
        keep_effort(&self.effort, sid, r);
        if let Some(all) = model_efforts(r) {
            *self.model_efforts.lock().unwrap() = all;
        }
    }
    pub async fn load_session(&self, sid: &str, cwd: &str) -> Result<Value, RpcError> {
        self.reopen("session/load", sid, cwd).await
    }
    pub async fn resume_session(&self, sid: &str, cwd: &str) -> Result<Value, RpcError> {
        self.reopen("session/resume", sid, cwd).await
    }
    async fn reopen(&self, method: &str, sid: &str, cwd: &str) -> Result<Value, RpcError> {
        let r = self.rpc.request(method, json!({ "sessionId": sid, "cwd": cwd, "mcpServers": [] }), REQUEST_TIMEOUT_MS).await?;
        self.chunks.lock().unwrap().insert(sid.to_string(), Talk::default());
        *self.main.lock().unwrap() = sid.to_string();
        self.remember_limit(sid, &r);
        self.remember_efforts(sid, &r);
        Ok(r)
    }
    pub fn cancel(&self, sid: &str) {
        self.rpc.notify("session/cancel", json!({ "sessionId": sid }));
        if self.children.met() {
            let (kids, rpc, sid) = (self.children.clone(), self.rpc.clone(), sid.to_string());
            crate::rt::spawn(async move { kids.stop(rpc, sid).await });
        }
    }
    pub fn look_at_children(&self, sid: &str) {
        if !self.children.running(sid).is_empty() {
            let (kids, rpc, sid) = (self.children.clone(), self.rpc.clone(), sid.to_string());
            crate::rt::spawn(async move { kids.look(rpc, sid).await });
        }
    }
    pub async fn prompt(&self, sid: &str, text: &str, timeout_ms: u64) -> Result<(String, Option<String>), RpcError> {
        self.chunks.lock().unwrap().entry(sid.to_string()).or_default().begin();
        self.left.check();
        *self.main.lock().unwrap() = sid.to_string();
        self.spent.lock().unwrap().begin();
        let r = self.rpc.request("session/prompt", json!({ "sessionId": sid, "prompt": [{ "type": "text", "text": text }] }), timeout_ms).await;
        if r.is_ok() {
            self.chunks.lock().unwrap().entry(sid.to_string()).or_default().over();
            self.left.check();
        }
        let r = r?;
        self.spent.lock().unwrap().answered(&r);
        let (from_update, limit) = self.meta.lock().unwrap().get(sid).map_or((false, None), |m| (m.from_update, m.limit));
        if !from_update {
            if let Some(read) = usage_of_prompt(&r, limit) {
                self.packed.read(sid, Some(self.context_read(sid)), read);
                store_usage(&mut self.usage.lock().unwrap(), sid.to_string(), read);
            }
        }
        let out = self.chunks.lock().unwrap().entry(sid.to_string()).or_default().take_own(r.pointer("/_meta/promptId").and_then(Value::as_str));
        Ok((out, r.get("stopReason").and_then(Value::as_str).map(String::from)))
    }
    fn remember_limit(&self, sid: &str, r: &Value) {
        self.meta.lock().unwrap().entry(sid.to_string()).or_default().models = model_limits(r);
        self.apply_limit(sid, meta_limit(r));
    }
    fn apply_limit(&self, sid: &str, limit: Option<Option<u64>>) {
        let from_update = {
            let mut meta = self.meta.lock().unwrap();
            let entry = meta.entry(sid.to_string()).or_default();
            entry.limit = limit;
            entry.from_update
        };
        if from_update {
            return;
        }
        let mut usage = self.usage.lock().unwrap();
        let next = match (usage.get(sid).copied(), limit) {
            (Some(ContextRead::Known(used, _) | ContextRead::UsedOnly(used)), Some(Some(size))) => Some(ContextRead::Known(used, size)),
            (Some(ContextRead::Known(used, _)), None) => Some(ContextRead::UsedOnly(used)),
            (Some(ContextRead::Known(..) | ContextRead::UsedOnly(_)), Some(None)) => Some(ContextRead::Unknown),
            _ => None,
        };
        if let Some(read) = next {
            usage.insert(sid.to_string(), read);
        }
    }
    pub fn context_read(&self, sid: &str) -> ContextRead {
        self.usage.lock().unwrap().get(sid).copied().unwrap_or(ContextRead::Unheard)
    }
    pub fn compacted(&self, sid: &str) -> Option<Compacted> {
        self.packed.of(sid)
    }
    pub fn compactions(&self, sid: &str) -> Option<u64> {
        self.packed.whole_talk(sid)
    }
    pub fn carry_on(&self, sid: &str, compactions: Option<u64>) {
        self.packed.carry_on(sid, compactions);
    }
    pub fn take_spent(&self) -> Option<Spent> {
        self.spent.lock().unwrap().take()
    }
    fn keep_only(&self, sid: &str) {
        self.chunks.lock().unwrap().retain(|k, _| k == sid);
        self.usage.lock().unwrap().retain(|k, _| k == sid);
        *self.spent.lock().unwrap() = Tally::default();
        self.packed.begin(sid);
        self.meta.lock().unwrap().retain(|k, _| k == sid);
        self.effort.lock().unwrap().retain(|k, _| k == sid);
    }
    pub fn background(&self) -> Vec<super::acp_aside::Work> {
        self.chunks.lock().unwrap().values().flat_map(Talk::running).collect()
    }
    pub fn lost(&self) -> Vec<String> {
        self.chunks.lock().unwrap().values_mut().flat_map(Talk::lost).collect()
    }
    pub fn stop(&self) {
        self.rpc.stop();
    }
}

const PLAN_READY: &str = "x.ai/exit_plan_mode";

pub mod asked_back;
mod children;
mod compacted;
pub use compacted::Compacted;
use compacted::Packed;
mod turn_spent;
pub use turn_spent::Spent;
use turn_spent::Tally;
#[cfg(test)]
pub(crate) mod compacted_tests;
#[cfg(test)]
mod left_tests;
#[cfg(test)]
mod usage_tests;
