//! Core：名單上傳、本機視窗監看、夥伴同步。
use super::*;

impl Core {
    // ---- 名單 ----
    /// 即時監看（每 watch_ms 一次）：只讀本機 sessions 與外掛狀態檔，名字／狀態／說明和上次回報時不同
    /// （心跳只改 at，不算）且距上次回報已過防抖間隔，就立刻整份回報名單（後台再通知別台設備重拉）。回傳有沒有回報。
    pub async fn watch_local(&mut self, now: u64) -> bool {
        // 本機「允許別台看畫面／打字」的開關改了：馬上補報一次，不等下一輪（開關很少動，不套防抖間隔）
        // 沒報成功（後台不通、名單讀不到）就照退避時間再試（10 秒起、加倍、上限 30 秒），退避期間照一般流程往下走
        if !roster::flags_due(self.remote_flags(), self.remote_flags_sent) {
            self.remote_flags_fails = 0;
        } else if roster::flags_retry_due(now, self.remote_flags_fail_at, self.remote_flags_fails) {
            self.refresh_roster(now).await;
            if roster::flags_due(self.remote_flags(), self.remote_flags_sent) {
                self.remote_flags_fails = self.remote_flags_fails.saturating_add(1);
                self.remote_flags_fail_at = now;
                return false;
            }
            self.remote_flags_fails = 0;
            return true;
        }
        // 只讀這一次，指紋用拿掉收發室的；系統管理員標記只有整份清單的快照用得到，這裡不查
        let Some(all) = self.read_local_round(false, now) else {
            return false;
        };
        let l = roster::without_excluded(&all, self.sink.pid(), &self.cfg.mailbox_name);
        let fp = roster::local_fingerprint(&l);
        if !roster::push_due(&fp, self.roster_fp.as_deref(), now, self.roster_at, self.cfg.watch_gap_ms) {
            return false;
        }
        self.refresh_roster(now).await;
        true
    }

    /// 本機兩個開關的現值（讀 bridge.json）；沒有資料夾（測試、只有引擎模式）＝None，名單就不帶這兩個欄位
    pub(super) fn remote_flags(&self) -> Option<(bool, bool)> {
        self.cfg.data_dir.as_ref().map(|d| match self.cfg.view_gate {
            // 無視窗版：沒有看畫面輪詢（自動回信）或設備金鑰沒有系統保護時，開關開著也沒有作用，照實報關
            Some(can) if !can(d) => (false, false),
            _ => roster::remote_flags(&super::read_settings(d)),
        })
    }

    /// 無視窗版回「這台現在能不能被看畫面」（說明句照它換）；視窗版是 None
    pub(in crate::bridge) fn headless_viewable(&self) -> Option<bool> {
        self.cfg.view_gate.map(|_| self.remote_flags().is_some_and(|(view, _)| view))
    }

    fn others_windows(&self) -> Vec<Window> {
        if !crate::bridge::own_windows::filtering() {
            return Vec::new();
        }
        let (alive, is_claude) = (self.alive.clone(), self.claude_check.clone());
        roster::read_every_session_with(&self.cfg.sessions_dir, |p, _| alive(p) && is_claude(p)).unwrap_or_default()
    }

