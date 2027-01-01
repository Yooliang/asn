mod options;
mod roster;
use options::{ModelOption, Reopen};
use super::acp_approvals::{parse_mail_text, Approvals};
use super::acp_admin::{holding, names_clash, Slot};
use super::acp_aside::Aside;
use super::acp_client::{AcpClient, AcpOpts};
use super::acp_config::{load_workers_config, WorkerCfg, WorkerKey};
use super::acp_effort::{Effort, ModelLevels, Thinking};
use super::acp_policy::{describe_acp_request, no_path_note, WorkerError};
use super::acp_worker::{ContextRead, Denied, Driver, DriverArgs, Guard, Job, MakeDriver, Spent, Store, TurnResult, Worker, WorkerHandle, WorkerInit, PLAN, PLAN_SUMMARY, SESSIONS_FILE};
use super::rpc::RpcError;
use super::{acp_clean_env, new_worker_id, BoxFut, Engine, EngineCtx, EngineEvent, KeylessList};
use crate::bridge::mail::{head_reply, wants_reply};
use crate::bridge::roster::{usage_pct, Window};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use crate::bridge::clock_step::steady_ms;
use crate::heartbeat::now_ms;
use crate::text_clip::clip_chars;

pub(super) const STOPPED_AT_REFUSAL: &str = "（收發室）這封信沒有做完：它想做的事沒有放行，就停在這裡了。要換個做法，再寫一封告訴它。";


struct Shared {
    sid: Mutex<String>,
    resume_lost: AtomicBool,
    client: Mutex<Option<Arc<AcpClient>>>,
    /// Some＝一輪進行中，裡面收這一輪被拒絕的動作
    denied: Mutex<Option<Vec<Denied>>>,
    last_activity: AtomicU64,
    stopped: AtomicBool,
    can_load: AtomicU8,
    models: Mutex<(Vec<String>, Option<String>)>,
    model_option: Mutex<Option<ModelOption>>,
}

pub fn session_models(r: &Value) -> Option<(Vec<String>, Option<String>)> {
    let m = r.get("models")?;
    let list = m.get("availableModels").and_then(Value::as_array).into_iter().flatten().filter_map(|x| x.get("modelId").and_then(Value::as_str)).filter(|x| super::acp_models::valid_model(x)).map(String::from).collect();
    Some((list, m.get("currentModelId").and_then(Value::as_str).map(String::from)))
}

pub struct AcpDriver {
    a: DriverArgs,
    sh: Arc<Shared>,
}

