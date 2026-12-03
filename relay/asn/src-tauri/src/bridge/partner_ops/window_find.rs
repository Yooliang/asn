//! PartnerOps：建構、名字對照、一次只做一件的鎖、找活著的視窗。
use super::*;

impl PartnerOps {
    pub(crate) fn new(relay: Arc<Relay>, log: Arc<BridgeLog>, handoff_dir: PathBuf, env: Arc<dyn OpsEnv>, dirs: OpsDirs, protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync>) -> Arc<PartnerOps> {
        Arc::new(PartnerOps {
            relay,
            log,
            corr: CorrLog::new(handoff_dir.clone()),
            handoff_dir,
            env,
            dirs,
            protect,
            names: Mutex::new(Default::default()),
            directory: Mutex::new(None),
            off: AtomicBool::new(false),
            warned: AtomicBool::new(false),
            seen: Mutex::new(HashSet::new()),
            inflight: Mutex::new(HashSet::new()),
            handing: Mutex::new(HashSet::new()),
            cmds: Mutex::new(std::collections::HashMap::new()),
            acp: Mutex::new(None),
            grok_home: Mutex::new(None),
            closed: Mutex::new(Vec::new()),
            compact: Mutex::new(Default::default()),
        })
    }

    /// 改讀 Core 那一份對照表（只換讀的是哪一份，不寫入內容；寫入只在 Core 的 `replace_name_map`）
    pub(crate) fn share_names(&self, shared: super::name_map::SharedNames) {
        *self.names.lock().unwrap_or_else(|e| e.into_inner()) = shared;
    }

    /// 共用的那一份對照表（Arc，不是內容）
    pub(crate) fn names_arc(&self) -> super::name_map::SharedNames {
        self.names.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 這一刻的對照內容，只在一次查詢裡短暫用（不存起來，所以不會過期）
    pub(super) fn names(&self) -> super::name_map::NameMap {
        super::name_map::read_names(&self.names_arc()).clone()
    }

    /// 一筆指令的身分：互斥鍵照指令帶的夥伴代號（`lock_key`），現名取那位唯一一扇活視窗的（`partner_windows`）。
    /// 名字與名字對照表都不參與：遠端改名、對照表換了、換班換掉視窗，同一位還是同一把鍵，第二件操作照樣被擋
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

    /// 活著的視窗裡，現名或 ASN 用的名字對得上 `name` 的：(pid, sessionId, 現名)。
    /// 分辨 pi 視窗、換班前查同名用；遠端操作找目標與互斥鍵不用它（照夥伴代號）
    pub(super) fn live_hits(&self, name: &str) -> Vec<(u32, String, String)> {
        let names = self.names();
        self.live_windows(|w| names.window_is(&w.raw, name)).into_iter().map(|w| (w.pid, w.session_id, w.raw)).collect()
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

    /// 這個名字（現名或 ASN 用的名字）現在有沒有活著的 Claude 視窗（只看程序活著，不看 kind／session_live，與舊的撞名檢查一致）。
    /// `except_pid`：不算這一個視窗（改名時目標自己的 ASN 用的名字不能擋住自己）
    pub(super) fn claude_name_taken(&self, name: &str, except_pid: Option<u32>) -> bool {
        let os = self.env.os();
        let names = self.names();
        console::read_sessions(&self.dirs.sessions).iter().any(|s| {
            let pid = s.get("pid").and_then(Value::as_u64);
            s.get("name").and_then(Value::as_str).is_some_and(|raw| names.window_is(raw, name)) && pid.is_some_and(|p| p != 0 && except_pid.map_or(true, |e| u64::from(e) != p) && os.alive(p as u32))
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
    pub(crate) fn system(relay: Arc<Relay>, log: Arc<BridgeLog>, data_dir: PathBuf, handoff_dir: PathBuf, sessions_dir: PathBuf, status_dir: PathBuf, mailbox_name: String, worker_pid: Arc<dyn Fn() -> u32 + Send + Sync>) -> Arc<PartnerOps> {
        let control = status_dir.parent().map(|p| p.join("control")).unwrap_or_else(|| status_dir.join("control"));
        let projects = sessions_dir.parent().map(|p| p.join("projects")).unwrap_or_else(|| sessions_dir.join("projects"));
        let relay2 = relay.clone();
        let relay3 = relay.clone();
        // ASN 視窗名每次判斷時現讀（改名後立刻跟著換，不能啟動時抓一次就固定）
        let protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync> = Arc::new(move |name, pid| is_protected(name, pid, &mailbox_name, &relay.window_name(), worker_pid()));
        // sessions_dir＝<家>/.claude/sessions，grok 的資料夾在 <家>/.grok
        let grok_home = sessions_dir.parent().and_then(Path::parent).map(super::engines::grok_adopt::grok_home_of);
        let ops = PartnerOps::new(relay3, log, handoff_dir, Arc::new(SystemOpsEnv { data_dir, relay: relay2 }), OpsDirs { sessions: sessions_dir, status: status_dir, control, projects }, protect);
        if let Some(g) = grok_home {
            ops.set_grok_home(g);
        }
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
