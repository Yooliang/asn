use super::*;
use crate::handed::Got;

pub(super) const BUSY: &str = "這個視窗正在處理上一個操作，請稍後再試";

impl PartnerOps {
    pub(crate) async fn pull(self: &Arc<Self>) -> bool {
        if self.off.load(Ordering::Relaxed) {
            return true;
        }
        self.report_left().await;
        let (asked, unsent) = (crate::handed::asking(), self.results.unsent());
        let v = match self.relay.api("partner_op_pending", Some(json!({ "again": true }))).await {
            Ok(v) => v,
            Err(e) => {
                if crate::relay::set_name_unsupported(&e) {
                    self.off.store(true, Ordering::Relaxed);
                    self.log.line("partner_op_pending not supported by backend (remote partner ops off until restart)");
                } else if !self.warned.swap(true, Ordering::Relaxed) {
                    self.log.line(&format!("partner_op_pending failed: {e} (will keep trying quietly)"));
                }
                return false;
            }
        };
        self.warned.store(false, Ordering::Relaxed);
        self.results.resend();
        for o in v.get("ops").and_then(Value::as_array).cloned().unwrap_or_default() {
            let op = Op::parse(&o);
            match self.handed.got(&o, asked, &unsent) {
                Got::Do => self.begin(op),
                Got::Refuse(why) if !self.left_behind(&op.id) => {
                    let me = self.clone();
                    tokio::spawn(async move { me.finish(&op, failed(why), None).await });
                }
                _ => {}
            }
        }
        crate::link_asks::none_in(&v, "ops")
    }

    pub(crate) fn all_sent(&self) -> bool {
        self.results.unsent().is_empty() && self.none_left()
    }

    pub(super) fn begin(self: &Arc<Self>, op: Op) {
        if op.id.is_empty() || !self.seen.lock().unwrap().insert(op.id.clone()) {
            return;
        }
        if op.op == "handover" {
            self.handover_started(&op.id);
        }
        let me = self.clone();
        tokio::spawn(async move {
            // 帶了夥伴代號的操作：換成那位現在的視窗名，認不得就在這裡回失敗
            let op = match me.addressed_op(&op) {
                Ok(found) => found,
                Err(why) => {
                    me.finish(&op, failed(why), None).await;
                    return;
                }
            };
            // 同一位夥伴同時只處理一個操作（鍵是夥伴代號，改名、對照表換了都是同一把）。
            // 換班正在等前任寫交接時，本人按「關閉」放行（卡死的出口，#1908）；其他操作照舊一次一件。
            // 身分在這裡一次算好：做完（視窗可能已經關了）記關閉名字用的現名也從它來
            // 找視窗（讀 sessions 檔與程序表）與搶位在同一步、不 await：拿到操作的順序就是搶位的順序
            let id = me.window_ident(&op.partner_id);
            let turn = me.take_turn_with(&id, &op.op);
            if turn == Turn::Busy {
                let r = failed(BUSY);
                me.finish(&op, r, None).await;
                return;
            }
            let (m2, o2) = (me.clone(), op.clone());
            let r = tokio::task::spawn_blocking(move || m2.execute(&o2)).await.unwrap_or_else(|e| failed(format!("背景工作失敗：{e}")));
            if turn == Turn::First {
                me.release(std::slice::from_ref(&id.key));
            }
            me.finish(&op, r, id.raw.as_deref()).await;
        });
    }

