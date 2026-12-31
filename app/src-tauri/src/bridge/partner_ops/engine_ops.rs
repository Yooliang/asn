//! PartnerOps：內建通道、pi、接手（grok 等）各引擎的遠端操作。
use super::*;

impl PartnerOps {
    /// 收發室管理的 ACP 工作者（`key` 是它的固定編號鍵，`op.name` 是夥伴目錄記的現名）：只支援詳情、重開、換班接手、關閉（停止本次執行）、切換模型、移除、改名，其餘回「這類夥伴不支援」。
    /// 動的是工作者驅動記錄在案的 pid，不找程序、不比對名稱；同名的 Claude 視窗還活著時不猜
    pub(super) fn execute_acp(&self, op: &Op, key: &WorkerKey, acp: &dyn AcpAdmin) -> OpResult {
        if (self.protect)(&op.name, 0) {
            return failed(PROTECTED);
        }
        // 這裡的名字是夥伴目錄記的現名，不是打字給的；沿用「同名的 Claude 視窗還活著就不猜」的守門，比對規則與撞名檢查同一份
        if self.typed_name_in_use(&op.name, NameScope::Claude { except_pid: None }) {
            return failed("有同名的 Claude 視窗，無法確定是哪一個，請先在電腦上處理");
        }
        match op.op.as_str() {
            "info" => match acp.info(key) {
                Some(r) => ok("", Some(r)),
                None => failed(NO_WORKER),
            },
            INTERRUPT => match acp.halt_turn(key) {
                Ok(r) if r["halted"] == json!(false) => failed(crate::i18n::text("zh-Hant", "partner.interrupt_idle", &[])),
                Ok(r) => ok(crate::i18n::text("zh-Hant", "partner.interrupt_told", &[]), Some(r)),
                Err(e) => failed(e),
            },
            "restart" | "handover" | NEW_CHAT | "close" | "model" | "remove" | "rename" => {
                if op.op == "rename" {
                    return self.rename_acp(op, key, acp);
                }
                // 守門 4：動手前再驗一次本機開關
                if !self.env.allow_remote() {
                    return failed(CONSENT_OFF);
                }
                if op.op == "model" {
                    // 模型代號由工作者再比對可選清單（Grok：agent 列出的；agy：agy models），不在清單裡就拒絕
                    return match acp.set_model(key, op.model.trim()) {
                        Ok(r) => {
                            let how = if r["restarted"] == json!(true) { "工作者帶同一段對話重開了，對話保留" } else { "沒有重開，對話保留" };
                            let keep = if r["saved"] == json!(false) { "；但沒能記下來，重開 ASN 後會回到原本的模型" } else { "" };
                            ok(&format!("已切換模型：{how}{keep}"), Some(r))
                        }
                        Err(e) => failed(e),
                    };
                }
                if op.op == "remove" {
                    self.stage(op, "closing");
                    return match acp.remove(key) {
                        Ok(r) => ok("已移除：結束了工作者的程序，並從夥伴記錄刪掉；工作資料夾的檔案留著", Some(r)),
                        Err(e) => failed(e),
                    };
                }
                if op.op == "close" {
                    self.stage(op, "closing");
                    return match acp.stop(key) {
                        Ok(r) => ok("已結束工作者的程序，本次不再收信；名單上顯示「已停止」，按「重開」或重啟 ASN 後恢復（沒有改任何設定）", Some(r)),
                        Err(e) => failed(e),
                    };
                }
                if op.op == "restart" {
                    self.stage(op, "closing");
                    let r = match acp.restart(key) {
                        Ok(r) => r,
                        Err(e) => return failed(e),
                    };
                    self.stage(op, "opening");
                    return match acp.wait_started(key, RESTART_WAIT) {
                        Ok(()) => ok("已結束工作者的程序，ASN 會重新啟動它，對話保留", Some(r)),
                        Err(e) => failed(format!("舊的關掉了，但沒有重新開起來：{e}")),
                    };
                }
                if op.op == NEW_CHAT || !op.with_handoff {
                    self.stage(op, "opening");
                    return match acp.new_chat(key, &op.note) {
                        Ok(r) => ok(crate::i18n::text("zh-Hant", "partner.new_chat_told", &[]), Some(r)),
                        Err(e) => failed(crate::i18n::text("zh-Hant", "partner.new_chat_failed", &[("why", &e)])),
                    };
                }
                self.handover_with(op, &acp_handover::AcpSide { ops: self, op, key, acp })
            }
            _ => failed(UNSUPPORTED),
        }
    }