/// 後台夥伴表的 session 欄只收 ^[A-Za-z0-9_-]{8,80}$，不符的不送（送了會被丟掉，還可能讓整份名單被拒）
pub(crate) fn roster_session_ok(s: &str) -> bool {
    (8..=80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl AcpDriver {
    pub fn new(a: DriverArgs) -> AcpDriver {
        let sid = a.session_id.clone();
        AcpDriver { a, sh: Arc::new(Shared { sid: Mutex::new(sid), resume_lost: AtomicBool::new(false), client: Mutex::new(None), denied: Mutex::new(None), last_activity: AtomicU64::new(0), stopped: AtomicBool::new(false), can_load: AtomicU8::new(0), models: Mutex::new((vec![], None)), model_option: Mutex::new(None) }) }
    }

    fn classify(&self, e: &RpcError, ctx: &str) -> WorkerError {
        let client = self.sh.client.lock().unwrap().clone();
        let tail = client.as_ref().map(|c| c.stderr_tail().join(" | ")).unwrap_or_default();
        let alive = client.as_ref().map(|c| c.alive()).unwrap_or(false);
        let text = format!("{} {} {tail}", e.message, if e.code == Some(-32000) { "authentication required" } else { "" });
        let msg = clip_chars(&format!("{ctx}{}{}", e.message, if tail.is_empty() { String::new() } else { format!(" | {tail}") }), 400);
        WorkerError::classify(&text, if alive { "agent" } else { "crash" }, msg)
    }
}

fn tell_lost(client: &AcpClient, guard: &Arc<dyn Guard>) {
    let lost = client.lost();
    if !lost.is_empty() {
        guard.aside(Aside::Lost(lost));
    }
}

impl Thinking for AcpDriver {
    fn effort(&self) -> Option<Effort> {
        let sid = self.session_id();
        self.sh.client.lock().unwrap().as_ref().filter(|c| c.alive()).and_then(|c| c.effort(&sid))
    }
    fn model_efforts(&self) -> Vec<ModelLevels> {
        self.sh.client.lock().unwrap().as_ref().filter(|c| c.alive()).map(|c| c.model_efforts()).unwrap_or_default()
    }
    fn set_effort(&self, level: String) -> BoxFut<'_, Result<(), String>> {
        Box::pin(async move {
            let client = self.sh.client.lock().unwrap().clone().filter(|c| c.alive()).ok_or_else(|| crate::i18n::text("zh-Hant", "acp.effort_not_running", &[]))?;
            super::acp_effort::switch(&client, &self.session_id(), &level, &self.a.log).await
        })
    }
}
impl Driver for AcpDriver {
    fn session_id(&self) -> String {
        self.sh.sid.lock().unwrap().clone()
    }
    fn resume_lost(&self) -> bool {
        self.sh.resume_lost.load(Ordering::SeqCst)
    }
    fn alive(&self) -> bool {
        self.sh.client.lock().unwrap().as_ref().map(|c| c.alive()).unwrap_or(false)
    }
    fn pid(&self) -> u32 {
        self.sh.client.lock().unwrap().as_ref().filter(|c| c.alive()).map(|c| c.pid()).unwrap_or(0)
    }
    fn load_session(&self) -> Option<bool> {
        match self.sh.can_load.load(Ordering::SeqCst) {
            1 => Some(true),
            2 => Some(false),
            _ => None,
        }
    }
    fn models(&self) -> Vec<String> {
        self.sh.models.lock().unwrap().0.clone()
    }
    fn current_model(&self) -> Option<String> {
        self.sh.models.lock().unwrap().1.clone()
    }
    fn thinking(&self) -> Option<&dyn Thinking> {
        Some(self)
    }
    fn context_read(&self) -> ContextRead {
        let sid = self.session_id();
        self.sh.client.lock().unwrap().as_ref().filter(|c| c.alive()).map_or(ContextRead::Unheard, |c| c.context_read(&sid))
    }
    fn background(&self) -> Vec<super::acp_aside::Work> {
        let client = self.sh.client.lock().unwrap().clone();
        client.filter(|c| c.alive()).map(|c| c.background()).unwrap_or_default()
    }
    fn take_spent(&self) -> Option<Spent> {
        self.sh.client.lock().unwrap().as_ref().and_then(|c| c.take_spent())
    }
    fn set_model(&self, model: String) -> BoxFut<'_, Result<(), String>> {
        Box::pin(async move {
            let Some(client) = self.sh.client.lock().unwrap().clone().filter(|c| c.alive()) else { return Err("工作者沒有在跑".to_string()) };
            let sid = self.session_id();
            if sid.is_empty() {
                return Err("工作者還沒有對話，稍後再試".into());
            }
            self.send_model(&client, &sid, &model).await.map_err(|e| format!("工作者拒絕切換模型：{}", clip_chars(&e.message, 200)))?;
            self.sh.models.lock().unwrap().1 = Some(model);
            Ok(())
        })
    }
    fn touch(&self) {
        self.sh.last_activity.store(steady_ms(), Ordering::SeqCst);
    }

    fn start(&self) -> BoxFut<'_, Result<(), WorkerError>> {
        Box::pin(async move {
            let cfg = self.a.cfg.clone();
            let env = acp_clean_env(&self.a.env, &cfg.env_pass);
            let (sh_perm, guard) = (self.sh.clone(), self.a.guard.clone());
            let (sh_plan, guard_plan, guard_aside, guard_exit) = (self.sh.clone(), self.a.guard.clone(), self.a.guard.clone(), self.a.guard.clone());
            let lg_perm = self.a.log.clone();
            let (sh_act, sh_exit, on_exit) = (self.sh.clone(), self.sh.clone(), self.a.on_exit.clone());
            let (pids, pid_cell) = (self.a.pids.clone(), Arc::new(AtomicU64::new(0)));
            let pid_cell2 = pid_cell.clone();
            let opts = AcpOpts {
                command: cfg.command.clone(),
                args: cfg.args.clone(),
                cwd: cfg.cwd.clone(),
                env,
                log: self.a.log.clone(),
                on_permission: Arc::new(move |params: Value| {
                    let info = describe_acp_request(&params);
                    if let Some(note) = no_path_note(&info) {
                        (lg_perm)(note);
                    }
                    let (g, sh) = (guard.clone(), sh_perm.clone());
                    Box::pin(async move {
                        let ok = g.ask_permission(info.clone()).await;
                        if !ok {
                            if let Some(d) = sh.denied.lock().unwrap().as_mut() {
                                d.push(Denied { category: info.category.clone(), summary: info.summary.clone() });
                            }
                        }
                        ok
                    })
                }),
                on_aside: Arc::new(move |a| guard_aside.aside(a)),
                on_plan: Arc::new(move |plan: String| {
                    let (g, sh) = (guard_plan.clone(), sh_plan.clone());
                    Box::pin(async move {
                        let ok = g.ask_plan(plan).await;
                        if !ok {
                            if let Some(d) = sh.denied.lock().unwrap().as_mut() {
                                d.push(Denied { category: PLAN.into(), summary: PLAN_SUMMARY.into() });
                            }
                        }
                        ok
                    })
                }),
                on_activity: Arc::new(move || sh_act.last_activity.store(steady_ms(), Ordering::SeqCst)),
                on_exit: Arc::new(move |_why| {
                    if !sh_exit.stopped.load(Ordering::SeqCst) {
                        let client = sh_exit.client.lock().unwrap().clone();
                        let tail = client.as_ref().map(|c| c.stderr_tail().join(" | ")).unwrap_or_default();
                        if let Some(c) = client {
                            tell_lost(&c, &guard_exit);
                        }
                        on_exit(tail);
                    }
                }),
                on_end: Some(Arc::new(move || pids.remove(pid_cell2.load(Ordering::SeqCst) as u32))),
            };
            let client = match AcpClient::spawn(opts) {
                Ok(c) => Arc::new(c),
                Err(e) => {
                    let mut err = WorkerError::new("crash", format!("起不來：{e}"));
                    err.spawn_failed = true;
                    return Err(err);
                }
            };
            pid_cell.store(client.pid() as u64, Ordering::SeqCst);
            self.a.pids.add(client.pid());
            *self.sh.client.lock().unwrap() = Some(client.clone());
            let r: Result<(), RpcError> = async {
                let init = client.initialize().await?;
                if !cfg.auth_method.is_empty() {
                    client.authenticate(&cfg.auth_method).await?;
                }
                let reopen = Reopen::of(&init);
                let can_load = reopen.possible();
                self.sh.can_load.store(if can_load { 1 } else { 2 }, Ordering::SeqCst);
                let cwd = cfg.cwd.to_string_lossy().to_string();
                let mut sid = self.sh.sid.lock().unwrap().clone();
                let mut resp: Option<Value> = None;
                if cfg.adopted && sid == cfg.adopted_session {
                    if sid.is_empty() || !can_load {
                        return Err(RpcError { message: "這個 agent 沒有宣告能載入既有的對話，沒辦法接手".into(), code: None });
                    }
                    match reopen.run(&client, &sid, &cwd).await {
                        Ok(r) => resp = Some(r),
                        Err(e) => return Err(RpcError { message: format!("載入那段對話失敗：{}", e.message), code: e.code }),
                    }
                } else if !sid.is_empty() && can_load {
                    match reopen.run(&client, &sid, &cwd).await {
                        Ok(r) => resp = Some(r),
                        Err(e) => {
                            (self.a.log)(format!("接回對話失敗（{reopen:?}），改開新的：{}", e.message));
                            self.sh.resume_lost.store(true, Ordering::SeqCst);
                            sid.clear();
                        }
                    }
                } else if !sid.is_empty() {
                    self.sh.resume_lost.store(true, Ordering::SeqCst);
                    sid.clear();
                }
                if sid.is_empty() {
                    let (s, r) = client.new_session_full(&cwd).await?;
                    sid = s;
                    resp = Some(r);
                }
                *self.sh.sid.lock().unwrap() = sid.clone();
                if let Some(m) = resp.as_ref().and_then(session_models) {
                    *self.sh.models.lock().unwrap() = m;
                }
                if let Some(o) = resp.as_ref().and_then(ModelOption::of) {
                    self.keep_option(o);
                }
                self.apply_recorded_model(&client, &sid).await;
                Ok(())
            }
            .await;
            if let Err(e) = r {
                let err = self.classify(&e, "啟動時：");
                client.stop();
                return Err(err);
            }
            Ok(())
        })
    }

    fn turn(&self, text: String, timeout_ms: u64, max_ms: u64) -> BoxFut<'_, Result<TurnResult, WorkerError>> {
        Box::pin(async move {
            let Some(client) = self.sh.client.lock().unwrap().clone().filter(|c| c.alive()) else { return Err(WorkerError::new("crash", "ACP agent 沒有在跑")) };
            {
                let mut d = self.sh.denied.lock().unwrap();
                if d.is_some() {
                    return Err(WorkerError::new("agent", "上一輪還沒結束"));
                }
                *d = Some(vec![]);
            }
            let sid = self.session_id();
            let started = steady_ms();
            self.touch();
            let prompt = client.prompt(&sid, &text, max_ms + 5000);
            tokio::pin!(prompt);
            let mut too_long = false;
            let result = loop {
                let last = self.sh.last_activity.load(Ordering::SeqCst);
                let wake = (last + timeout_ms).min(started + max_ms);
                let wait = wake.saturating_sub(steady_ms()).max(1);
                tokio::select! {
                    r = &mut prompt => break Some(r),
                    _ = tokio::time::sleep(std::time::Duration::from_millis(wait)) => {
                        let (n, last) = (steady_ms(), self.sh.last_activity.load(Ordering::SeqCst));
                        if n >= started + max_ms { too_long = true; break None }
                        if n >= last + timeout_ms { break None }
                    }
                }
            };
            let denied = self.sh.denied.lock().unwrap().take().unwrap_or_default();
            match result {
                None => {
                    client.cancel(&sid);
                    client.stop();
                    Err(WorkerError::new(if too_long { "turn-too-long" } else { "timeout" }, crate::err_code::TIMED_OUT))
                }
                Some(Err(e)) => {
                    if self.sh.stopped.load(Ordering::SeqCst) {
                        return Err(WorkerError::new("stopped", "工作者被停止"));
                    }
                    Err(self.classify(&e, ""))
                }
                Some(Ok((text, Some(r)))) if r == "cancelled" && !denied.is_empty() => Ok(TurnResult { text: format!("{}\n\n{STOPPED_AT_REFUSAL}", text.trim()), denied }),
                Some(Ok((_, Some(r)))) if r == "cancelled" => Err(WorkerError::new("agent", "agent 取消了這一輪")),
                Some(Ok((text, _))) => Ok(TurnResult { text, denied }),
            }
        })
    }

    fn stop(&self) {
        self.sh.stopped.store(true, Ordering::SeqCst);
        let client = self.sh.client.lock().unwrap().clone();
        if let Some(c) = client {
            tell_lost(&c, &self.a.guard);
            c.stop();
        }
    }
    fn interrupt(&self) -> bool {
        let client = self.sh.client.lock().unwrap().clone().filter(|c| c.alive());
        client.map(|c| c.cancel(&self.session_id())).is_some()
    }
}