    pub(crate) fn addressed_op(&self, op: &Op) -> Result<Op, &'static str> {
        let directory = self.directory.lock().unwrap().clone();
        directory.map_or_else(|| Ok(op.clone()), |d| addressed::addressed(&d, op))
    }

    /// 寫 log、往來記錄，再回報後台
    pub(super) async fn finish(&self, op: &Op, r: OpResult, raw: Option<&str>) {
        let r = self.noted_failure(op, r).await;
        self.record(op, &r);
        self.note_closed(op, &r, raw);
        let detail: String = r.detail.chars().take(DETAIL_MAX).collect();
        let mut body = json!({ "id": op.id, "status": r.status, "detail": detail });
        if let Some(res) = &r.result {
            body["result"] = res.clone();
        }
        let kept = self.results.keep("partner_op_result", body);
        self.handover_done(&op.id);
        self.results.send(kept).await;
    }

    pub(super) fn record(&self, op: &Op, r: &OpResult) {
        let what = op.what();
        let who = op.who();
        self.log.line(&format!("partner_op {} name={} op={} by={} -> {}{}", clean(&op.id, 40), clean(&op.name, PARTNER_NAME_MAX), clean(&op.op, 20), who, r.status, if r.detail.is_empty() { String::new() } else { format!(" ({})", clean(&r.detail, 120)) }));
        let label = match r.status {
            "ok" => "成功",
            "unconfirmed" => "未確認",
            "abandoned" => "作罷",
            _ => "失敗",
        };
        let body = format!("下令：{who}（{}）\n動作：{what}\n結果：{label}{}", if op.created_at.is_empty() { "時間不明".to_string() } else { clean(&op.created_at, 40) }, if r.detail.is_empty() { String::new() } else { format!("，{}", clean(&r.detail, 200)) });
        let id = clean(&op.id, 40);
        // 名字用目錄記的現名（視窗已關掉、手機送來的是舊名時也一樣）；目錄沒有才用指令帶的名字
        let partner = self.partner_of(&op.partner_id);
        let shown = self.current_name(partner.as_ref()).unwrap_or_else(|| clean(&op.name, PARTNER_NAME_MAX));
        self.corr_op(partner, &shown, &Entry { ts_ms: self.env.now_ms(), dir: Dir::Op, from: &who, to: &shown, id: &id, body: &body, attachments: &[] });
    }

    /// 夥伴目錄記的視窗現名；沒有目錄、目錄沒有這一位回 None
    fn current_name(&self, partner: Option<&PartnerId>) -> Option<String> {
        let directory = self.directory.lock().unwrap().clone()?;
        directory.wire_name(partner?).map(|n| n.to_string())
    }

    pub(super) fn directory_session(&self, partner_id: &str) -> String {
        let Ok(id) = partner_id.parse::<PartnerId>() else { return String::new() };
        let directory = self.directory.lock().unwrap().clone();
        directory.and_then(|d| d.latest_session_of(&id)).map(|s| s.to_string()).unwrap_or_default()
    }

    pub(super) fn partner_of(&self, partner_id: &str) -> Option<PartnerId> {
        let id = partner_id.parse::<PartnerId>().ok()?;
        let directory = self.directory.lock().unwrap().clone()?;
        directory.get(&id).is_some().then_some(id)
    }

    /// 往來記錄寫到那位夥伴的檔；認不出是哪位就只記 log
    pub(super) fn corr_op(&self, partner: Option<PartnerId>, shown: &str, entry: &Entry) {
        let Some(partner) = partner else {
            self.log.line(&format!("corr log skipped id={}: no partner for this entry", entry.id));
            return;
        };
        if let Err(e) = self.corr.append(&partner, shown, entry) {
            self.log.line(&format!("corr log failed partner={partner}: {e}"));
        }
    }

    pub(crate) fn set_directory(&self, directory: crate::partner::directory::PartnerDirectory) {
        *self.directory.lock().unwrap() = Some(directory);
    }

    pub(crate) fn execute(&self, op: &Op) -> OpResult {
        if !KNOWN_OPS.contains(&op.op.as_str()) {
            return failed(format!("這個版本的 ASN 不認得「{}」這個動作", clean(&op.op, 20)));
        }
        if op.name.is_empty() {
            return failed("缺少視窗名字");
        }
        if op.op != "info" && !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        // 使用者自己在終端機開的前景程序（名單上的「grok #pid（前景）」）本來就沒有夥伴代號：「換班接手」在這裡的意思是「接手」
        if op.op == "handover" && op.partner_id.is_empty() {
            if let Some(pid) = super::engines::pi_adopt::proc_pid(&op.name) {
                return self.execute_pi_adopt(op, pid);
            }
            if let Some(pid) = super::engines::grok_adopt::proc_pid(&op.name) {
                return self.execute_adopt(op, pid);
            }
        }
        // 指令帶的名字受保護就不往下做（只會多擋、不會少擋）
        if (self.protect)(&op.name, 0) {
            return failed(PROTECTED);
        }
        // 喚醒一位目錄沒有列的離線夥伴（升級後沒再開過的）：沒有目錄的資料可用，照指令帶的名字與對話接回；
        // 守門（對話編號、對話紀錄、對話有沒有屬於別位）都在 `resume`，任何一關不過就不開窗（#2706）。
        // 目錄存檔還沒讀成時「沒有這一列」不可信，不放行、回可重試的一句
        match self.unlisted_resume(op) {
            Ok(Some(_)) => return self.resume(op),
            Err(why) => return failed(why),
            Ok(None) => {}
        }
        // 其餘一律照指令帶的夥伴代號問夥伴目錄：分流看目錄記的引擎，找人用目錄記的資料，不拿指令帶的名字（#2479）
        let (partner, current) = match self.directory_entry(&op.partner_id) {
            Ok(found) => found,
            Err(why) => return failed(why),
        };
        // 往下要用的視窗名與對話編號換成目錄記的
        let session_id = partner.session.as_ref().map(ToString::to_string).unwrap_or_default();
        let recorded = Op { name: current.to_string(), session_id, ..op.clone() };
        match partner.engine.0.as_str() {
            CLAUDE_ENGINE if op.op == "resume" => self.resume(&recorded),
            CLAUDE_ENGINE => self.execute_claude(op),
            PI_ENGINE => self.execute_pi_partner(&recorded, &partner),
            ACP_ENGINE => self.execute_acp_partner(&recorded, &partner),
            codex_manage::CODEX_ENGINE => self.execute_codex_partner(&recorded, &partner),
            _ => failed(UNSUPPORTED),
        }
    }

    /// 喚醒的對象是目錄沒有列的離線夥伴（#2706）：`Ok(Some)` 回指令帶的代號；沒接目錄、不是喚醒、代號格式不對、目錄有這一列都是 `Ok(None)`；
    /// 目錄存檔還沒讀成回 `Err`（要給使用者看的可重試一句，見 `addressed::unlisted_resume`）
    pub(super) fn unlisted_resume(&self, op: &Op) -> Result<Option<PartnerId>, &'static str> {
        let Some(directory) = self.directory.lock().unwrap().clone() else { return Ok(None) };
        addressed::unlisted_resume(&directory, op)
    }

    /// 指令帶的代號在夥伴目錄裡是哪一位、現名是什麼；沒帶、格式不對、認不得（含沒接目錄）回要給使用者看的原因
    pub(super) fn directory_entry(&self, partner_id: &str) -> Result<(Partner, RawName), &'static str> {
        if partner_id.is_empty() {
            return Err(NO_PARTNER_ID);
        }
        let id = partner_id.parse::<PartnerId>().map_err(|()| addressed::UNKNOWN_PARTNER)?;
        let directory = self.directory.lock().unwrap().clone();
        directory.and_then(|d| Some((d.get(&id)?, d.wire_name(&id)?))).ok_or(NO_PARTNER_WINDOW)
    }

    /// 內建通道那一位：照夥伴目錄記的固定編號鍵找工作者；清單裡恰好對得上一把才動手
    pub(super) fn execute_acp_partner(&self, op: &Op, partner: &Partner) -> OpResult {
        let Some(acp) = self.acp_admin() else { return failed(UNSUPPORTED) };
        let directory = self.directory.lock().unwrap().clone();
        let recorded = directory.map(|d| d.worker_ids(&partner.id, &partner.engine)).unwrap_or_default();
        let mut live = recorded.iter().filter_map(|w| WorkerKey::new(w)).filter(|k| acp.has_worker(k));
        match (live.next(), live.next()) {
            (Some(key), None) => self.execute_acp(op, &key, &*acp),
            _ => failed(NO_WORKER),
        }
    }

    /// pi 那一位：照目錄記的對話編號或程序找它現在登記的視窗；沒開著的只能喚醒
    pub(super) fn execute_pi_partner(&self, op: &Op, partner: &Partner) -> OpResult {
        match self.pi_window_of(partner) {
            // 切換模型、改名、關閉底下照登記的視窗名找（`read_windows` 讀出來的名字不重複），交給它找到的那一扇的名字
            Some(window) => self.execute_pi(&Op { name: window.name.clone(), ..op.clone() }, &window),
            None => match op.op.as_str() {
                "resume" => self.resume(op),
                "restart" | "remove" | INTERRUPT | NEW_CHAT => failed(UNSUPPORTED),
                _ => failed(PI_WINDOW_GONE),
            },
        }
    }

    /// pi 擴充登記著、程序還活著的視窗裡屬於這一位的那一扇：先比對話編號，再比程序編號
    pub(super) fn pi_window_of(&self, partner: &Partner) -> Option<roster::Window> {
        let os = self.env.os();
        let dir = super::engines::pi::windows_dir(&self.env.pi_home());
        let live = super::engines::pi::read_windows(&dir, self.env.now_ms(), |p| os.alive(p));
        let session = partner.session.as_ref().map(ToString::to_string);
        let by_session = session.and_then(|s| live.iter().position(|w| w.session_id.as_deref() == Some(s.as_str())));
        let at = by_session.or_else(|| live.iter().position(|w| partner.process.is_some_and(|p| p.0 == w.pid)))?;
        live.into_iter().nth(at)
    }

    pub(super) fn execute_claude(&self, op: &Op) -> OpResult {
        if ["restart", "remove", INTERRUPT, NEW_CHAT].contains(&op.op.as_str()) {
            return failed(UNSUPPORTED);
        }
        if op.op == "resume" {
            return self.resume(op);
        }
        let target = match self.find_target(op) {
            Ok(t) => t,
            Err(e) => return failed(e),
        };
        match op.op.as_str() {
            "info" => self.info(&target),
            "close" => self.close(&target),
            "rename" => {
                let old = target.name.clone();
                // 別扇活視窗也叫舊名時，終端對照表照名字改會連別位一起改到，這次不同步
                let shared = self.typed_name_in_use(&old, NameScope::Claude { except_pid: Some(target.pid) });
                let r = self.rename(op, target);
                if shared { r } else { self.relabel_if_ok(op, &old, r) }
            }
            "model" => self.model(op, target),
            _ => self.noted_handover(op, target),
        }
    }

    /// 守門 1、2、5：照指令帶的夥伴代號找視窗（與 /指令、同名視窗共用 `partner_windows`），唯一一個活著的互動式視窗才算，
    /// 再用「現名＋sessionId＋pid」重新確認。命令列只在確認過的 pid 上讀（看是不是 claude、取啟動參數），絕不拿來找程序。
    ///
    /// 指令帶的名字只拿來顯示，不拿來找人：沒帶代號、格式不對、目錄認不到活著的視窗都回失敗。
    /// 交給 `switch::resolve` 與下游的一律是 sessions 檔裡的**現名**；名字合不合 ASN 的命名規則不擋（改名是離開「名字待改」的正路）
    pub(super) fn find_target(&self, op: &Op) -> Result<switch::Target, String> {
        // 保護名單比的是找到的視窗現名與程序編號；指令帶的名字也一併擋，只會多擋、不會少擋
        if (self.protect)(&op.name, 0) {
            return Err(PROTECTED.into());
        }
        if op.partner_id.is_empty() {
            return Err(NO_PARTNER_ID.into());
        }
        let Ok(partner) = op.partner_id.parse::<PartnerId>() else {
            return Err(addressed::UNKNOWN_PARTNER.into());
        };
        let hits = self.partner_windows(std::slice::from_ref(&partner));
        if hits.iter().any(|w| (self.protect)(&w.raw, w.pid) || (self.protect)(&op.name, w.pid)) {
            return Err(PROTECTED.into());
        }
        match hits.as_slice() {
            [] => Err(NO_PARTNER_WINDOW.into()),
            [w] => switch::resolve(self.env.os(), &self.dirs.sessions, w.pid, Some(&w.session_id)),
            _ => Err(MANY_PARTNER_WINDOWS.into()),
        }
    }

    /// 要「先關舊的再開新的」之前：開不了新視窗就回失敗，舊的不動（#2863 3c）
    pub(super) fn reopen_preflight(&self) -> Result<(), String> {
        match self.env.relaunch_blocked() {
            None => Ok(()),
            Some(why) => Err(format!("原本的視窗沒有關閉。{why}")),
        }
    }

    pub(super) fn guard(&self, t: &switch::Target) -> Result<(Option<u32>, Vec<u32>, bool), String> {
        if !self.env.allow_remote() {
            return Err(CONSENT_OFF.into());
        }
        self.guard_here(t)
    }

    pub(super) fn guard_here(&self, t: &switch::Target) -> Result<(Option<u32>, Vec<u32>, bool), String> {
        let os = self.env.os();
        if (self.protect)(&t.name, t.pid) {
            return Err(PROTECTED.into());
        }
        let table = os.processes();
        let host = switch::asn_host_of(os, &table, t.pid);
        let allowed = switch::kill_set_with(&table, t.pid, host, os.own_pid(), &|p| os.started_ms(p));
        if !allowed.contains(&t.pid) {
            return Err("守門：這個程序不允許結束".into());
        }
        Ok((host, allowed, switch::in_windows_terminal(&table, t.pid)))
    }

    /// sessionId 目前對到的程序（名單上的工作階段檔）
    pub(super) fn session_pid(&self, sid: &str) -> Option<u32> {
        console::read_sessions(&self.dirs.sessions).iter().find(|s| s.get("sessionId").and_then(Value::as_str) == Some(sid)).and_then(|s| s.get("pid").and_then(Value::as_u64)).and_then(|p| u32::try_from(p).ok())
    }

    pub(super) fn session_rec(&self, pid: u32) -> Option<Value> {
        console::read_sessions(&self.dirs.sessions).into_iter().find(|s| s.get("pid").and_then(Value::as_u64) == Some(pid as u64))
    }
}