    /// 內建通道工作者「改名」（B5，#266）：名字格式與撞名檢查同 pi 改名，但撞名不分大小寫，而且收發室與 ASN 自己的視窗名也算。
    /// 內建通道工作者之間（含名冊裡沒開起來的）的撞名、能不能改（設定檔裡的、沒對話的、已停止的）由工作者管理入口判斷
    pub(super) fn rename_acp(&self, op: &Op, key: &WorkerKey, acp: &dyn AcpAdmin) -> OpResult {
        let new = op.new_name.trim();
        if !is_compliant(new) {
            return failed(super::engines::acp_admin::BAD_NAME);
        }
        if new.eq_ignore_ascii_case(&op.name) {
            return failed("新名字和現在的一樣");
        }
        // 守門 4：動手前再驗一次本機開關
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        if self.typed_name_in_use(new, NameScope::AcpRename) {
            return failed("這台電腦已經有同名的視窗，換個名字");
        }
        self.stage(op, "closing");
        match acp.rename(key, new) {
            Ok(r) => {
                self.stage(op, "opening");
                ok("已改名，對話保留", Some(r))
            }
            Err(e) => failed(e),
        }
    }

    /// 手機（或任何入口）給的名字 `asked` 和這扇視窗的現名 `shown` 是不是同一個名字（全形、半形空格視為同名，見 `name_gate::same_name`）。
    /// 遠端操作裡「名字對不對得上視窗」只有這一處判斷；有夥伴代號的操作不走這裡，照代號找人
    pub(super) fn window_called(shown: &str, asked: &str) -> bool {
        same_name(shown, asked)
    }

    pub(super) fn relabel_if_ok(&self, op: &Op, old: &str, r: OpResult) -> OpResult {
        if r.status == "ok" {
            self.env.relabel_terminal(old, &op.new_name);
        }
        r
    }

