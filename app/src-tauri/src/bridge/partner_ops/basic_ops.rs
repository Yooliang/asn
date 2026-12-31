use super::mod_ops::switched_result;
use super::reopen_retry::{failed_after_close, NOT_OPENED_TWICE};
use super::*;
use crate::bridge::engines::pi_control;

const NEVER_TALKED_RENAME: &str = "這位夥伴還沒講過話，沒有對話可以接著開，名字沒換；講一句話之後再改名";

impl PartnerOps {
    fn window_facts(&self, pid: u32, engine: &str) -> Value {
        let os = self.env.os();
        let table = os.processes();
        #[cfg(desktop)]
        let term = crate::launch::term::partner_term_state_of(os, pid);
        #[cfg(not(desktop))]
        let term: Option<()> = None;
        #[cfg(desktop)]
        let term_live = term.as_ref().and_then(|s| match s.state {
            crate::launch::term::TermState::Off => None,
            crate::launch::term::TermState::Gone => Some(false),
            _ => Some(true),
        });
        #[cfg(not(desktop))]
        let term_live: Option<bool> = None;
        let (asn, show_term) = info_open_view(term_live, || in_mux_server(&table, pid), || switch::opened_by_asn(os, &table, pid));
        let mut chain: Vec<String> = switch::ancestors(&table, pid).into_iter().rev().filter_map(|p| table.iter().find(|x| x.pid == p)).map(|p| clean(&p.name, 60)).collect();
        chain.push(table.iter().find(|p| p.pid == pid).map(|p| clean(&p.name, 60)).unwrap_or_else(|| engine.into()));
        if chain.len() > CHAIN_MAX {
            chain = chain.split_off(chain.len() - CHAIN_MAX);
        }
        let mut r = json!({ "pid": pid, "engine": engine, "opened_by": if asn { "asn" } else { "user" }, "shell_chain": chain });
        #[cfg(desktop)]
        if let Some(s) = term.as_ref().filter(|s| show_term && s.state != crate::launch::term::TermState::Off) {
            r["term_state"] = json!(s.state);
        }
        #[cfg(not(desktop))]
        let _ = (term, show_term);
        r
    }

    fn details(mut r: Value) -> OpResult {
        if r.to_string().len() > RESULT_MAX_BYTES {
            r["shell_chain"] = json!([]);
            r.as_object_mut().map(|o| o.remove("context"));
        }
        ok("", Some(r))
    }

    pub(super) fn info_pi(&self, w: &roster::Window) -> OpResult {
        let started = self.env.os().started_ms(w.pid);
        if started.is_some_and(|at| at > w.updated_at) {
            return failed(PI_WINDOW_GONE);
        }
        let mut r = self.window_facts(w.pid, "pi");
        r["model"] = json!(w.model.as_deref().map(|m| clean(m, 80)));
        r["cwd"] = json!(clean(&w.cwd, 300));
        r["status"] = json!(w.status);
        r["started_at"] = json!(started);
        let (home, sid) = (self.env.pi_home(), w.session_id.as_deref().unwrap_or_default());
        if pi_control::window_ext(&home, sid) >= pi_control::THINKING_EXT {
            r["effort"] = json!(pi_control::window_thinking(&home, sid));
        }
        if let (Some(used), Some(limit), Some(percent)) = (w.context_used, w.context_limit, w.context_pct) {
            r["context"] = json!({ "used": used, "limit": limit, "percent": percent });
        }
        Self::details(r)
    }

