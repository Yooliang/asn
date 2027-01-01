//! Core：建構、測試注入點與各種 set_* 設定。
use super::*;

impl Core {
    pub fn new(cfg: Config, relay: Arc<Relay>, sink: Arc<dyn WorkerSink>, nonce: &str, log: Arc<BridgeLog>, alive: Arc<dyn Fn(u32) -> bool + Send + Sync>, now: u64) -> Core {
        let cursors = Cursors::load(&cfg.work_dir);
        let held = HeldStore::load(&cfg.work_dir);
        let (seats, seats_note) = super::super::room_seats::Seats::load(&cfg.work_dir);
        let first_lines = first_line::FirstLines::load(&cfg.work_dir);
        let tip_texts = super::super::mail::tips::TipTexts::at(&if cfg!(test) { cfg.work_dir.clone() } else { cfg.ledger_home.clone() });
        let (mut outbox, mut outbox_logs, outbox_notify) = outbox::Outbox::load(&cfg.work_dir);
        outbox.apply_tomb(now, &mut outbox_logs);
        let (room_outbox, room_outbox_note) = room_outbox::RoomOutbox::load(&cfg.work_dir, &seats);
        outbox_logs.extend(room_outbox_note);
        outbox_logs.extend(seats_note);
        let corr = CorrLog::new(cfg.handoff_dir.clone());
        let unmoved = Arc::new(identity::unmoved::Unmoved::load(&cfg.work_dir, log.clone()));
        let typed_book = Arc::new(typed_mail::TypedBook::load(&cfg.work_dir, now));
        let terminal = typed_terminal::Terminal::load(&cfg.work_dir, now);
        let ledger = ledger_mail::LedgerMail::new(&cfg.ledger_home);
        let mut c = Core {
            down: vec![],
            cfg, relay, sink, parser: Parser::new(nonce), log, alive, created: Arc::new(crate::heartbeat::process_started_ms), security_applied: Arc::new(crate::bridge::refresh_perm_phone), claude_check: Self::default_claude_check(), elevated_check: crate::launch::integrity::real_checker(), awaiting_src: crate::launch::awaiting::real_source(), sync_dup_told: HashSet::new(), now, roster: vec![], roster_ok: false, roster_warned: false, roster_dropped_told: HashSet::new(), roster_withheld_told: Default::default(), roster_clip_told: HashSet::new(), name_rule_told: Default::default(), relabel_told: Default::default(),roster_health: Arc::default(), sys_alert: Default::default(), roster_fail_since: None, roster_fail_told: false, seen: HashSet::new(), pending: vec![],
            last_requester: HashMap::new(), first_lines, local_mail: Default::default(), tip_texts, rules_given: HashMap::new(), notes_given: HashMap::new(), logins_said: HashMap::new(), unaddressed_id: None, notice_ids: HashMap::new(), notice_windows: HashMap::new(), self_handled: HashSet::new(), ack_wait: HashMap::new(), channel_wait: HashSet::new(), channel_back: HashSet::new(), room_redo: HashMap::new(), reply_fail: HashSet::new(), reject_notified: HashSet::new(), room_trig: HashMap::new(), up_retry: Default::default(), outbox, room_outbox, outbox_bad_pending: None, outbox_bad_retry_at: 0, unrouted: HashSet::new(), owner_receipts: vec![], owner_receipt_at: HashMap::new(), codex_probe: Self::default_codex_probe(), codex_probed: Default::default(), talks_moved: Vec::new(),
            last_saved: String::new(), persist_failed: false, pruned_at: 0, fail_step: 0, retry_at: None, cursors, held, seats, cursor_warned: false, rooms_behind: false, rooms_bell: Arc::default(), ops_none: false, roster_sent: None, partner_sent: None, launcher: None, partner_ops: None, mod_src: Arc::new(crate::claude_mod::current_report), mod_sent: None, legacy_src: default_legacy_src(), roster_fp: None, roster_at: 0, remote_flags_sent: None, remote_flags_fails: 0, remote_flags_fail_at: 0, engines: None, claude_roster: vec![], snapshot_err: None, corr, unmoved,
            identity: identity::Identity::new(), partner_off: false, partner_warned: false, usage_sent_gen: 0, usage_sent_at: 0, partner_fail: Default::default(), partner_health: Arc::default(), keyless: Default::default(), partner_dropped_told: vec![], launcher_reply_told: String::new(), own_device: std::sync::Mutex::new((None, 0)), respond_open: false, fwd_turn_open: None, fwd_gated: false, respond_sent: String::new(), active: HashMap::new(), dup_held: HashMap::new(),
            wait_alerts: Default::default(), wait_retry_at: 0, login_alerts: Default::default(), pi_logins: Default::default(), shared_logins: Default::default(), stuck_todo: Vec::new(), stuck_retry_at: 0, auto_notices: Default::default(), login_retry_at: 0, mux_notice_retry_at: 0, mux_resume_notice_retry_at: 0, mux_blind_retry_at: 0, no_plugin: Default::default(), mux_pending: Default::default(), mux_lost: Default::default(), mux_exited: Default::default(), mux_pending_at: 0, archive_next_at: 0, archive_warned: false, just_closed: Default::default(), wait_fields_warned: false, quota_until: 0, hold_auth: false, held_auth: HashSet::new(), hold_since: 0, relogin_since: Self::default_relogin_check(), wake_report: Self::default_wake_report(), quota_jitter: Arc::new(|| u64::from(crate::relay::jitter_rand()) % (QUOTA_JITTER_MAX_MS + 1)),quota_ep: None, held_items: HashMap::new(), fwd_items: HashMap::new(), fwd_rooms: HashMap::new(), bounce_notices: HashSet::new(), room_fail_notices: HashMap::new(), worker_fails: 0, rotate: Default::default(), late_from: None, fwd_text: HashMap::new(), misrouted_once: HashSet::new(), misroute_notified: HashSet::new(), ack_retry: Vec::new(), ack_retry_at: 0, ack_retry_gap: 0, recent_forwards: Vec::new(), past: Default::default(), timers: Vec::new(), background: Vec::new(), background_left: Vec::new(), held_open: Vec::new(), fwd_origin: HashMap::new(), told_only: HashMap::new(), hold_sent: None, hold_try_at: 0, cap_sent: false, next_probe_at: 0, probe_id: None, probe_misses: 0, probe_after_reset: false, probe_prev_until: 0, held_first: HashMap::new(), known: super::known::Known::default(), window_probe: Self::default_window_probe(), probed: HashMap::new(), seen_run: HashSet::new(), missing: HashMap::new(), started_at: 0, awaiting: HashMap::new(), awaiting_told: HashSet::new(), await_first: HashMap::new(), exact_ids: HashMap::new(), exact_verified: false, selftest_slot: Arc::new(std::sync::Mutex::new(None)), selftest_busy: false, selftest_next_at: 0, selftest_src: Arc::new(selftest::real_selftest), not_applied_once: HashSet::new(), unsent_once: HashSet::new(), handed_again: HashSet::new(), probing: false, self_pull_first: HashMap::new(), self_pull_told: HashSet::new(), unbound_told: HashSet::new(), rename_prev: Vec::new(), rename_told: Default::default(), claude_same_told: Default::default(), relabel: Arc::new(|old, new| crate::launch::term::relabel_partner(old, new)), terms_noted: Default::default(), term_noter: term_note::real(), term_layout: term_note::layout(), window_tells: Vec::new(), typed_book, room_gave_up: Vec::new(), owner_submit: Default::default(), terminal, respond_gap: Default::default(), worker_down: Default::default(), respond_left: HashSet::new(), redo_parts: HashMap::new(), respond_pause: None, respond_told: HashSet::new(), talks: Default::default(), ledger,
        };
        if let Some(why) = c.typed_book.unreadable() {
            c.log.line(&format!("typed-mails.json unreadable, owner mail is not typed: {why}"));
        }
        if let Some(why) = c.terminal.unreadable() {
            c.log.line(&format!("{} unreadable, nothing is typed into terminals and owner mail sent before now is not sent again: {why}", crate::launch::typing::letter::LETTER_BOOK));
        }
        c.restore();
        c.restore_flights(now);
        for w in &outbox_logs {
            c.log.line(w);
        }
        if outbox_notify {
            c.outbox_bad_pending = Some(now);
        }
        if !c.outbox.items.is_empty() {
            c.log.line(&format!("reply outbox restored: {} item(s)", c.outbox.items.len()));
        }
        c.up_report_lost();
        c.started_at = now;
        c.known = super::known::Known::load(&c.cfg.work_dir.join(super::known::KNOWN_FILE), now);
        if let Some(note) = c.known.load_note() {
            c.log.line(note);
        }
        c.load_directory(now);
        c.wait_alerts = super::wait_alert::WaitAlerts::load(&c.cfg.work_dir.join(super::wait_alert::WAIT_FILE), now);
        c.login_alerts = super::login_alert::LoginAlerts::load(&c.cfg.work_dir.join(super::login_alert::LOGIN_FILE), now);
        super::forward_gate::prune_files(&c.cfg.work_dir, None);   // 上次留下的內文檔與已套用紀錄不再有用
        if c.cfg.forward_exact && c.cfg.forward_exact_unverified {
            c.log.line("forward-exact forced on: 未驗證（沒有通過自我測試，只給開發機用）");
        }
        #[cfg(all(term_host, not(test)))]
        c.known.set_boot(crate::launch::boot_ms(now));
        c
    }