pub fn default_make_driver() -> MakeDriver {
    Arc::new(|a: DriverArgs| -> Arc<dyn Driver> {
        if a.cfg.protocol == "agy-stream" { Arc::new(super::acp_agy::AgyDriver::new(a)) } else { Arc::new(AcpDriver::new(a)) }
    })
}

// ---- 引擎 ---------------------------------------------------------------------------------------

pub struct AcpEngine {
    ctx: EngineCtx,
    approvals: Arc<Approvals>,
    make_driver: MakeDriver,
    archived_hold: Mutex<archived_hold::ArchivedHold>,
    workers: Arc<Mutex<Vec<Slot>>>,
    store: Arc<Mutex<Option<Arc<Store>>>>,
    queue_env: Arc<Mutex<Arc<dyn super::partner_queue::QueueEnv>>>,
    queue_busy: Mutex<()>,
    roster_retry: Mutex<RosterRetry>,
}

/// 哪份名冊開機時沒讀到、還要再試
#[derive(Default)]
struct RosterRetry {
    partners: bool,
    adopted: bool,
}

/// 名冊一筆：開新夥伴名冊是 (名字, profile, cwd, 固定編號鍵)，接手名冊是 (名字, 對話編號, cwd, 固定編號鍵)
type RosterRow = (String, String, String, String);