    pub(super) fn info(&self, t: &switch::Target) -> OpResult {
        let st = self.mod_status(&t.session_id);
        let mut r = self.window_facts(t.pid, "claude");
        r["model"] = json!(st.as_ref().and_then(|s| s.get("model")).and_then(Value::as_str).filter(|m| switch::valid_model(m)).map(String::from).or_else(|| switch::current_model(&t.args)));
        r["effort"] = json!(st.as_ref().and_then(|s| s.get("effort")).and_then(Value::as_str).filter(|e| switch::valid_effort(e)).map(String::from).or_else(|| switch::current_effort(&t.args)));
        r["cwd"] = json!(clean(&t.cwd, 300));
        r["started_at"] = self.session_rec(t.pid).and_then(|s| s.get("startedAt").cloned()).unwrap_or(Value::Null);
        r["status"] = json!(t.status);
        r["mod_installed"] = json!(st.is_some());
        if let Some(c) = st.as_ref().and_then(|s| s.get("context")).and_then(Value::as_object) {
            let num = |k: &str| c.get(k).and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0);
            let used = num("used");
            let window = crate::compact_window::effective_window(crate::compact_window::window_of(&t.session_id, st.as_ref().and_then(|s| s.get("model")).and_then(Value::as_str)), num("limit"));
            let (limit, percent) = (used.map(|_| window as f64), used.map(|u| crate::compact_window::percent_of(u, window).round()));
            let mut ctx = serde_json::Map::new();
            for (k, v) in [("used", used), ("limit", limit), ("percent", percent)] {
                if let Some(v) = v {
                    ctx.insert(k.into(), if v.fract() == 0.0 { json!(v as u64) } else { json!(v) });
                }
            }
            if !ctx.is_empty() {
                r["context"] = Value::Object(ctx);
            }
        }
        Self::details(r)
    }

    pub(super) fn close(&self, t: &switch::Target) -> OpResult {
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        self.close_here(t)
    }

    pub(super) fn close_here(&self, t: &switch::Target) -> OpResult {
        let (host, allowed, _) = match self.guard_here(t) {
            Ok(g) => g,
            Err(e) => return failed(e),
        };
        // 使用者自己開的才會留下終端機分頁；ASN 開的（自帶終端或舊式主控台）整扇收掉。要在關之前判斷（關了就找不到往上的 GUI）
        let kept = !switch::opened_by_asn(self.env.os(), &self.env.os().processes(), t.pid);
        // 守門 3：沒有 ASN 承載殼的視窗不送關閉訊息，只結束 claude 與子孫（自帶終端裡的，結束後再收掉那個 GUI，見 close_session）
        if let Err(e) = switch::close_session(self.env.os(), &self.env.timing(), t.pid, &allowed, host, host.is_some()) {
            return failed(e);
        }
        self.forget_session(t);
        ok(if kept { "已結束 Claude；原本的終端機分頁會留下" } else { "已關閉視窗" }, Some(json!({ "pid": t.pid, "kept_terminal": kept })))
    }

    /// 關掉目標、照 `argv` 開新視窗、等同名的新視窗出現。new_sid_required＝新視窗的 sessionId 必須和舊的不同（轉交）。
    /// `partner`＝這一位夥伴的代號（逾時時照它問讀畫面的判斷，看新視窗是不是卡在確認畫面；沒有就只回原句）
    /// `new_session`＝這次開的是換班的新對話、事先指定好的對話編號（#2898）：開窗**之前**登記「這段對話是 `partner` 那一位」，新視窗出現時認回同一個代號；
    /// 其他重開（改名、換模型）本來就帶 --resume 沿用同一段對話，傳 None
    pub(super) fn reopen(&self, op: Option<&Op>, partner: Option<&PartnerId>, t: &switch::Target, new_name: &str, argv: Vec<String>, new_sid_required: bool, new_session: Option<crate::partner::id::SessionId>) -> OpResult {
        let os = self.env.os();
        let (host, allowed, in_wt) = match self.guard(t) {
            Ok(g) => g,
            Err(e) => return failed(e),
        };
        if let Err(e) = self.reopen_preflight() {
            return failed(e);
        }
        let argv = crate::launch::remote_control::align(argv, self.env.claude_remote_control(), new_name);
        let plan = match switch::plan_for(t, new_name, argv, in_wt) {
            Ok(p) => p,
            Err(e) => return failed(e),
        };
        // 這裡刻意問逐字相同的 `same_raw_name`、不問 `window_called`（#2498 3c-2）：兩邊都是 sessions 檔裡的現名（`t.name` 來自 `switch::resolve` 讀 sessions 檔，
        // `new_name` 是我們自己放進命令列的名字）；換成 `same_name` 只會把全形空格與半形空格不同的名字誤當同一個
        let old_pids: HashSet<u32> = console::read_sessions(&self.dirs.sessions)
            .iter()
            .filter(|s| s.get("name").and_then(Value::as_str).is_some_and(|n| Self::same_raw_name(n, &t.name) || Self::same_raw_name(n, new_name)))
            .filter_map(|s| s.get("pid").and_then(Value::as_u64).map(|p| p as u32))
            .collect();
        if let Some(o) = op {
            self.stage(o, "closing");
        }
        if let Err(e) = switch::close_session(os, &self.env.timing(), t.pid, &allowed, host, host.is_some()) {
            return failed(e);
        }
        self.forget_session(t);
        // 新視窗開出來之前先量：新視窗（改名時同一段對話）不能算成「另一個視窗」
        let still_open = self.still_open_note(t);
        if let Some(o) = op {
            self.stage(o, "opening");
        }
        // 換班：開窗前先把「新對話是這一位」交給收發橋（順序不能顛倒，新視窗一出現橋就要認人）；開窗失敗或沒確認也不清，登記的編號只有這個新視窗會帶
        if let (Some(session), Some(id)) = (new_session, partner) {
            // #3070：同一件事寫進檔案，ASN 在橋記到新對話之前重啟或重開機也接得回來
            self.note_handover_next(id, &t.session_id, &session);
            self.note_inherit(session, id);
        }
        let new_window = || -> Option<(u32, String)> {
            for s in console::read_sessions(&self.dirs.sessions) {
                // 等新視窗：現名對我們放進命令列的名字，逐字比（理由同上，不問對照表）
                if !s.get("name").and_then(Value::as_str).is_some_and(|n| Self::same_raw_name(n, new_name)) || s.get("kind").and_then(Value::as_str).map(|k| k != "interactive").unwrap_or(false) {
                    continue;
                }
                let Some(p) = s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()) else { continue };
                let sid = s.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
                if old_pids.contains(&p) || !os.alive(p) || (new_sid_required && (sid.is_empty() || sid == t.session_id)) {
                    continue;
                }
                return Some((p, sid));
            }
            None
        };
        // 新視窗命令列帶的對話編號（終端對照表記的是同一個值）；沒帶就無從確認有沒有開成，不重開（#3065）
        let conversation = crate::launch::win_term::session_id_of(&plan.argv);
        let (wait_ms, poll_ms) = (self.env.timing().appear_wait_ms, self.env.timing().poll_ms);
        let mut retried = false;
        let (found, native) = loop {
            let mut parked = false;
            if let Err(e) = self.env.launch(&plan) {
                // 開窗格逾時、但窗格已記成「暫時接不回」、背景會自動接回（#2358）：視窗多半其實已經開好，不是失敗，照常往下等新視窗出現
                // （接回來就是成功；一直等不到、又確認不了沒開成，走下面「已送出、還沒確認」）。判斷只看這一點，其餘的失敗照舊回 failed
                if !self.env.launch_parked() {
                    return failed_after_close(match &still_open {
                        None => format!("原視窗已關閉，但重開失敗：{e}"),
                        Some(n) => format!("{n}；重開失敗：{e}"),
                    });
                }
                parked = true;
                self.log.line(&format!("reopen: spawn timed out but the pane is parked for background reclaim, keep waiting for the new window: {e}"));
            }
            // 開在哪種終端：退到原生主控台時記下原因（#1867，同喚醒的做法）；換班、換模型、改名的重開都走這裡
            let native = self.env.launched_native();
            let mut found: Option<(u32, String)> = None;
            switch::wait_until(os, wait_ms, poll_ms, || {
                found = new_window();
                found.is_some()
            });
            // #3065：逾時的窗格可能根本沒開成（背景確認沒有就把列拿掉，沒有人通知這裡）
            if parked && found.is_none() {
                if let Some(conv) = conversation.as_deref() {
                    // 列還在（終端服務慢、清單讀不到）就再等兩倍時間：視窗出現就是成功，列被拿掉就不用再等
                    if !self.env.parked_spawn_dropped(conv) {
                        switch::wait_until(os, wait_ms * 2, poll_ms, || {
                            found = new_window();
                            found.is_some() || self.env.parked_spawn_dropped(conv)
                        });
                    }
                    if found.is_none() && self.surely_not_opened(t, conv) {
                        if retried {
                            self.log.line("reopen: the second attempt did not open a window either, giving up");
                            return failed_after_close(NOT_OPENED_TWICE);
                        }
                        // 距上次檢查可能超過兩分鐘：再開之前重問一次本機開關與現在開不開得了
                        if self.env.allow_remote() && self.reopen_preflight().is_ok() {
                            self.log.line("reopen: the parked pane never opened (no terminal row, nothing holds this conversation), opening once more");
                            retried = true;
                            continue;
                        }
                    }
                }
            }
            break (found, native);
        };
        match found {
            Some((pid, sid)) => match native {
                // 結果照舊（pid、session_id、old_pid 不動），多兩個選填欄位；畫面只補一句，原因不放畫面
                Some(why) => ok(format!("新視窗已出現{NATIVE_TERM_NOTE}"), Some(json!({ "pid": pid, "session_id": sid, "old_pid": t.pid, "term": "native", "reason": why }))),
                None => ok("新視窗已出現", Some(json!({ "pid": pid, "session_id": sid, "old_pid": t.pid }))),
            },
            None => {
                let base = match &still_open {
                    None => "原視窗已關閉、新視窗已送出，但一直沒看到同名的新視窗出現".to_string(),
                    Some(n) => format!("{n}；新視窗已送出，但一直沒看到同名的新視窗出現"),
                };
                // 讀畫面看到新視窗卡在信任資料夾／略過權限同意：接在原句後面講清楚要本人到終端自己選
                let code = partner.and_then(|p| self.env.screen_code(p));
                match crate::launch::stuck_notice::message_for(&DisplayName::new(new_name), code) {
                    Some(m) => unconfirmed(format!("{base}。{m}")),
                    None => unconfirmed(base),
                }
            }
        }
    }

    /// 關掉目標之後，這段對話如果還有別的視窗開著就不能說「原視窗已關閉」（以為關乾淨了）：回明說的那一句；沒有就是 None
    pub(super) fn still_open_note(&self, t: &switch::Target) -> Option<String> {
        self.other_window_label(t).map(|which| format!("這個視窗已結束，但這段對話還有另一個視窗{which}開著"))
    }

    pub(super) fn rename(&self, op: &Op, t: switch::Target) -> OpResult {
        let new = op.new_name.as_str();
        if !is_compliant(new) {
            return failed("新名字不合規則");
        }
        if Self::window_called(new, &t.name) {
            return failed("新名字和目前的一樣");
        }
        // 撞到別的活視窗的名字不行；目標自己不算
        if self.typed_name_in_use(new, NameScope::Claude { except_pid: Some(t.pid) }) {
            return failed(format!("已經有叫「{}」的視窗", clean(new, PARTNER_NAME_MAX)));
        }
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        if let ModRes::Done(r) = self.via_mod(op, &t, new) {
            return r;
        }
        // 退路：重開。等外掛的這段時間視窗可能已經變了，重新確認一次還是同一個
        let t2 = match self.find_target(op) {
            Ok(x) if x.pid == t.pid && x.session_id == t.session_id => x,
            Ok(_) => return failed("這個視窗在等待期間換了，請重新操作"),
            Err(e) => return failed(e),
        };
        if !crate::launch::resume::has_transcript(&self.dirs.projects, &t2.session_id, None) {
            return failed(NEVER_TALKED_RENAME);
        }
        let argv = switch::rewrite_args_opts(&t2.args, Some(&t2.session_id), new, switch::current_model(&t2.args).as_deref(), None);
        self.reopen(None, self.partner_of(&op.partner_id).as_ref(), &t2, new, argv, false, None)
    }

    pub(super) fn model(&self, op: &Op, t: switch::Target) -> OpResult {
        let (model, effort) = (Some(op.model.as_str()).filter(|m| !m.is_empty()), Some(op.effort.as_str()).filter(|e| !e.is_empty()));
        if model.map_or(effort.is_none(), |m| !switch::valid_model(m)) {
            return failed("模型名稱不合法");
        }
        if effort.is_some_and(|e| !switch::valid_effort(e)) {
            return failed(crate::i18n::text("zh-Hant", "partner.op_bad_effort", &[]));
        }
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        if let ModRes::Done(r) = self.switch_via_mod(op, &t, model, effort) {
            return r;
        }
        let t2 = match self.find_target(op) {
            Ok(x) if x.pid == t.pid && x.session_id == t.session_id => x,
            Ok(_) => return failed("這個視窗在等待期間換了，請重新操作"),
            Err(e) => return failed(e),
        };
        // 沿用既有的切換流程（它會再確認閒置、守門、關、重開、等新視窗）；動手前先過我們自己的守門
        if let Err(e) = self.guard(&t2).and_then(|_| self.reopen_preflight()) {
            return failed(e);
        }
        let Ok(partner) = op.partner_id.parse::<PartnerId>() else {
            return failed(addressed::UNKNOWN_PARTNER);
        };
        let mut req = SwitchRunReq::of_window(partner, t2.pid, t2.session_id.clone(), op.model.clone());
        req.effort = effort.map(String::from);
        let env = self.env.clone();
        let log = self.log.clone();
        let launch = move |plan: &Plan| {
            env.launch(plan).or_else(|e| {
                if !env.launch_parked() {
                    return Err(e);
                }
                log.line(&format!("model: spawn timed out but the pane is parked for background reclaim, keep waiting for the new window: {e}"));
                Ok(())
            })
        };
        let v = switch::run_with(self.env.os(), &self.dirs.sessions, &req, &launch, &self.env.timing());
        if v.get("ok").and_then(Value::as_bool) == Some(true) {
            return ok("已切換模型", Some(switched_result(json!({ "pid": v.get("newPid"), "session_id": v.get("sessionId") }), model, effort)));
        }
        let reason = v.get("reason").and_then(Value::as_str).unwrap_or("切換失敗").to_string();
        if v.get("stage").and_then(Value::as_str) == Some("verify") {
            unconfirmed(reason)
        } else {
            failed(reason)
        }
    }
}
