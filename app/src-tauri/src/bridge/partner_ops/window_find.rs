use super::*;

pub(crate) struct TurnGuard {
    ops: Arc<PartnerOps>,
    key: String,
}

impl Drop for TurnGuard {
    fn drop(&mut self) {
        self.ops.release(std::slice::from_ref(&self.key));
    }
}

impl PartnerOps {
    /// `claim` 一個位子並交給 `TurnGuard` 看管；搶不到回 None
    pub(super) fn turn_guard(self: &Arc<Self>, key: String) -> Option<TurnGuard> {
        if !self.claim(std::slice::from_ref(&key)) {
            return None;
        }
        Some(TurnGuard { ops: self.clone(), key })
    }

    pub(crate) fn new(relay: Arc<Relay>, log: Arc<BridgeLog>, handoff_dir: PathBuf, env: Arc<dyn OpsEnv>, dirs: OpsDirs, protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync>) -> Arc<PartnerOps> {
        let results = super::super::result_outbox::ResultOutbox::new(relay.clone(), log.clone(), env.handover_record().map(|f| f.with_file_name("unsent-op-results.json")));
        Arc::new(PartnerOps {
            handed: crate::handed::Handed::of(env.handover_record().as_deref()),
            results,
            relay,
            log,
            corr: CorrLog::new(handoff_dir.clone()),
            handoff_dir,
            env,
            dirs,
            protect,
            directory: Mutex::new(None),
            off: AtomicBool::new(false),
            warned: AtomicBool::new(false),
            seen: Mutex::new(HashSet::new()),
            inflight: Mutex::new(HashSet::new()),
            handing: Default::default(),
            cmds: Mutex::new(std::collections::HashMap::new()),
            acp: Mutex::new(None),
            grok_home: Mutex::new(None),
            local_mail: Default::default(),
            closed: Mutex::new(Vec::new()),
            inherits: Default::default(),
            launch_armed: Mutex::new(Vec::new()),
            compact: Mutex::new(Default::default()),
            record_left: Mutex::new(Default::default()),
            pi_queue: Mutex::new(Default::default()),
        })
    }

    /// 一筆指令的身分：互斥鍵照指令帶的夥伴代號（`lock_key`），現名取那位唯一一扇活視窗的（`partner_windows`）。
    /// 名字不參與：遠端改名、換班換掉視窗，同一位還是同一把鍵，第二件操作照樣被擋
    pub(super) fn window_ident(&self, partner_id: &str) -> WindowIdent {
        let ids: Vec<PartnerId> = partner_id.parse().ok().into_iter().collect();
        let raw = match self.partner_windows(&ids).as_slice() {
            [w] => Some(w.raw.clone()),
            _ => None,
        };
        WindowIdent { key: lock_key(partner_id), raw }
    }

    /// 佔這幾位的操作位：任何一把已經有人佔著就搶不到（一把都不佔）；搶到全部一起佔。
    /// 所有 `inflight` 的寫入都只在這裡（守門：`name_gate.rs` 的 G8）
    pub(super) fn claim(&self, keys: &[String]) -> bool {
        let mut held = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        if keys.iter().any(|k| held.contains(k)) {
            return false;
        }
        held.extend(keys.iter().cloned());
        true
    }

    /// 放掉 `claim` 佔的鍵（搶到的人做完一定要放；沒搶到的不能放）
    pub(super) fn release(&self, keys: &[String]) {
        let mut held = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
        for k in keys {
            held.remove(k);
        }
    }