    /// 測試用：待補 ack 的清單
    #[cfg(test)]
    pub fn test_ack_retry(&self) -> &[String] {
        &self.ack_retry
    }

    /// 測試用：模擬待補 ack 的清單不見了
    #[cfg(test)]
    pub fn test_forget_ack_retry(&mut self) {
        self.ack_retry.clear();
        self.ack_retry_at = 0;
    }

    /// 測試用：記下 ack 失敗
    #[cfg(test)]
    pub fn test_note_ack_failed(&mut self, ids: &[String]) {
        self.note_ack_failed(ids);
    }

    /// 測試用：換掉自我測試的做法
    #[cfg(test)]
    pub fn test_set_selftest(&mut self, f: impl Fn(&str, &std::path::Path) -> (Option<String>, forward_selftest::Outcome) + Send + Sync + 'static) {
        self.selftest_src = Arc::new(f);
    }

    /// 測試用：原文替換現在生效嗎
    #[cfg(test)]
    pub fn test_exact_active(&self) -> bool {
        self.exact_active()
    }

    /// 測試用：自我測試的背景工作做完了沒
    #[cfg(test)]
    pub fn test_selftest_busy(&self) -> bool {
        self.selftest_busy
    }

    /// 測試用：原文替換的編號是不是空的
    #[cfg(test)]
    pub fn exact_ids_empty(&self) -> bool {
        self.exact_ids.is_empty()
    }