/// 補編號已成功寫入、但有夥伴這次沒能載入的白話（畫面靠句首認出這一種；原因寫進 log）
const FILL_NOT_LISTED: &str = "已補齊設定，但這次沒能放回名單，請重新開啟 ASN。";

impl AcpEngine {
    pub fn new(ctx: EngineCtx, make_driver: Option<MakeDriver>) -> AcpEngine {
        let env: Arc<dyn super::partner_queue::QueueEnv> = Arc::new(super::partner_queue::SystemQueueEnv { data_dir: ctx.data_dir.clone() });
        AcpEngine {
            ctx,
            approvals: Approvals::new(),
            make_driver: make_driver.unwrap_or_else(default_make_driver),
            archived_hold: Mutex::new(archived_hold::ArchivedHold::default()),
            workers: Arc::new(Mutex::new(vec![])),
            store: Arc::new(Mutex::new(None)),
            queue_env: Arc::new(Mutex::new(env)),
            queue_busy: Mutex::new(()),
            roster_retry: Mutex::new(RosterRetry::default()),
        }
    }

    /// 測試用：換掉消化請求時的本機環境
    #[cfg(test)]
    pub fn set_queue_env(&self, env: Arc<dyn super::partner_queue::QueueEnv>) {
        *self.queue_env.lock().unwrap() = env;
    }

    fn add_partner(&self, cfg: WorkerCfg, pinned: bool, here: bool) -> Result<Option<WorkerKey>, String> {
        let store = self.store.lock().unwrap().clone().ok_or("工作者管理還沒啟動")?;
        let mut replaced = None;
        {
            let mut ws = self.workers.lock().unwrap();
            if let Some(i) = ws.iter().position(|s| names_clash(&s.name, &cfg.name)) {
                if ws[i].handle.listed() && !ws[i].handle.admin_stopped() {
                    return Err(format!("已經有叫「{}」的工作者", cfg.name));
                }
                let old = ws.remove(i);
                old.handle.stop();
                if let Err(e) = super::acp_missed::clear(&self.ctx.work_dir, old.key.as_str()) {
                    self.ctx.log(format!("acp: missed model note not cleared: {e}"));
                }
                replaced = Some(old.key);
            }
        }
        std::fs::create_dir_all(&cfg.cwd).map_err(|e| format!("工作資料夾建不起來（{}）：{e}", cfg.cwd.display()))?;
        let name = cfg.name.clone();
        let protocol = cfg.protocol.clone();
        let w = make_worker_with(&self.ctx, &self.approvals, &self.make_driver, Arc::new(cfg), store, pinned);
        if pinned && here {
            w.model_chosen_here();
        }
        let slot = Slot::of(w.clone()).ok_or("這個工作者的設定不完整，沒辦法開起來")?;
        self.workers.lock().unwrap().push(slot);
        w.start();
        // 不記工作資料夾（#2832）：每開一位新夥伴都會寫這一行，完整路徑含使用者的家目錄名，而本機的記錄檔寫入時只遮 email
        self.ctx.log(format!("acp: 動態啟動工作者 {name}（protocol={protocol}）"));
        Ok(replaced)
    }