    pub async fn refresh_roster(&mut self, now: u64) {
        self.now = now;
        let all = self.read_local_round(true, now);
        let engine_ok = self.engines.as_ref().map(|e| e.has_result()).unwrap_or(false);
        // Claude 讀不到、其他引擎也還沒有任何結果：名單不動（和以前一樣）
        if all.is_none() && !engine_ok && self.cfg.respond.is_none() {
            return;
        }
        if let Some(all) = all {
            let l = roster::without_excluded(&all, self.sink.pid(), &self.cfg.mailbox_name);
            let live: Vec<String> = l.iter().chain(&self.others_windows()).filter_map(|w| w.session_id.clone()).collect();
            if crate::claude_dirs::complete(&self.cfg.sessions_dir) {
                self.settle_submits().await;
                roster::cleanup_mod_status(&self.cfg.status_dir, &live, &self.typed_book.open_sids(), now, roster::MOD_STATUS_MAX_BYTES);
                roster::cleanup_mod_status(&self.cfg.status_dir.with_file_name(roster::SCREEN_DIR), &live, &[], now, roster::MOD_STATUS_MAX_BYTES);
                roster::cleanup_mod_status(&self.cfg.status_dir.with_file_name(command_list::DIR), &live, &[], now, command_list::MAX_BYTES);
            }
            self.roster_fp = Some(roster::local_fingerprint(&l));
            self.roster_at = now;
            self.claude_roster = l;
            self.sync_renames(now).await;
            self.tell_claude_same_names();
        }
        let mut list = self.claude_roster.clone();
        let not_mailbox = |w: &Window| w.name != self.cfg.mailbox_name;
        let name_free = |list: &[Window], one: &Window| !list.iter().any(|w| same_name(&w.name, &one.name));
        if let Some(e) = &self.engines {
            list.extend(e.windows().into_iter().filter(not_mailbox));
        }
        let created = self.created.clone();
        for e in crate::self_windows::live(&self.self_pull_dir(), &|p| created(p)) {
            let own = Window::self_pull(&e, now);
            if name_free(&list, &own) {
                list.push(own);
            }
        }
        if let Some(me) = self.cfg.respond.clone() {
            list.retain(|w| w.name != me);
            let st = self.respond_status();
            let mut own = Window::claude(&me, Some(st.into()), "", 0, now, None);
            own.worker_id = Some(partner_round::RESPOND_WORKER_ID.into());
            list.insert(0, own);
            self.respond_sent = st.to_string();
            self.roster_at = now;
        }
        if self.cfg.wait_alert {
            roster::mark_unknown_status(&mut list);
        }
        let receivable = list.len();
        let mut down = self.engines.as_ref().map(|e| e.down_windows()).unwrap_or_default();
        down.retain(|d| not_mailbox(d) && name_free(&list, d) && !list.iter().any(|w| w.worker_id.is_some() && w.worker_id == d.worker_id));
        list.extend(down);
        let asn = self.cfg.report_asn_window.then(|| self.relay.window_name());
        let (awaiting_src, awaiting_now) = (self.awaiting_src.clone(), now);
        let awaiting = tokio::task::spawn_blocking(move || awaiting_src(awaiting_now)).await.unwrap_or_default();
        let awaiting_ids = self.bind_partners(&mut list, asn.as_deref(), &awaiting, now);
        self.down = list.split_off(receivable);
        self.roster = list;
        self.follow_unaddressed();
        self.write_directory_snapshot();
        self.note_terms(&awaiting, &awaiting_ids, now).await;
        self.flush_window_tells();
        self.persist();
        self.roster_ok = self.roster.iter().all(|w| w.partner_id.is_some());
        self.note_known_windows(now);
        self.retry_unmoved(now);
        let (launcher, closed_reason) = match self.launcher.clone() {
            Some(l) => tokio::task::spawn_blocking(move || (l.summary(), l.closed_reason())).await.unwrap_or((Value::Null, None)),
            None => (Value::Null, self.cfg.respond.as_ref().map(|_| crate::bridge::launcher::CLOSED_RESPOND_MODE)),
        };
        let (registered, engines) = (super::procscan::registered_pids(&self.roster), self.engines.clone().filter(|_| super::procscan::enabled()));
        let (mut procs, snap, stranded) = tokio::task::spawn_blocking(move || {
            let snap = crate::launch::console::window_snapshot();
            let scan = super::procscan::enabled();
            let table = if scan { super::procscan::system_table() } else { Vec::new() };
            let registered = [registered, engines.as_ref().map(|e| e.window_pids()).unwrap_or_default()].concat();
            let services = engines.map(|e| e.service_pids()).unwrap_or_default();
            let mut procs = super::procscan::scan_roster(&table, std::process::id(), &registered, &services);
            super::procscan::mark_unattended(&mut procs, &|pid| super::procscan::stdin_on_terminal(std::path::Path::new("/proc"), pid));
            let stranded = crate::launch::console::stranded_partners(&table, &snap);
            (procs, snap, stranded)
        })
        .await
        .unwrap_or_default();
        roster::apply_hidden(&mut self.roster, &snap);
        crate::launch::console::reveal_stranded_windows(&self.roster, &stranded, &snap);
        crate::quota_readers::note_agy_roster(&self.roster, now as i64);
        procs.retain(|p| !awaiting.iter().any(|a| a.pids.contains(&p.pid)));
        procs.extend(awaiting.iter().enumerate().map(|(i, a)| super::procscan::ProcAgent { partner_id: awaiting_ids.get(i).cloned(), ..crate::launch::awaiting::proc_agent(a) }));
        let pi_loaded = self.engines.as_ref().is_some_and(|e| e.has("pi"));
        for p in procs.iter_mut() {
            p.hidden = roster::hidden_of(&snap, p.pid);
            // 前景（互動）pi 沒登記成可收信視窗：說明原因，不要看起來像一般自己開的程式（#467）。-p 等背景單次執行本來就不登記
            // Linux 不判斷前景／背景（place_unknown）：保留「偵測到，未接管」與啟動時間，不覆蓋成前景 pi 的說明
            if p.engine == "pi" && !p.background && !p.place_unknown {
                p.detail = Some(super::engines::pi_unregistered_detail(pi_loaded).to_string());
            }
        }
        self.active = roster::active_marks(&self.active, &self.roster, now);
        let withheld = self.roster_withheld();
        let mut upload: Vec<Window> = self.shown_windows().filter(|w| !w.partner_id.as_ref().is_some_and(|id| withheld.contains(id))).cloned().collect();
        self.known.display_windows(&mut upload, crate::bridge::name_gate::display_effective());
        let unreported: Vec<String> = upload.iter().filter_map(|w| w.partner_id.as_ref().filter(|id| self.identity.is_unreported(id)).map(|id| id.to_string())).collect();
        self.relay.offer_presence_states(roster::presence_states(&upload, &unreported));
        let flags = self.remote_flags();
        let mut body = roster::assemble_roster_body(roster::RosterBodyParts {
            windows: &upload,
            asn_window: asn.as_deref(),
            launcher,
            procs: &procs,
            active: Some(&self.active),
            legacy_env: (self.legacy_src)(),
            remote: flags,
            meta: Some(roster::UploadMeta { platform: crate::relay::platform_name(), launch_closed_reason: closed_reason }),
        });
        if let Some(agents) = body.get_mut("agents").and_then(Value::as_array_mut) {
            for a in agents {
                if a.get("partner_id").and_then(Value::as_str).is_some_and(|id| unreported.iter().any(|u| u == id)) {
                    if let Some(o) = a.as_object_mut() {
                        o.remove("partner_id");
                    }
                }
            }
        }
        let print = body.to_string();
        let due = roster::mod_report_due((self.mod_src)(), self.mod_sent.as_ref(), now);
        if let Some(m) = &due {
            body["mod"] = m.clone();
        }
        // 收發室 worker 額度用完而暫停收信到什麼時候（毫秒；null＝沒有）：值有變才附，給後台的收信監控抑制通知用
        // 後台在暫停開始時寄通知給擁有者（扣住筆數由這裡帶，設備名由後台讀；超過上限的旗標每次額度用完只帶一次）
        let hold = self.inbox_hold_until();
        let cap_due = self.hold_cap_due();
        let hold_due = self.hold_sent != Some(hold) || cap_due;
        if hold_due {
            body["inbox_hold_until"] = json!(hold);
            if hold.is_some() {
                body["inbox_hold_count"] = json!(self.quota_held_total());
            }
            // 扣信種類（登入失效 auth／額度 quota）：跟著暫停值一起附，暫停開始那一包後台才寄得出對的通知；沒暫停不帶
            if let Some(k) = self.inbox_hold_kind() {
                body["inbox_hold_kind"] = json!(k);
            }
            if cap_due {
                body["inbox_hold_capped"] = json!(true);
            }
        }
        self.note_roster_clips();
        if due.is_none() && !hold_due && self.relay.roster_may_rest() && super::resting(self.roster_sent.as_ref(), &print) {
            self.sync_partners(asn.as_deref(), now).await;
            return;
        }
        let names: Vec<String> = body["agents"].as_array().into_iter().flatten().filter_map(|a| a["name"].as_str().map(str::to_string)).collect();
        match self.relay.api("roster", Some(body)).await {
            Ok(resp) => {
                self.roster_sent = Some((print, tokio::time::Instant::now()));
                self.relay.note_roster_names(names);
                self.roster_warned = false;
                self.note_roster_post(true, now);
                self.note_roster_dropped(&resp);
                self.note_launcher_reply(&resp);
                if flags.is_some() {
                    self.remote_flags_sent = flags;
                }
                if hold_due {
                    self.hold_sent = Some(hold);
                    self.cap_sent = if hold.is_none() { false } else { self.cap_sent || cap_due };
                }
                if let Some(m) = due {
                    self.mod_sent = Some((m.to_string(), now));
                }
            }
            Err(e) => {
                self.relay.forget_roster_names();
                self.roster_sent = None;
                if !self.roster_warned {
                    self.log.line(&format!("roster post failed: {e} (will keep trying quietly)"));
                    self.roster_warned = true;
                }
                // 不只記一次 log：連續失敗滿 5 分鐘要讓使用者知道（原文已在上面的 log）
                self.note_roster_post(false, now);
            }
        }
        self.sync_partners(asn.as_deref(), now).await;
    }