    #[cfg(test)]
    pub fn test_tell_window_pid(&mut self, pid: u32, text: &str) {
        self.window_tells.push((pid, text.to_string()));
        self.flush_window_tells();
    }

    #[cfg(test)]
    pub fn test_register_forward(&mut self, id: &str, to: &str, text: &str) -> String {
        self.register_forward(id, to, text)
    }

    /// 測試用：直接走「改寫沒套上」的處理（正常流程裡舊紀錄會先被一般清理清掉，要直接測這一支才看得到它自己清不清）
    #[cfg(test)]
    pub fn test_rewrite_failed(&mut self, id: &str) {
        self.exact_rewrite_failed(id)
    }

    #[cfg(test)]
    pub(in crate::bridge) fn fwd_hand(&mut self, id: &str, to: &str, text: &str) -> Result<(), String> {
        self.deliver(id, to, text)
    }

    #[cfg(test)]
    pub fn fwd_probe(&self, id: &str) -> Option<(String, String)> {
        self.fwd_text.get(id).cloned()
    }

    pub fn sink(&self) -> Arc<dyn WorkerSink> {
        self.sink.clone()
    }

    /// 接上其他引擎（第五段）。沒接＝只有 Claude 視窗
    pub fn set_engines(&mut self, e: Arc<EngineSet>) {
        if let (Some(p), Some(a)) = (&self.partner_ops, e.acp_admin()) {
            p.set_acp(a);
        }
        if let Some(cmd) = self.cfg.attach_cmd.clone() {
            let log = self.log.clone();
            e.set_files(crate::bridge::attach_ready::AttachReady { cmd, fetch: crate::bridge::attach_ready::from_relay(self.relay.clone(), self.cfg.work_dir.clone()), log: Arc::new(move |l| log.line(&l)) });
        }
        self.engines = Some(e);
    }

