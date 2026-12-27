use super::*;

impl PartnerOps {
    pub(super) fn execute_adopt(&self, op: &Op, pid: u32) -> OpResult {
        use super::engines::grok_adopt as ga;
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let os = self.env.os();
        let table = os.processes();
        let Some(me) = table.iter().find(|p| p.pid == pid && switch::exe_stem(&p.name) == "grok") else {
            return failed("這個 grok 已經不在執行了（名單可能過期），所以沒有接手");
        };
        let line = os.cmdline(pid).filter(|l| !l.trim().is_empty());
        let args = switch::parse_cmdline(line.as_deref().unwrap_or_default());
        if super::procscan::runs_in_background(&me.name, &args) || os.stdin_on_terminal(pid) == Some(false) {
            return failed("這個 grok 是在背景跑的，沒有人在終端機操作它，不能接手；原本的 grok 沒有動");
        }
        if switch::opened_by_asn(os, &table, pid) || in_mux_server(&table, pid) {
            return failed("這個 grok 已經開在 ASN 終端裡了，不用接手");
        }
        let Some(home) = self.grok_home.lock().unwrap().clone() else { return failed("找不到 grok 的資料夾位置，無法接手") };
        let active = match ga::read_active(&home) {
            Ok(t) => t,
            Err(e) => return failed(e),
        };
        let started = os.started_ms(pid);
        let found = match ga::resolve(&active, pid, &|sid| ga::session_dir_exists(&home, sid), started) {
            Ok(f) => f,
            Err(e) => return failed(e),
        };
        let cfg = match self.env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(crate::bridge::launcher::setup_error(self.env.headless_viewable().is_some(), &e)),
        };
        if let Err(why) = crate::launch::config::allowed_cwd(&cfg, &found.cwd) {
            return failed(format!("{why}，所以沒有接手；{}", self.env.allow_folder_hint()));
        }
        if let Some(name) = self.acp_admin().and_then(|a| a.session_holder(&found.session_id)) {
            return failed(format!("這段對話已經有背景夥伴「{name}」在用，要先關閉它才能接手；原本的 grok 沒有動"));
        }
        if let Err(why) = self.env.grok_term_ready(&cfg) {
            return failed(format!("{why}；原本的 grok 沒有動"));
        }
        if started.is_none() {
            return failed("讀不到這個 grok 是什麼時候開的，沒辦法確認關掉的是同一個，所以沒有接手；原本的 grok 沒有動");
        }
        if (self.protect)(&op.name, pid) {
            return failed("守門：這個程序不允許結束，所以沒有接手");
        }
        let allowed = switch::kill_set_with(&table, pid, None, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&pid) {
            return failed("守門：這個程序不允許結束，所以沒有接手");
        }
        if os.started_ms(pid) != started {
            return failed("這個 grok 剛剛已經結束了，所以沒有接手");
        }
        let carried = super::engines::grok_args::plan(&super::procscan::run_args(&me.name, &args));
        if !carried.dropped.is_empty() {
            self.log.line(&format!("adopt grok: pid={pid} launch args not carried over: {}", carried.dropped.join(" ")));
        }
        self.stage(op, "closing");
        if let Err(e) = switch::close_session(os, &self.env.timing(), pid, &allowed, None, false) {
            return failed(format!("原本的 grok 沒能關掉，沒有接手：{e}"));
        }
        self.stage(op, "opening");
        let manual = ga::manual_command(&found, carried.mode.as_deref());
        let titles = [ga::worker_name(&found.cwd, ""), ga::worker_name(&found.cwd, &found.session_id)];
        let name = match self.env.resume_grok(&cfg, &found.cwd, &found.session_id, carried.mode.as_deref(), &titles) {
            Ok(n) => n,
            Err(e) => return failed(format!("原本的 grok 已關閉，新的沒開起來。對話還在，可以手動接回：{manual}（{e}）")),
        };
        let back = |live: u32| live != pid && os.alive(live) && os.processes().iter().any(|p| p.pid == live && switch::exe_stem(&p.name) == "grok");
        let seen = switch::wait_until(os, self.env.timing().appear_wait_ms, self.env.timing().poll_ms, || {
            ga::read_active(&home).is_ok_and(|t| ga::live_pids(&t, &found.session_id).into_iter().any(back))
        });
        if !seen {
            return unconfirmed(format!("原本的 grok 已關閉，但還沒看到 ASN 終端「{name}」接回那段對話。沒接上可以手動接回：{manual}"));
        }
        let lost = if line.is_none() { "；讀不到原本的啟動參數，用預設開".to_string() } else { super::engines::pi_args::dropped_note(&carried.dropped) };
        ok(
            format!("已接手：原本的 grok 已關閉（終端機留著），同一段對話接在 ASN 終端「{name}」裡{lost}"),
            Some(json!({ "kind": "grok_term", "name": name, "old_pid": pid, "dropped_args": carried.dropped, "args_read": line.is_some() })),
        )
    }
}