    /// 補完固定編號後讓那幾位回到名單（#2702）：重讀設定檔，只載入「有編號、而且編號還沒在跑」的那幾位。
    /// 已在跑的（同編號）一律不碰、不重建、不停止；沒有熱重載整份設定。載入失敗的記 log，回白話提示（檔案已補好，重開 ASN 會載入）
    fn load_new_workers(&self, filled: &[(String, String)]) -> Result<(), String> {
        use super::partner_queue as pq;
        let conf = load_workers_config(&self.ctx.agents_file, &self.ctx.work_dir);
        let mut failed = 0;
        // 只載入「這次剛補上的編號」：原本就有編號卻起不來的（資料夾建不起來等）不在這裡重試，免得把剛補好的也報成失敗
        for cfg in conf.workers.into_iter().filter(|c| filled.iter().any(|(_, id)| *id == c.worker_id)) {
            // 認人只看固定編號鍵：已經在跑的（編號一樣）一律不碰、不重建、不停止
            let running = cfg.key().is_some_and(|key| self.workers.lock().unwrap().iter().any(|s| s.key == key));
            if running {
                continue;
            }
            let name = cfg.name.clone();
            match self.add_partner(cfg, false, false) {
                Ok(Some(old)) => {
                    if let Err(e) = pq::forget(&self.ctx.work_dir.join(pq::PARTNERS_FILE), &old) {
                        self.ctx.log(format!("acp: 補編號換掉了同名的舊夥伴「{name}」，但名冊舊列沒能清掉：{e}"));
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    self.ctx.log(format!("acp: 補編號後沒能載入「{name}」：{e}"));
                    failed += 1;
                }
            }
        }
        if failed > 0 { Err(FILL_NOT_LISTED.into()) } else { Ok(()) }
    }

    /// 重啟建回是倒著做的：把這一批（清單第 `from` 位起）排回名冊順序
    fn back_to_file_order(&self, from: usize) {
        let mut ws = self.workers.lock().unwrap();
        let from = from.min(ws.len());
        ws[from..].reverse();
    }

    /// 消化佇列檔裡的「開新夥伴」請求（橋的定時檢查呼叫）。每一行的結果都記 log，失敗寫明中文原因
    fn consume_queue(&self) {
        use super::partner_queue as pq;
        let Ok(_busy) = self.queue_busy.try_lock() else { return };
        if self.store.lock().unwrap().is_none() {
            return;
        }
        let lines = match pq::claim(&self.ctx.work_dir) {
            Ok(l) => l,
            Err(e) => {
                self.ctx.log(format!("partner-queue: {e}"));
                return;
            }
        };
        if lines.is_empty() {
            return;
        }
        let env = self.queue_env.lock().unwrap().clone();
        let mut changed = false;
        for line in lines {
            let req = match pq::parse_line(&line) {
                Ok(r) => r,
                Err(e) => {
                    self.ctx.log(format!("partner-queue: 沒能開出工作者：{e}"));
                    continue;
                }
            };
            let r = pq::build_cfg(&*env, &req, &self.ctx.work_dir).and_then(|mut cfg| {
                cfg.worker_id = new_worker_id();
                let made = (cfg.cwd.display().to_string(), cfg.worker_id.clone());
                self.add_partner(cfg, req.model.is_some(), req.here).map(|replaced| (made, replaced))
            });
            match r {
                Ok(((cwd, worker_id), replaced)) => {
                    if let Err(e) = pq::remember(&self.ctx.work_dir.join(pq::PARTNERS_FILE), &req.name, &req.profile, &cwd, &worker_id, replaced.as_ref()) {
                        self.ctx.log(format!("acp: partner roster not saved, this worker will not survive a restart: {e}"));
                        // 手機等端看到的是白話；原因原文在上面那一行 log
                        pq::record_failure(&self.ctx.work_dir, &req.name, &req.profile, "夥伴開起來了，但這台電腦沒能記住它，重開 ASN 後它不會回來；重開後請再開一次。原因記在那台電腦的記錄裡");
                    }
                    changed = true;
                }
                Err(e) => {
                    self.ctx.log(format!("partner-queue: 沒能開出工作者「{}」（模型 {}）：{e}", req.name, req.profile));
                    pq::record_failure(&self.ctx.work_dir, &req.name, &req.profile, &e);
                }
            }
        }
        if changed {
            let _ = self.ctx.events.send(EngineEvent::RosterChanged("acp"));
        }
    }

    fn window_of(w: &Worker) -> Window {
        let cfg = w.cfg();
        let (context_pct, context_used, context_limit) = match w.context_usage() {
            Some((used, limit)) => (limit.and_then(|size| usage_pct(used, size)), Some(used), limit),
            None => (None, None, None),
        };
        let tasks = w.background().len();
        let status = if tasks > 0 && w.status() == "idle" { "busy" } else { w.status() };
        let detail = (tasks > 0).then(|| crate::i18n::text("zh-Hant", "partner.tasks_running", &[("n", &tasks.to_string())]));
        Window {
            name: cfg.name.clone(),
            status: Some(status.to_string()),
            cwd: cfg.cwd.to_string_lossy().to_string(),
            pid: w.pid(),
            updated_at: 0,
            session_id: Some(w.session_id()).filter(|s| roster_session_ok(s)),   // 名單帶對話編號：後台靠它認得「同一位改名／重啟」；格式不符就不帶（維持原狀）
            engine: "acp".into(),
            engine_label: Some(cfg.roster_engine.clone()),
            no_fallback: true,
            cwd_label_override: Some(cfg.label.clone()),
            detail,
            context_pct, context_used, context_limit,
            mod_loaded: false,
            model: Some(w.effective_model()).filter(|m| !m.is_empty()),
            hidden: None,
            kind: None,
            elevated: false,
            partner_id: None,
            worker_id: Some(cfg.worker_id.clone()).filter(|k| !k.is_empty()), // #2479：夥伴目錄靠它認同一位（換新對話也不換）
        }
    }

    fn make_worker(&self, cfg: Arc<WorkerCfg>, store: Arc<Store>) -> WorkerHandle {
        make_worker_with(&self.ctx, &self.approvals, &self.make_driver, cfg, store, false)
    }
}

/// 接手名冊檔（工作資料夾底下）：記著接手過的專屬工作者，重啟後建回來
pub const ADOPTED_FILE: &str = "acp-adopted.json";

/// 手寫設定與兩份名冊裡，被兩筆以上用到的固定編號鍵（#2479；多半是手抄的）
fn shared_keys(config: &[WorkerCfg], partners: &[RosterRow], adopted: &[RosterRow]) -> std::collections::HashSet<WorkerKey> {
    let ids = config.iter().map(|c| c.worker_id.clone()).chain(partners.iter().map(|p| p.3.clone())).chain(adopted.iter().map(|a| a.3.clone()));
    let mut seen = std::collections::HashSet::new();
    ids.filter_map(|id| WorkerKey::new(&id)).filter(|k| !seen.insert(k.clone())).collect()
}

/// 工作者的設定套上照固定編號鍵記下的模型（見 acp_models；檔案用不上就當沒有、記 log）。固定編號鍵有兩位以上在用的不套
fn with_recorded_model(ctx: &EngineCtx, store: &Store, cfg: Arc<WorkerCfg>) -> Arc<WorkerCfg> {
    let Some(key) = cfg.key().filter(|k| !store.is_shared(k)) else { return cfg };
    let log = ctx.log.clone();
    let models = super::acp_models::load(&ctx.work_dir.join(super::acp_models::MODELS_FILE), &move |m| log(m));
    match models.get(&key) {
        Some(m) if *m != cfg.model => Arc::new(WorkerCfg { model: m.clone(), ..(*cfg).clone() }),
        _ => cfg,
    }
}

/// pinned＝cfg.model 是佇列項目帶來的型號：不套記下的模型，並且要等工作者用它啟動成功才記下來
fn make_worker_with(ctx: &EngineCtx, approvals: &Arc<Approvals>, make_driver: &MakeDriver, cfg: Arc<WorkerCfg>, store: Arc<Store>, pinned: bool) -> WorkerHandle {
    let cfg = if pinned { cfg } else { with_recorded_model(ctx, &store, cfg) };
    Worker::new(WorkerInit {
        record_model_on_start: pinned.then(|| ctx.work_dir.join(super::acp_models::MODELS_FILE)),
        cfg,
        env: ctx.env.clone(),
        log: ctx.log.clone(),
        approvals: approvals.clone(),
        notify: ctx.notify.clone(),
        store,
        make_driver: make_driver.clone(),
        events: ctx.events.clone(),
        pids: ctx.pids.clone(),
        handoff_dir: ctx.handoff_dir.clone(),
        work_dir: ctx.work_dir.clone(),
        real_home: ctx.home.clone(),
    })
}

impl Engine for AcpEngine {
    fn id(&self) -> &'static str {
        "acp"
    }

