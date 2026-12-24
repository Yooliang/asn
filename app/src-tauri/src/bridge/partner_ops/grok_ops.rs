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
        let args = switch::parse_cmdline(&os.cmdline(pid).unwrap_or_default());
        if super::procscan::runs_in_background(&me.name, &args) || os.stdin_on_terminal(pid) == Some(false) {
            return failed("這個 grok 是在背景跑的，沒有人在終端機操作它，不能接手；原本的 grok 沒有動");
        }
        let Some(acp) = self.acp_admin() else { return failed("這台電腦的 ASN 沒有載入內建通道功能，無法接手") };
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
        if let Err(why) = acp.adopt_check(&found.session_id, &found.cwd) {
            return failed(format!("{why}，所以沒有接手；原本的 grok 沒有動"));
        }
        if (self.protect)(&op.name, pid) || started.is_none() {
            return failed("守門：這個程序不允許結束，所以沒有接手");
        }
        let host = switch::asn_host_of(os, &table, pid);
        let allowed = switch::kill_set_with(&table, pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&pid) {
            return failed("守門：這個程序不允許結束，所以沒有接手");
        }
        if os.started_ms(pid) != started {
            return failed("這個 grok 剛剛已經結束了，所以沒有接手");
        }
        self.stage(op, "closing");
        if let Err(e) = switch::close_session(os, &self.env.timing(), pid, &allowed, host, host.is_some()) {
            return failed(format!("原本的 grok 沒能關掉，沒有接手：{e}"));
        }
        self.stage(op, "opening");
        match acp.adopt(&found.session_id, &found.cwd) {
            Ok(r) => {
                let name = r.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                let already = r.get("already").and_then(Value::as_bool) == Some(true);
                let who = if already { "這段對話原本就有專屬工作者" } else { "已接手：開了專屬工作者" };
                let detail = format!("{who}「{name}」，原本的 grok 已關閉{}。它沒有終端畫面，寄信給它就會接著同一段對話", if host.is_none() { "（終端機留著）" } else { "" });
                ok(detail, Some(json!({ "kind": "adopt", "name": name, "already": already, "closed": true, "old_pid": pid, "kept_terminal": host.is_none() })))
            }
            Err(e) => {
                self.log.line(&format!("adopt grok: pid={pid} closed but the worker did not load the session: {}", clean(&e, 200)));
                failed(format!("原本的 grok 已關閉，但這次沒接上，對話還在：到原本的資料夾開 grok，輸入 /resume 就能選回來（{e}）"))
            }
        }
    }
}