    /// 夥伴同步（#109、#2479）：回報名單上每一位的代號與對話，後台照收；它說併掉或不收的編號套回目錄。
    /// 後台沒有這個動作（只有 404）就靜默停用、一切照舊；400 與其他失敗只記一次 log，下一輪再試（#2505）。
    /// 後台只丟名字有問題的那一筆、其餘照收，回應帶 dropped 時記一行 log。
    pub(super) async fn sync_partners(&mut self, asn: Option<&str>, now: u64) {
        // 要號和夥伴同步各有各的停用旗標：夥伴同步被停用也照要
        self.claim_partners(now).await;
        if self.partner_off {
            return;
        }
        self.note_sync_dups();
        self.note_withheld();
        let own = self.asn_partner_id();
        let usage = self.usage_report_rows(now);
        let body = roster::partner_body_with_usage(&self.reportable_windows(), asn.map(|n| (n, own.as_ref())), &usage);
        let sent = identity::sent_codes(&body);
        let (print, most) = super::partner_print(&body);
        if self.relay.roster_may_rest() && super::resting_within(self.partner_sent.as_ref(), &print, most) {
            return;
        }
        match self.relay.api("partner_sync", Some(body)).await {
            Ok(v) => {
                self.partner_sent = Some((print, tokio::time::Instant::now()));
                self.partner_warned = false;
                self.note_partner_ok();
                self.note_partner_dropped(roster::parse_dropped(&v));
                // 後台給了目錄不認得的代號：只記 log（#2727），不採用
                self.note_unknown_answer_codes(&v, &sent);
                // 套用後台回覆前先核對代號
                let answer = self.vet_partner_answer(roster::parse_partner_answer(&v), &sent);
                self.apply_partner_answer(answer, now);
            }
            Err(e) if crate::relay::partner_sync_unsupported(&e) => {
                self.partner_off = true;
                self.note_partner_unsupported();
                self.log.line("partner_sync not supported by backend (carrying on without partner ids)");
            }
            Err(e) => {
                self.partner_sent = None;
                if !self.partner_warned {
                    self.log.line(&format!("partner_sync failed: {e} (will keep trying quietly)"));
                    self.partner_warned = true;
                }
                // 不只記一次 log：連續失敗滿 30 分鐘再講一次並出畫面橫幅（#2559）
                self.note_partner_fail(&e, now);
            }
        }
    }