    /// 佇列只在記憶體：這一輪結束才 ack，重開 ASN 時沒做完的信還在後台信箱拉得回來（#828）
    fn ack_after_reply(&self) -> bool {
        true
    }

    fn start(&self) {
        let store = Store::open(self.ctx.work_dir.join(SESSIONS_FILE), self.ctx.log.clone());
        *self.store.lock().unwrap() = Some(store.clone());
        let conf = load_workers_config(&self.ctx.agents_file, &self.ctx.work_dir);
        // 兩份名冊只在這裡讀一次（下面建回夥伴也用這一份）。讀不到的那份不能當成「沒有人」：記一行 log、之後每輪輪詢再試
        let (partners, adopted) = self.read_rosters();
        for e in [&partners, &adopted].into_iter().filter_map(|r| r.as_ref().err()) {
            self.ctx.log(format!("acp: {e}，先不建回這份名冊裡的工作者，之後每輪會再試"));
        }
        let (partners, adopted) = (partners.ok(), adopted.ok());
        *self.roster_retry.lock().unwrap() = RosterRetry { partners: partners.is_none(), adopted: adopted.is_none() };
        // 三個來源裡同一個固定編號鍵出現兩次以上的，帳本不接回也不記（建工作者之前就要給）
        store.set_shared(shared_keys(&conf.workers, partners.as_deref().unwrap_or_default(), adopted.as_deref().unwrap_or_default()));
        for e in &conf.errors {
            self.ctx.log(format!("acp: 設定有問題，已跳過：{e}"));
        }
        for w in &conf.warnings {
            self.ctx.log(format!("acp: 設定提醒：{w}"));
        }
        if conf.workers.is_empty() {
            self.ctx.log(format!("acp: 沒有任何工作者（{}）。範本：ASN 原始碼的 shared/agents.example.json", self.ctx.agents_file.display()));
        }
        let keyed: Vec<WorkerCfg> = conf.workers.into_iter().filter(|c| !c.worker_id.is_empty()).collect();
        let base_grok = keyed.iter().find(|c| c.roster_engine == "grok" && c.protocol == "acp").cloned();
        for cfg in self.hold_archived_config(keyed) {
            self.start_config_worker(cfg, &store);
        }
        self.keep_base_grok(base_grok.clone());
        if let Some(rows) = partners {
            self.restore_partners(self.hold_archived(rows, archived_hold::Held::Partners));
        }
        if let Some(rows) = adopted {
            self.restore_adopted(&store, self.hold_archived(rows, archived_hold::Held::Adopted), base_grok);
        }
        let (mut seen, mut shared) = (std::collections::HashSet::new(), std::collections::HashSet::new());
        for s in self.workers.lock().unwrap().iter() {
            if !seen.insert(s.key.clone()) {
                shared.insert(s.key.clone());
            }
        }
        if !shared.is_empty() {
            self.ctx.log(format!("acp: {} worker_id value(s) shared by more than one worker (files left unchanged)", shared.len()));
        }
        let keyless = self.keyless();
        let skipped = keyless.removable.len() + keyless.config.len();
        if skipped > 0 {
            self.ctx.log(format!("acp: {skipped} worker(s) without worker_id not loaded (files left unchanged)"));
        }
    }