    pub(super) fn execute_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        if op.op == "close" {
            return self.close_pi(op, window);
        }
        self.pi_queue_settle(self.env.now_ms());
        if op.op == "rename" {
            return self.rename_pi(op, window);
        }
        let os = self.env.os();
        let env = super::engines::pi_control::SetModelEnv { now: &|| self.env.now_ms(), alive: &|p| os.alive(p), sleep: &|ms| self.env.pi_sleep(ms), wait_ms: self.env.pi_wait_ms(), poll_ms: 500 };
        if op.op == INTERRUPT {
            return match super::engines::pi_control::abort(&self.env.pi_home(), window.session_id.as_deref().unwrap_or_default(), &env) {
                Ok(()) => ok(crate::i18n::text("zh-Hant", "partner.interrupt_told", &[]), Some(json!({ "engine": "pi", "halted": true }))),
                Err(e) => failed(e),
            };
        }
        if op.op != "model" {
            return failed("pi 視窗目前只能切換模型、改名、停下這一輪和關閉，其他操作尚未開放");
        }
        match super::engines::pi_control::set_model(&self.env.pi_home(), window.session_id.as_deref().unwrap_or_default(), &pi_model_spec(&op.model), &env) {
            Ok(v) if v.get("queued").and_then(Value::as_bool) == Some(true) => ok(
                "pi 正在忙，已排隊：做完這一輪就會切換模型",
                Some(json!({ "engine": "pi", "queued": true, "tells_failure": self.pi_queue_note(op, window, &v), "model": v.get("model"), "provider": v.get("provider") })),
            ),
            Ok(v) => {
                self.pi_queue_replaced(op);
                ok("已切換模型", Some(json!({ "engine": "pi", "model": v.get("model"), "provider": v.get("provider") })))
            }
            Err(e) => failed(e),
        }
    }

    /// pi 視窗「改名」（0.2 A4）：名字格式與 Claude 視窗同一套；這台電腦上已經有同名的（Claude 視窗、pi 視窗、內建通道的工作者）就拒絕。
    /// 實際改名由 pi 的 ASN 擴充做（pi.setSessionName＋記一筆「ASN 改過名」，重開後還在）；擴充太舊回「請更新擴充」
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

    /// pi 視窗「關閉」（0.2 A2）：守門同 Claude 視窗——只結束 pi 擴充登記的那個 pi 程序與它的子孫，
    /// 永遠不碰 ASN 自己與它的祖先、不碰同輩程序；登記的 pid 現在跑的不是 pi（名單過期、pid 被重用）就不動。
    /// ASN 開的（有承載殼）先送關閉訊息、連殼一起收；使用者自己開的不送（會把整個終端機關掉），只結束 pi，留下終端機
    pub(super) fn close_pi(&self, op: &Op, window: &roster::Window) -> OpResult {
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        self.end_pi(window, &|| self.stage(op, "closing"))
    }

    pub(super) fn end_pi(&self, window: &roster::Window, starting: &dyn Fn()) -> OpResult {
        let os = self.env.os();
        let dir = super::engines::pi::windows_dir(&self.env.pi_home());
        let Some(w) = super::engines::pi::read_windows(&dir, self.env.now_ms(), |p| os.alive(p)).into_iter().find(|w| w.pid == window.pid && w.session_id == window.session_id) else {
            return failed(PI_WINDOW_GONE);
        };
        if (self.protect)(&w.name, w.pid) {
            return failed(PROTECTED);
        }
        let table = os.processes();
        if !table.iter().any(|p| p.pid == w.pid && PI_PROC_STEMS.contains(&switch::exe_stem(&p.name).as_str())) {
            return failed("這個 pi 已經不在執行了（名單可能過期），所以沒有關閉");
        }
        // 身分核對（asn真 審 #433）：登記檔 5 分鐘內有心跳就算有效，pi 若在這段時間當掉、pid 又被別的 node 拿去用，
        // 只看程序名分不出來。程序的啟動時間一定要早於（或等於）最後一次心跳；查不到啟動時間也拒絕——寧可關不掉，也不要關錯
        if !os.started_ms(w.pid).is_some_and(|st| st <= w.updated_at) {
            return failed("這個 pi 已經不在執行了（程序跟名單上的對不上），所以沒有關閉");
        }
        let host = switch::asn_host_of(os, &table, w.pid);
        let allowed = switch::kill_set_with(&table, w.pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&w.pid) {
            return failed("守門：這個程序不允許結束");
        }
        let kept = !switch::opened_by_asn(os, &table, w.pid);
        starting();
        if let Err(e) = switch::close_session(os, &self.env.timing(), w.pid, &allowed, host, host.is_some()) {
            return failed(e);
        }
        ok(if kept { "已結束 pi；原本的終端機分頁會留下" } else { "已關閉視窗" }, Some(json!({ "engine": "pi", "pid": w.pid, "kept_terminal": kept })))
    }

    /// 接手使用者自己開的 pi（0.2 A5）。順序照 asn真 定的：先關舊的、確認真的結束，才帶 --session 開新的（原本的 pi 沒有 ASN 擴充，
    /// 不知道它是不是正在回覆；先開新的會有一段時間兩邊同時寫同一段對話）。
    /// 1. 找出它在用的對話（pi_adopt::resolve；不唯一、剛開還沒講話都拒絕）  2. 名字、資料夾白名單、上限照開新夥伴的檢查
    /// 3. 用 A2「關閉 pi」那套結束舊的（只結束那個 pi 與子孫，終端機留著）  4. 確認舊程序結束  5. 帶 --session 開新的  6. 等新的登記上名單。
    /// 第 5、6 步失敗：對話檔還在，照實回報「原本的 pi 已關閉，新的沒開起來」並附手動接回的指令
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
        // 名字與資料夾：照開新夥伴的檢查（白名單、名字規則、每小時上限）；同台已有同名的就拒絕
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
        // 4. 確認舊程序真的結束了，才開新的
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
        // 6. 等新的 pi 由 ASN 擴充登記上名單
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

    pub(super) fn execute_adopt(&self, op: &Op, pid: u32) -> OpResult {
        use super::engines::{grok_adopt as ga, grok_busy::{doing, Doing}};
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        let os = self.env.os();
        let table = os.processes();
        let Some(me) = table.iter().find(|p| p.pid == pid && switch::exe_stem(&p.name) == "grok" && crate::bridge::own_windows::is_own(pid, None)) else {
            return failed("這個 grok 已經不在執行了（名單可能過期），所以沒有接手");
        };
        let started0 = os.started_ms(pid);
        let line = os.cmdline(pid).filter(|l| !l.trim().is_empty());
        let args = super::engines::pi_adopt::split_cmdline(line.as_deref().unwrap_or_default());
        if super::procscan::runs_in_background(&me.name, &args) || os.stdin_on_terminal(pid) == Some(false) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_background", &[]));
        }
        if switch::opened_by_asn(os, &table, pid) || in_mux_server(&table, pid) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_in_asn", &[]));
        }
        let Some(home) = self.grok_home.lock().unwrap().clone() else { return failed("找不到 grok 的資料夾位置，無法接手") };
        let active = match ga::read_active(&home) {
            Ok(t) => t,
            Err(e) => return failed(e),
        };
        let found = match ga::resolve(&active, pid, &|sid| ga::session_dir_exists(&home, sid), os.started_ms(pid)) {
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
        if let Some(holder) = self.acp_admin().and_then(|a| a.session_holder(&found.session_id)) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_held", &[("holder", &holder)]));
        }
        if let Err(e) = self.env.grok_term_ready(&cfg) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_plan_failed", &[("why", &e)]));
        }
        let groks_on_it = || -> Result<Vec<u32>, String> {
            let table = os.processes();
            let is_grok = |live: &u32| os.alive(*live) && table.iter().any(|p| p.pid == *live && switch::exe_stem(&p.name) == "grok");
            Ok(ga::pids_on(&home, &found.session_id)?.into_iter().filter(is_grok).collect())
        };
        match groks_on_it() {
            Err(e) => return failed(e),
            Ok(live) if live.iter().any(|other| *other != pid) => return failed(crate::i18n::text("zh-Hant", "partner.adopt_shared", &[])),
            Ok(_) => {}
        }
        let table = os.processes();
        let still_same = table.iter().any(|p| p.pid == pid && switch::exe_stem(&p.name) == "grok") && started0.is_some() && os.started_ms(pid) == started0;
        if (self.protect)(&op.name, pid) || !still_same {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_protected", &[]));
        }
        let host = switch::asn_host_of(os, &table, pid);
        let allowed = switch::kill_set_with(&table, pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&pid) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_protected", &[]));
        }
        match doing(&home, &found.session_id) {
            Doing::Nothing => {}
            Doing::Working => return failed(crate::i18n::text("zh-Hant", "partner.adopt_busy", &[])),
            Doing::Asking => return failed(crate::i18n::text("zh-Hant", "partner.adopt_asking", &[])),
        }
        self.stage(op, "closing");
        if let Err(e) = switch::close_session(os, &self.env.timing(), pid, &allowed, host, host.is_some()) {
            if os.alive(pid) { return failed(crate::i18n::text("zh-Hant", "partner.adopt_close_failed", &[("why", &e)])); }
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_close_tail_failed", &[("why", &e)]));
        }
        if os.alive(pid) {
            return failed(crate::i18n::text("zh-Hant", "partner.adopt_still_running", &[]));
        }
        self.stage(op, "opening");
        let before = groks_on_it();
        let carried = super::engines::grok_args::plan(&super::procscan::run_args(&me.name, &args));
        if !carried.dropped.is_empty() {
            self.log.line(&format!("adopt grok: pid={pid} launch args not carried over: {}", carried.dropped.join(" ")));
        }
        let manual = ga::manual_command(&found, carried.mode);
        let titles = [ga::worker_name(&found.cwd, ""), ga::worker_name(&found.cwd, &found.session_id)];
        let term = match self.env.resume_grok(&cfg, &found.cwd, &found.session_id, carried.mode, &titles) {
            Ok(t) => t,
            Err(e) => return failed(crate::i18n::text("zh-Hant", "partner.adopt_not_opened", &[("why", &e), ("manual", &manual)])),
        };
        let is_new = |live: &u32| before.as_ref().is_ok_and(|old| !old.contains(live));
        let seen = switch::wait_until(os, self.env.timing().appear_wait_ms, self.env.timing().poll_ms, || groks_on_it().is_ok_and(|live| live.iter().any(is_new)));
        if !seen {
            return unconfirmed(crate::i18n::text("zh-Hant", "partner.adopt_not_seen", &[("term", &term), ("manual", &manual)]));
        }
        let lost = match (&line, carried.dropped.len()) {
            (None, _) => crate::i18n::text("zh-Hant", "partner.adopt_args_unread", &[]),
            (_, 0) => String::new(),
            (_, n) => crate::i18n::text("zh-Hant", "partner.adopt_args_lost", &[("n", &n.to_string())]),
        };
        ok(
            crate::i18n::text("zh-Hant", "partner.adopt_term_done", &[("term", &term)]) + &lost,
            Some(json!({ "kind": "grok_term", "name": term, "old_pid": pid, "kept_terminal": host.is_none(), "dropped_args": carried.dropped, "args_read": line.is_some() })),
        )
    }

    pub(super) fn session_live(&self, s: &Value, table: &[switch::Proc]) -> bool {
        let Some(pid) = s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()) else { return false };
        crate::launch::live_process::live_claude_pid(self.env.os(), table, pid)
    }

    pub(super) fn other_holders(&self, t: &switch::Target) -> Vec<crate::launch::live_process::Holder> {
        let os = self.env.os();
        crate::launch::live_process::session_holders(os, &os.processes(), &console::read_every_session(&self.dirs.sessions), &t.session_id, Some(t.pid))
    }

    pub(super) fn other_window_label(&self, t: &switch::Target) -> Option<String> {
        let others = self.other_holders(t);
        if others.is_empty() {
            return None;
        }
        Some(crate::launch::live_process::holder_name(&others).map(|n| format!("（{n}）")).unwrap_or_default())
    }

    /// 轉交前的守門：還有別的視窗在用同一段對話就回不能交接的說明
    pub(super) fn other_window_blocks(&self, t: &switch::Target) -> Option<String> {
        self.other_window_label(t).map(|which| format!("這段對話還有另一個視窗{which}開著，請先關掉再交接"))
    }

    /// 剛結束的視窗留下的 sessions/<pid>.json 清掉：強制結束的 claude 來不及自己刪，檔案會一直留著，
    /// 日後 pid 被別的程序重用就會被當成活著的視窗。只刪「檔名 pid＝內容 pid＝剛結束的 pid、sessionId 相同、而且該 pid 已經不在」的那一個檔。
    pub(super) fn forget_session(&self, t: &switch::Target) {
        if t.pid == 0 || self.env.os().alive(t.pid) {
            return;
        }
        for dir in self.dirs.sessions.iter() {
            let path = dir.join(format!("{}.json", t.pid));
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
            let same_sid = v.get("sessionId").and_then(Value::as_str).map(|x| x == t.session_id).unwrap_or(t.session_id.is_empty());
            if v.get("pid").and_then(Value::as_u64) == Some(t.pid as u64) && same_sid {
                let _ = std::fs::remove_file(&path);
            }
        }
    }

    pub(super) fn stage(&self, op: &Op, stage: &str) {
        self.handover_stage(&op.id, stage);
        // 回報不出去不擋操作，但要留下哪一步、為什麼（#2904：不然手機少看到幾步時查不出是沒寫進去還是沒讀到）
        if let Err(e) = self.env.progress(&op.id, &format!("stage:{stage}")) {
            self.log.line(&format!("partner_op_progress failed id={} stage={stage}: {}", clean(&op.id, 40), clean(&e, 120)));
        }
    }
}

const RESTART_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