    /// 後台回報有幾個視窗名沒被收下（dropped）：換了一份才記一行 log；沒有就清掉，下次再出現會再記。
    /// 畫面通知等 #2503 的 roster_notice.rs 合進 main 再接，這裡先不另寫一句話
    pub(super) fn note_partner_dropped(&mut self, dropped: Vec<String>) {
        if dropped == self.partner_dropped_told {
            return;
        }
        if !dropped.is_empty() {
            self.log.line(&format!("partner_sync dropped {} window name(s) the backend would not accept: {:?}", dropped.len(), dropped));
        }
        self.partner_dropped_told = dropped;
    }

    /// 後台整理啟動設定摘要時丟了幾筆（launcher_dropped）、或資料庫沒寫進去（launcher_error）：只記 log（#2506）。
    /// 摘要每輪都重送，內容和上次記的一樣就不重記；好了之後再出現會再記
    pub(super) fn note_launcher_reply(&mut self, resp: &Value) {
        let mut parts = Vec::new();
        if let Some(d) = resp.get("launcher_dropped") {
            let mut reasons: BTreeMap<&str, usize> = BTreeMap::new();
            for r in d.get("reasons").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                *reasons.entry(r).or_default() += 1;
            }
            parts.push(format!("backend dropped {} launcher entries: {reasons:?}", d.get("count").and_then(Value::as_u64).unwrap_or(0)));
        }
        if let Some(e) = resp.get("launcher_error").and_then(Value::as_str) {
            parts.push(format!("backend did not save the launcher summary: {e}"));
        }
        let line = parts.join("; ");
        if !line.is_empty() && line != self.launcher_reply_told {
            self.log.line(&line);
        }
        self.launcher_reply_told = line;
    }

    /// 後台遇到同名或同一段對話的視窗會把這一批整個跳過（沒有回應訊號）。送出前先看這份名單有沒有，有就記一行：
    /// 寫進 bridge.log，桌面版另外寫進 ui.log（和畫面的記錄同一份）。每一組只記一次，重複消失後再出現才會再記
    pub(super) fn note_sync_dups(&mut self) {
        let groups = roster::partner_sync_dups(&self.reportable_windows());
        self.sync_dup_told.retain(|k| groups.iter().any(|g| &g.key == k));
        for g in groups {
            if !self.sync_dup_told.insert(g.key.clone()) {
                continue;
            }
            let line = format!("[ASN] 名單同步：{}，這一輪後台不會更新", g.what);
            self.tell_user(&line);
        }
    }

    /// 測試用：照目前的名單現算「名字 → 代號」
    #[cfg(test)]
    pub(in crate::bridge) fn partner_names(&self) -> BTreeMap<String, String> {
        let mut names = BTreeMap::from_iter(self.roster.iter().filter_map(|w| Some((w.name.clone(), w.partner_id.as_ref()?.to_string()))));
        if let (true, Some(id)) = (self.cfg.report_asn_window, self.asn_partner_id()) {
            names.entry(self.relay.window_name()).or_insert_with(|| id.to_string());
        }
        names
    }
}
