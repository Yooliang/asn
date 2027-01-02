use super::*;

pub(super) struct ClosablePi {
    pub pid: u32,
    pub host: Option<u32>,
    pub allowed: Vec<u32>,
    pub kept_terminal: bool,
}

impl PartnerOps {
    pub(super) fn execute_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        if op.op == "close" {
            return self.close_pi(op, window);
        }
        self.pi_queue_settle(self.env.now_ms());
        if op.op == "rename" {
            return self.rename_pi(op, window);
        }
        if op.op == "handover" {
            return self.handover_pi(op, window);
        }
        if op.op == NEW_CHAT {
            return self.new_chat_pi(op, window);
        }
        if op.op == "info" {
            return self.info_pi(window);
        }
        if op.op == INTERRUPT {
            return self.stop_pi(window);
        }
        if op.op != "model" {
            return failed("pi 視窗目前只能看詳情、切換模型、改名、換班、開新對話、停下這一輪和關閉，其他操作尚未開放");
        }
        self.switch_pi(op, window)
    }

    pub(super) fn rename_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        let new = op.new_name.trim();
        if !is_compliant(new) {
            return failed(NEW_NAME_HINT);
        }
        if Self::window_called(new, &op.name) {
            return failed("新名字和現在的一樣");
        }
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let os = self.env.os();
        if self.typed_name_in_use(new, NameScope::Windows { awaiting: false }) {
            return failed("這台電腦已經有同名的視窗，換個名字");
        }
        let env = super::engines::pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 };
        match super::engines::pi_control::set_name(&self.env.pi_home(), window.session_id.as_deref().unwrap_or_default(), new, &env) {
            Ok(v) if v.get("queued").and_then(Value::as_bool) == Some(true) => {
                ok("pi 正在忙，已排隊：做完這一輪就會改名", Some(json!({ "engine": "pi", "queued": true, "tells_failure": self.pi_queue_note(op, window, &v), "new_name": new })))
            }
            Ok(_) => {
                self.pi_queue_replaced(op);
                self.env.relabel_pi_terminal(&op.name, new);
                ok("已改名", Some(json!({ "engine": "pi", "new_name": new })))
            }
            Err(e) => failed(e),
        }
    }

    pub(super) fn closable_pi(&self, window: &roster::Window) -> Result<ClosablePi, String> {
        let os = self.env.os();
        let dir = super::engines::pi::windows_dir(&self.env.pi_home());
        let Some(w) = super::engines::pi::read_windows(&dir, self.env.now_ms(), |p| os.alive(p)).into_iter().find(|w| w.pid == window.pid && w.session_id == window.session_id) else {
            return Err(PI_WINDOW_GONE.into());
        };
        if (self.protect)(&w.name, w.pid) {
            return Err(PROTECTED.into());
        }
        let table = os.processes();
        if !table.iter().any(|p| p.pid == w.pid && PI_PROC_STEMS.contains(&switch::exe_stem(&p.name).as_str())) {
            return Err("這個 pi 已經不在執行了（名單可能過期），所以沒有關閉".into());
        }
        if !os.started_ms(w.pid).is_some_and(|st| st <= w.updated_at) {
            return Err("這個 pi 已經不在執行了（程序跟名單上的對不上），所以沒有關閉".into());
        }
        let host = switch::asn_host_of(os, &table, w.pid);
        let allowed = switch::kill_set_with(&table, w.pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&w.pid) {
            return Err("守門：這個程序不允許結束".into());
        }
        Ok(ClosablePi { pid: w.pid, host, allowed, kept_terminal: !switch::opened_by_asn(os, &table, w.pid) })
    }

    pub(super) fn close_found_pi(&self, c: &ClosablePi, starting: &dyn Fn()) -> Result<(), String> {
        starting();
        switch::close_session(self.env.os(), &self.env.timing(), c.pid, &c.allowed, c.host, c.host.is_some())
    }

    pub(super) fn close_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        self.end_pi(window, &|| self.stage(op, "closing"))
    }

    pub(super) fn end_pi(&self, window: &roster::Window, starting: &dyn Fn()) -> OpResult {
        let c = match self.closable_pi(window) {
            Ok(c) => c,
            Err(why) => return failed(why),
        };
        if let Err(e) = self.close_found_pi(&c, starting) {
            return failed(e);
        }
        ok(if c.kept_terminal { "已結束 pi；原本的終端機分頁會留下" } else { "已關閉視窗" }, Some(json!({ "engine": "pi", "pid": c.pid, "kept_terminal": c.kept_terminal })))
    }

    pub(super) fn execute_pi_adopt(&self, op: &Op, pid: u32) -> OpResult {
        use super::engines::pi_adopt as pa;
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let os = self.env.os();
        let table = os.processes();
        let Some(me) = table.iter().find(|p| p.pid == pid && crate::bridge::own_windows::is_own(pid, None)) else { return failed("這個 pi 已經不在執行了（名單可能過期），所以沒有接手") };
        let full = os.cmdline(pid).unwrap_or_default();
        let args = pa::split_cmdline(&full);
        if !super::procscan::is_pi_process(&me.name, &args) {
            return failed("找不到原本那個 pi 視窗（名單可能過期了），所以沒有接手");
        }
        if super::procscan::runs_in_background(&me.name, &args) || os.stdin_on_terminal(pid) == Some(false) {
            return failed("這個 pi 是在背景跑的，沒有人在終端機操作它，不能接手；原本的 pi 沒有動。要讓 ASN 管理，請在終端機直接開 pi（不加 -p 或 --mode）再按接手");
        }
        let cwd = os.cwd(pid);
        let others = table.iter().filter(|p| p.pid != pid && os.cwd(p.pid).is_some_and(|c| Some(&c) == cwd.as_ref()) && super::procscan::is_pi_process(&p.name, &pa::split_cmdline(&os.cmdline(p.pid).unwrap_or_default()))).count();
        let facts = pa::Facts { args: &args, cwd: cwd.as_deref(), started_ms: os.started_ms(pid), others_same_cwd: others };
        let files = pa::list_session_files(&pa::sessions_dir(&self.env.pi_agent_dir()));
        let found = match pa::resolve(&facts, &files, &pa::read_header) {
            Ok(f) => f,
            Err(e) => return failed(e),
        };
        let name = if op.new_name.trim().is_empty() { pa::default_name(&found.cwd) } else { op.new_name.trim().to_string() };
        if !is_compliant(&name) {
            return failed(NEW_NAME_HINT);
        }
        let config = match self.env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(format!("啟動設定不可用：{e}")),
        };
        if !config.profiles.contains_key("pi") {
            return failed("這台電腦的啟動設定裡沒有 pi，無法接手");
        }
        let carried = super::engines::pi_args::plan(&super::procscan::run_args(&me.name, &switch::parse_cmdline(&full)), &config.profiles["pi"].args);
        let mut req = LaunchReq { profile: "pi", name: &name, cwd: found.cwd.clone() };
        if let Err(e) = check_launch(&config, &mut req, &[], self.env.now_ms()) {
            return failed(e);
        }
        if self.typed_name_in_use(&name, NameScope::Windows { awaiting: true }) {
            return failed("這台電腦已經有同名的視窗，換個名字");
        }
        if (self.protect)(&op.name, pid) || os.started_ms(pid).is_none() {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_protected", &[]));
        }
        let host = switch::asn_host_of(os, &table, pid);
        let allowed = switch::kill_set_with(&table, pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&pid) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_protected", &[]));
        }
        if let Err(e) = self.reopen_preflight() {
            return failed(e);
        }
        if !carried.dropped.is_empty() {
            self.log.line(&format!("adopt pi: pid={pid} launch args not carried over: {}", carried.dropped.join(" ")));
        }
        self.stage(op, "closing");
        if let Err(e) = switch::close_session(os, &self.env.timing(), pid, &allowed, host, host.is_some()) {
            return failed(format!("原本的 pi 沒能關掉，沒有接手：{e}"));
        }
        if os.alive(pid) {
            return failed("原本的 pi 還沒結束，為了不讓兩邊同時寫同一段對話，沒有開新的");
        }
        let manual = pa::manual_command_with(&found, &carried.keep);
        let kept = host.is_none();
        self.stage(op, "opening");
        let session = crate::launch::local::strip_verbatim_prefix(&found.path.to_string_lossy());
        let launch_config = super::engines::pi_args::with_extra_args(&config, &carried.keep);
        let new_pid = match self.env.launch_pi_session(&launch_config, &name, &req.cwd, &session) {
            Ok(p) => Some(p),
            Err(e) if self.env.launch_parked() => {
                self.log.line(&format!("adopt pi: spawn timed out but the pane is parked for background reclaim, keep waiting for the window: {e}"));
                None
            }
            Err(e) => return failed(format!("原本的 pi 已關閉，新的沒開起來（{e}）。對話檔還在，可以手動接回：{manual}")),
        };
        let home = self.env.pi_home();
        let appeared = switch::wait_until(os, self.env.timing().appear_wait_ms, self.env.timing().poll_ms, || {
            super::engines::pi_control::window_session_id(&home, &name, self.env.now_ms(), |p| os.alive(p)).is_some()
        });
        if !appeared {
            let why = format!("原本的 pi 已關閉，新的 pi 開了但還沒出現在名單上（可能卡在啟動，或 ASN 的 pi 擴充沒載入）。對話檔還在，可以手動接回：{manual}");
            return if new_pid.is_none() { unconfirmed(why) } else { failed(why) };
        }
        let lost = super::engines::pi_args::dropped_note(&carried.dropped);
        ok(
            if kept { format!("已接手：原本的 pi 已關閉（終端機留著），用同一段對話開了由 ASN 管理的 pi{lost}") } else { format!("已接手：用同一段對話開了由 ASN 管理的 pi{lost}") },
            Some(json!({ "kind": "pi_adopt", "name": name, "pid": new_pid, "old_pid": pid, "session_id": found.session_id, "kept_terminal": kept, "dropped_args": carried.dropped })),
        )
    }
}