    fn poll(&self) {
        self.retry_rosters();
        self.release_unarchived();
        if !self.waiting_archive_check() {
            self.consume_queue();
        }
    }

    fn keyless(&self) -> KeylessList {
        let wd = &self.ctx.work_dir;
        let mut list = super::acp_admin::keyless_list(&self.ctx.agents_file, &wd.join(super::partner_queue::PARTNERS_FILE), &wd.join(ADOPTED_FILE));
        let (same, config) = list.config.into_iter().partition(|n: &String| self.workers.lock().unwrap().iter().any(|s| names_clash(&s.name, n)));
        list.config = config;
        list.same_name = same;
        list
    }

    fn remove_keyless(&self) -> Result<(), String> {
        let wd = &self.ctx.work_dir;
        super::acp_admin::remove_keyless(&wd.join(super::partner_queue::PARTNERS_FILE), &wd.join(ADOPTED_FILE))
    }

    fn fill_keyless(&self) -> Result<usize, String> {
        let log = self.ctx.log.clone();
        let filled = super::acp_admin::fill_keyless_config(&self.ctx.agents_file, &self.ctx.work_dir, &|n| self.workers.lock().unwrap().iter().any(|s| names_clash(&s.name, n)), &move |m| log(m))?;
        if filled.is_empty() {
            return Ok(0);
        }
        let loaded = self.load_new_workers(&filled);
        let _ = self.ctx.events.send(EngineEvent::RosterChanged("acp"));
        loaded?;
        Ok(filled.len())
    }

    fn acp_admin(&self) -> Option<Arc<dyn super::acp_admin::AcpAdmin>> {
        let (store_cell, queue_env) = (self.store.clone(), self.queue_env.clone());
        let (ctx, approvals, make_driver) = (self.ctx.clone(), self.approvals.clone(), self.make_driver.clone());
        let adopt: super::acp_admin::AdoptSource = Arc::new(move || {
            let store = store_cell.lock().unwrap().clone()?;
            let (ctx, approvals, make_driver) = (ctx.clone(), approvals.clone(), make_driver.clone());
            Some(super::acp_admin::AdoptEnv {
                make: Arc::new({
                    let (store, ctx, approvals, make_driver) = (store.clone(), ctx.clone(), approvals.clone(), make_driver.clone());
                    move |cfg| make_worker_with(&ctx, &approvals, &make_driver, cfg, store.clone(), false)
                }),
                store,
                file: ctx.work_dir.join(ADOPTED_FILE),
                events: ctx.events.clone(),
                wait_ms: super::acp_admin::ADOPT_WAIT_MS,
                base: {
                    let (env, work_dir) = (queue_env.lock().unwrap().clone(), ctx.work_dir.clone());
                    Arc::new(move |cwd: &str| {
                        let req = super::partner_queue::Req { profile: "grok".into(), name: super::grok_adopt::worker_name(cwd, ""), cwd: cwd.to_string(), model: None, here: false };
                        super::partner_queue::build_cfg(&*env, &req, &work_dir).map_err(|e| format!("這台電腦沒有現成的 Grok 內建通道工作者，改用「開新夥伴」的 grok 設定也開不起來：{e}"))
                    })
                },
            })
        });
        let wd = &self.ctx.work_dir;
        Some(Arc::new(super::acp_admin::AcpAdminImpl {
            workers: self.workers.clone(),
            adopt,
            models_file: wd.join(super::acp_models::MODELS_FILE),
            partners_file: wd.join(super::partner_queue::PARTNERS_FILE),
            adopted_file: wd.join(ADOPTED_FILE),
            renames_file: wd.join(super::acp_renames::RENAMES_FILE),
            agents_file: self.ctx.agents_file.clone(),
            events: self.ctx.events.clone(),
        }))
    }