    /// 有沒有任何一位的操作（換班、重開、喚醒、斜線指令）做到一半（#2863：自己更新要等）
    pub(crate) fn busy(&self) -> bool {
        !self.inflight.lock().unwrap_or_else(|e| e.into_inner()).is_empty() || !self.handing.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    /// 搶這位夥伴的操作位；結果是 `Turn::First` 時做完要 `release`
    pub(super) fn take_turn_with(&self, id: &WindowIdent, op: &str) -> Turn {
        if self.claim(std::slice::from_ref(&id.key)) {
            Turn::First
        } else if self.close_allowed_during_handoff(op, &id.key) {
            Turn::CloseDuringHandoff
        } else {
            Turn::Busy
        }
    }

    /// 這台電腦活著的互動式 Claude 視窗裡 `pick` 挑中的。
    /// 只用 sessions 檔找，現名一定是檔裡的值（不是手機傳來的字串）
    pub(super) fn live_windows(&self, pick: impl Fn(&LiveWin) -> bool) -> Vec<LiveWin> {
        let os = self.env.os();
        let table = os.processes();
        console::read_sessions(&self.dirs.sessions)
            .iter()
            .filter(|s| s.get("kind").and_then(Value::as_str).map(|k| k == "interactive").unwrap_or(true))
            .filter_map(|s| {
                let pid = u32::try_from(s.get("pid").and_then(Value::as_u64)?).ok()?;
                let w = LiveWin {
                    pid,
                    session_id: s.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string(),
                    raw: s.get("name").and_then(Value::as_str)?.to_string(),
                    started_ms: s.get("startedAt").and_then(Value::as_u64).unwrap_or(0),
                };
                (pick(&w) && self.session_live(s, &table) && pid != 0 && os.alive(pid)).then_some(w)
            })
            .collect()
    }

    /// 夥伴目錄裡這幾位現在開著的視窗：目錄記著程序的認程序（建立時間查得到時要是同一個程序），沒記程序的認對話編號。
    /// 沒接目錄、認不得的代號一扇都不算
    pub(super) fn partner_windows(&self, ids: &[PartnerId]) -> Vec<LiveWin> {
        let Some(directory) = self.directory.lock().unwrap().clone() else {
            return Vec::new();
        };
        let wanted: Vec<Partner> = ids.iter().filter_map(|id| directory.get(id)).collect();
        let os = self.env.os();
        self.live_windows(|w| {
            wanted.iter().any(|p| match p.process {
                Some(ProcRef(pid, _)) => pid == w.pid && os.started_ms(pid).is_none_or(|at| directory.by_process(ProcRef(pid, at)).as_ref() == Some(&p.id)),
                None => p.session.as_ref().is_some_and(|s| s.to_string() == w.session_id),
            })
        })
    }

    /// 關閉（或移除）成功才記下視窗名字；失敗、其他動作都不記。
    /// `raw`＝操作一開始（視窗還活著時）照夥伴代號找到的視窗現名（`window_ident`）：收發室存檔是用現名記的，
    /// 指令的 `op.name` 可能不是視窗現名、或操作途中已經改過名；沒找到視窗才退回 `op.name`
    pub(crate) fn note_closed(&self, op: &Op, r: &OpResult, raw: Option<&str>) {
        if r.status != "ok" || !(op.op == "close" || op.op == "remove") || op.name.is_empty() {
            return;
        }
        let name = raw.filter(|n| !n.is_empty()).unwrap_or(&op.name);
        let mut v = self.closed.lock().unwrap_or_else(|e| e.into_inner());
        if v.len() < CLOSED_MAX && !v.iter().any(|x| x == name) {
            v.push(name.to_string());
        }
    }

    /// 取走目前記著的關閉名字
    pub(crate) fn take_closed(&self) -> Vec<String> {
        std::mem::take(&mut *self.closed.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// 真實環境版：收發室視窗名與 ASN 自己的 worker pid 受保護
    pub(crate) fn system(relay: Arc<Relay>, log: Arc<BridgeLog>, data_dir: PathBuf, handoff_dir: PathBuf, sessions_dir: impl Into<crate::claude_dirs::Dirs>, status_dir: PathBuf, home: &Path, mailbox_name: String, worker_pid: Arc<dyn Fn() -> u32 + Send + Sync>) -> Arc<PartnerOps> {
        let control = status_dir.parent().map(|p| p.join("control")).unwrap_or_else(|| status_dir.join("control"));
        let sessions_dir: crate::claude_dirs::Dirs = sessions_dir.into();
        let projects = sessions_dir.sibling("projects");
        let relay2 = relay.clone();
        let local_mail = Arc::<crate::bridge::local_mail::LocalMail>::default();
        let relay3 = relay.clone();
        let protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync> = Arc::new(move |name, pid| is_protected(name, pid, &mailbox_name, &relay.window_name(), worker_pid()));
        let grok_home = super::engines::grok_adopt::grok_home_of(home);
        let ops = PartnerOps::new(relay3, log, handoff_dir, Arc::new(SystemOpsEnv { data_dir, relay: relay2, local_mail: local_mail.clone() }), OpsDirs { sessions: sessions_dir, status: status_dir, control, projects }, protect);
        ops.set_grok_home(grok_home);
        *ops.local_mail.lock().unwrap() = local_mail;
        ops
    }

    pub(crate) fn set_grok_home(&self, p: PathBuf) {
        *self.grok_home.lock().unwrap() = Some(p);
    }

    /// 後台回報的「視窗名 → 夥伴 ID」（往來記錄與交接檔資料夾都用它）
    /// 接上 ACP 工作者的管理入口（引擎載入後呼叫）
    pub(crate) fn set_acp(&self, a: Arc<dyn AcpAdmin>) {
        *self.acp.lock().unwrap() = Some(a);
    }

    pub(super) fn acp_admin(&self) -> Option<Arc<dyn AcpAdmin>> {
        self.acp.lock().unwrap().clone()
    }
}