    /// 引擎回報：已轉交／失敗／回覆／名單有變
    pub async fn on_engine_event(&mut self, ev: EngineEvent, now: u64) {
        self.now = now;
        match ev {
            EngineEvent::Sent(id) => self.on_sent(&id).await,
            EngineEvent::Fail(id, reason) => self.on_fail(&id, &reason).await,
            EngineEvent::UpstreamFail { id, reason, retryable } => self.on_upstream_fail(&id, &reason, retryable).await,
            EngineEvent::TurnOk { worker, id } => self.on_turn_ok(&worker, &id).await,
            EngineEvent::Reply { from, text, mail_id } => self.on_engine_reply(&from, &text, mail_id).await,
            EngineEvent::Later { from, id, text } => self.on_later(&from, &id, &text).await,
            EngineEvent::Timer { task, asked_by } => self.on_timer(task, asked_by),
            EngineEvent::Background { id, on } => self.on_background(id, on),
            EngineEvent::Held(id, hold) => self.on_held(&id, hold).await,
            EngineEvent::RosterChanged(engine) => {
                if let Some(e) = self.engines.clone() {
                    e.refresh_one(engine).await;
                }
                self.refresh_roster(now).await;
            }
            EngineEvent::RosterRefreshed => self.refresh_roster(now).await,
            EngineEvent::Replied(id) => {
                channel_turns::clear(&self.cfg.work_dir, &id);
                let channel = self.channel_wait.remove(&id);
                let failed = self.reply_fail.remove(&id);
                if channel {
                    self.remove(&id);
                    self.ack_wait.remove(&id);
                    self.ack_ids(&[id]).await;
                } else if self.ack_wait.remove(&id).is_some() && !failed {
                    self.ack_ids(&[id]).await;
                }
            }
        }
        self.report_owed().await;
    }

    pub fn set_partner_ops(&mut self, p: Arc<PartnerOps>) {
        if let Some(a) = self.engines.as_ref().and_then(|e| e.acp_admin()) {
            p.set_acp(a);
        }
        p.set_directory(self.directory_handle());
        self.local_mail = p.local_mail.lock().unwrap().clone();
        p.set_compact_store(self.cfg.work_dir.join(super::super::compact::LEDGER_FILE));
        self.note_compact_handoff();
        p.replay_handover_next();
        self.owner_submit.use_ops(p.clone());
        self.partner_ops = Some(p);
    }

    pub(in crate::bridge) fn partner_ops_handle(&self) -> Option<Arc<PartnerOps>> {
        self.partner_ops.clone()
    }

    pub fn set_mod_source(&mut self, f: Arc<dyn Fn() -> Option<Value> + Send + Sync>) {
        self.mod_src = f;
    }

    /// 換掉名單頂層 used_legacy_env 的來源（測試用；正式一律是 envc 的全域記錄）
    #[cfg(test)]
    pub fn set_legacy_env_source(&mut self, f: Arc<dyn Fn() -> Vec<String> + Send + Sync>) {
        self.legacy_src = f;
    }

    pub fn set_created(&mut self, f: Arc<dyn Fn(u32) -> Option<u64> + Send + Sync>) {
        self.created = f;
    }

    /// 換掉「這個 pid 是不是 claude 程序」的判斷（測試用；正式用 live_process::real_is_claude）
    #[cfg(test)]
    pub fn set_claude_check(&mut self, f: Arc<dyn Fn(u32) -> bool + Send + Sync>) {
        self.claude_check = f;
    }

    /// 換掉「視窗是不是比 ASN 高權限」的判斷（測試用；正式用 launch::integrity::real_checker）
    #[cfg(test)]
    pub fn set_elevated_check(&mut self, f: crate::launch::integrity::ElevatedCheck) {
        self.elevated_check = f;
    }

    /// 換掉「在等本人按確認的夥伴」的來源（測試用；正式用 launch::awaiting::real_source）
    #[cfg(test)]
    pub fn set_awaiting_source(&mut self, f: crate::launch::awaiting::AwaitingSource) {
        self.awaiting_src = f;
    }

    /// 目前用的「是不是 claude 程序」判斷（遠端開視窗的名單也用同一份，測試換掉時一起換）
    pub fn claude_check(&self) -> Arc<dyn Fn(u32) -> bool + Send + Sync> {
        self.claude_check.clone()
    }

    #[cfg(test)]
    pub(super) fn default_claude_check() -> Arc<dyn Fn(u32) -> bool + Send + Sync> {
        Arc::new(|_| true)
    }

    pub fn set_launcher(&mut self, l: Arc<Launcher>) {
        self.launcher = Some(l);
    }
}