    fn stop(&self) {
        for s in self.workers.lock().unwrap().iter() {
            s.handle.stop();
        }
    }

    /// 寄給改名前舊名的信：7 天內換成那一位現在的名字（照改名時記下的固定編號鍵認人）。
    /// 舊名現在還是某個工作者的名字、或那一位已經不在清單裡，就不換
    fn canonical_name(&self, name: &str) -> Option<String> {
        let ws = self.workers.lock().unwrap();
        if holding(&ws, name).is_some() {
            return None;
        }
        let list = super::acp_renames::read(&self.ctx.work_dir.join(super::acp_renames::RENAMES_FILE), now_ms());
        let key = super::acp_renames::resolve(&list, name)?;
        super::acp_admin::keyed(&ws, key).map(|s| s.name.clone())
    }

    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        Box::pin(async move {
            let ws: Vec<WorkerHandle> = self.workers.lock().unwrap().iter().map(|s| s.handle.clone()).collect();
            for w in &ws {
                w.maybe_revive();
            }
            crate::launch::tasks::set_told(ws.iter().map(|w| (w.pid(), w.background())));
            crate::bridge::usage_totals::acp::set_totals(ws.iter().filter_map(|w| w.spent()));
            for w in ws.iter().filter(|w| w.cfg().protocol == "agy-stream") {
                crate::bridge::usage_totals::agy::know(&w.session_id());
            }
            Some(ws.iter().filter(|w| w.listed()).map(|w| Self::window_of(w)).collect())
        })
    }

    fn down_windows(&self) -> Vec<Window> {
        self.workers.lock().unwrap().iter().filter(|s| !s.handle.listed()).map(|s| Window { status: Some("stopped".into()), ..Self::window_of(&s.handle) }).collect()
    }

    fn down_reply(&self, asked: &str) -> Option<String> {
        self.workers.lock().unwrap().iter().find(|s| names_clash(&s.name, asked))?.handle.down_reply()
    }

    fn deliver(&self, id: &str, to: &str, text: &str) -> Result<(), String> {
        let Some(w) = holding(&self.workers.lock().unwrap(), to).map(|s| s.handle.clone()) else { return Err(format!("沒有名叫 {to} 的 acp 工作者")) };
        let (node, agent, body) = parse_mail_text(text);
        // 在等授權的是哪一位照固定編號鍵找；收件名只用來認出這封信寄給誰
        let answered = w.cfg().key().map(|k| self.approvals.handle_reply(&k, &node, &agent, &body)).filter(|r| r.handled);
        if let Some(r) = answered {
            let _ = self.ctx.events.send(EngineEvent::Sent(id.to_string()));
            if let Some(note) = r.note {
                let _ = self.ctx.events.send(EngineEvent::Reply { from: to.to_string(), text: note, mail_id: Some(id.to_string()) });
            }
            let _ = self.ctx.events.send(EngineEvent::Replied(id.to_string()));
            return Ok(());
        }
        // 要不要把回覆寄回：和橋同一條規則——抬頭的 reply=yes|no 是寄件人明說的，有就只看它；
        // reply=?（舊信沒有欄位）才退回看內文標記。寄件人是收發室的系統信照舊不寄回
        let no_reply = !wants_reply(head_reply(text), &body) || crate::notice_name::is_system_notice_name(&agent);
        // 群組訊息（#1366）：可以不回。這一輪沒文字＝看過不回，不當失敗；有文字照舊貼回群組
        let room = crate::bridge::rooms::is_room_text(text);
        w.enqueue(Job { id: id.to_string(), text: text.to_string(), sender_node: node, sender_agent: agent, no_reply, room });
        Ok(())
    }
}

#[cfg(test)]
mod roster_session_tests {
    use super::roster_session_ok;

    #[test]
    fn 名單的對話編號_只帶後台收得下的格式() {
        for ok in ["15deff0c-d2a6-4a8f-b6b9-6cb4fb9007df", "01a16c71-c809-7650-898d-fde24188667f", "sess_0001", "abcdefgh", &"a".repeat(80)] {
            assert!(roster_session_ok(ok), "{ok}");
        }
        for bad in ["", "short", "有中文的編號12345", "has space 123", "a/b/c/d/e/f/g", "../../etc/pwd1", &"a".repeat(81)] {
            assert!(!roster_session_ok(bad), "{bad}");
        }
    }
}

mod archived_hold;
