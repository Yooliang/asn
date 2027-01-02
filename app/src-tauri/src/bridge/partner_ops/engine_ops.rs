use super::*;

fn switch_acp(acp: &dyn AcpAdmin, key: &WorkerKey, model: &str, effort: &str) -> OpResult {
    let switched = match model {
        "" if !effort.is_empty() => None,
        _ => match acp.set_model(key, model) {
            Ok(r) => Some(r),
            Err(e) => return failed(e),
        },
    };
    let model_text = switched.as_ref().map(|r| {
        let how = if r["restarted"] == json!(true) { "帶同一段對話重開了，對話保留" } else { "沒有重開，對話保留" };
        let keep = if r["saved"] == json!(false) { "；但沒能記下來，重開 ASN 後會回到原本的模型" } else { "" };
        format!("已切換模型：{how}{keep}")
    });
    if effort.is_empty() {
        return ok(model_text.unwrap_or_default(), switched);
    }
    let set = match acp.set_effort(key, effort) {
        Ok(r) => r,
        Err(e) => return failed(mod_ops::effort_left_text(switched.as_ref().map(|_| model), &e)),
    };
    let done = match set["effort_saved"].as_bool() {
        Some(false) => crate::i18n::text("zh-Hant", "partner.op_effort_not_saved", &[]),
        _ => crate::i18n::text("zh-Hant", "partner.op_effort_done", &[]),
    };
    let mut all = switched.unwrap_or_else(|| set.clone());
    for k in ["effort", "effort_saved"] {
        all[k] = set[k].clone();
    }
    ok(model_text.into_iter().chain([done]).collect::<Vec<_>>().join("；"), Some(all))
}

impl PartnerOps {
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
                    return switch_acp(acp, key, op.model.trim(), op.effort.trim());
                }
                if op.op == "remove" {
                    self.stage(op, "closing");
                    return match acp.remove(key) {
                        Ok(r) => ok("已移除：已關掉，並從夥伴記錄刪掉；工作資料夾的檔案留著", Some(r)),
                        Err(e) => failed(e),
                    };
                }
                if op.op == "close" {
                    self.stage(op, "closing");
                    return match acp.stop(key) {
                        Ok(r) => ok("已關掉，這次不再收信；名單上顯示「已停止」，按「重開」或重啟 ASN 後恢復（沒有改任何設定）", Some(r)),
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
                        Ok(()) => ok("已關掉，ASN 會重新啟動它，對話保留", Some(r)),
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

    pub(crate) fn any_called(shown: &[String], asked: &str) -> bool {
        shown.iter().any(|s| Self::window_called(s, asked))
    }

    pub(super) fn relabel_if_ok(&self, op: &Op, old: &str, r: OpResult) -> OpResult {
        if r.status == "ok" {
            self.env.relabel_terminal(old, &op.new_name);
        }
        r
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
        let args = switch::parse_cmdline(line.as_deref().unwrap_or_default());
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
