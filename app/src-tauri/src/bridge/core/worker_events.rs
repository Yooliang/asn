use super::*;
use crate::bridge::engines::acp_worker::RECEIVED;

impl Core {
    pub async fn on_worker_line(&mut self, l: WorkerLine, now: u64) {
        self.now = now;
        match l {
            WorkerLine::Started(_) => {
                self.worker_fails = 0;
                self.parser.reset_process();
                self.respond_open = false; // worker 重啟：舊的一輪不會再有結果了
                self.end_fwd_turn("worker restarted");
                self.rotate_note_started();
                self.rotate_resend();
                self.respond_redo().await;
            }
            WorkerLine::Exited(_) => {
                self.respond_open = false;
                self.end_fwd_turn("worker exited");
                self.respond_exited().await;
            }
            WorkerLine::CannotStart(why) => {
                self.respond_cannot_start(why.why());
                self.worker_down.failed(why);
            }
            WorkerLine::Line(line) => {
                self.worker_down.works();
                self.respond_line();
                let r = self.parser.feed_at(&line, now);
                if self.cfg.respond.is_some() && r.working {
                    self.respond_open = true;
                }
                for l in &r.logs {
                    self.log.line(l);
                }
                self.write_inflight();
                if r.turn_done {
                    self.respond_open = false;
                    self.end_fwd_turn("turn done");
                }
                for ev in r.events {
                    match ev {
                        WorkerEvent::Sent(id) => {
                            self.quota_release("worker reported sent"); // worker 真的在工作＝額度恢復
                            self.rotate_note_ok();
                            // 原文替換的那封：要有 hook 寫的已套用紀錄、而且雜湊對得上才算送出
                            if let Some(h) = self.exact_ids.remove(&id) {
                                let ok = super::forward_gate::read_applied(&self.cfg.work_dir, &id).as_deref() == Some(h.as_str());
                                self.prune_forward_files();
                                if !ok {
                                    self.on_not_applied(&id).await;
                                    continue;
                                }
                            }
                            self.on_sent(&id).await
                        }
                        WorkerEvent::GateDenied(kind) => {
                            let id = self.parser.take_denied_id();
                            self.on_gate_denied(kind, id).await
                        }
                        WorkerEvent::Fail(id, reason) => {
                            self.quota_release("worker reported fail");
                            self.count_worker_fail();
                            if self.short_on_fail(&id) {
                                continue;
                            }
                            self.on_fail(&id, &reason).await
                        }
                        WorkerEvent::AuthFailed => {
                            self.on_worker_auth_failed().await
                        }
                        WorkerEvent::DeliveryProblem { kind, recipient } => self.on_delivery_problem(kind, &recipient).await,
                        WorkerEvent::DeliveryProblems { kind, recipients, more, count } => self.on_delivery_problems(kind, &recipients, more, count).await,
                        WorkerEvent::Misrouted { id, expected, actual } => self.on_misrouted(&id, &expected, &actual).await,
                        WorkerEvent::Quota { resets_at, kind } => {
                            if self.cfg.respond.is_some() {
                                self.respond_quota(resets_at, &kind).await;
                            } else {
                                self.on_quota(resets_at, &kind).await
                            }
                        }
                        WorkerEvent::Reply { from, text } => {
                            self.quota_release("worker replied");
                            self.quota_ep = None;
                            self.respond_recovered();
                            let from = self.cfg.respond.clone().unwrap_or(from);
                            self.on_reply(&from, &text, None).await
                        }
                    }
                }
                if r.turn_error {
                    self.respond_error();
                }
                if r.restart {
                    self.sink.kill();
                } else {
                    self.resend_unsent(r.unsent);
                }
            }
        }
    }

    pub async fn on_sent(&mut self, id: &str) {
        let Some(i) = self.idx(id) else {
            self.quota_sent_after_hold_room(id);
            return;
        };
        // Sent 比額度事件晚到：這封其實已經轉交成功了，不能等恢復後再送一次
        if self.pending[i].state == State::Held && self.held_items.remove(id).is_some() {
            self.log.line(&format!("sent id={id} arrived after the quota event: already forwarded, not resending"));
            self.pending[i].state = State::Forwarding;
        }
        if self.pending[i].state != State::Forwarding {
            return;
        }
        self.pending[i].state = State::Waiting;
        let forwarded = self.pending[i].clone();
        self.note_forwarded(&forwarded);
        if self.quota_until == 0 && !self.is_respond(self.pending[i].target_id.as_ref()) {
            self.quota_ep = None; // 收發室 worker 真的完成了轉交＝額度恢復，下次用完再通知
        }
        let channel = self.engine_of(self.pending[i].target_id.as_ref()) == "acp"; // 群組點名也算：重開時要補轉交（#845）
        self.pending[i].channel = channel;
        self.persist();
        let (target, to, t0, no_reply) = (self.pending[i].target.clone(), self.pending[i].target_id.clone(), self.pending[i].t0, self.pending[i].no_reply);
        if let Some(r) = self.pending[i].room.clone() {
            // 群組訊息：只記 log、開始等回覆；不 ack（群組沒有信箱）
            self.log.line(&format!("forwarded room={} #{} -> {target}", r.id, r.seq));
            self.pending[i].t = self.now;
            return;
        }
        if channel {
            // 內建通道：這一輪結束（Replied 或 Fail）才 ack，重開時沒做完的信還在信箱（#828）
            self.log.line(&format!("forwarded id={id} -> {target} ({}ms, ack when the turn ends)", self.now.saturating_sub(t0)));
            self.pending[i].t = self.now;
            self.ack_wait.insert(id.into(), 0);
            self.channel_wait.insert(id.into());
            return;
        }
        if no_reply {
            let back = Some(Origin::of(&self.pending[i])).filter(|_| !self.bounce_notices.contains(id));
            while self.told_only.len() >= pending::TOLD_ONLY_MAX {
                let Some(oldest) = self.told_only.iter().min_by_key(|(_, (_, _, at))| *at).map(|(k, _)| k.clone()) else { break };
                self.told_only.remove(&oldest);
            }
            self.told_only.insert(id.into(), (to.clone(), back, self.now));
            self.remove(id);
            self.log.line(&format!("forwarded id={id} -> {target} (no-reply mail, no timer)"));
            self.ack_ids(&[id.to_string()]).await;
            return;
        }
        self.log.line(&format!("forwarded id={id} -> {target} ({}ms)", self.now.saturating_sub(t0)));
        self.pending[i].t = self.now;
        if self.defers_ack(to.as_ref()) {
            self.ack_wait.insert(id.into(), 0); // 寄回成功才 ack（Replied 事件）
            return;
        }
        self.ack_ids(&[id.to_string()]).await;
    }

    pub(super) async fn on_held(&mut self, id: &str, hold: Hold) {
        let Some(i) = self.idx(id).filter(|&i| matches!(self.pending[i].state, State::Waiting | State::Notified)) else { return };
        self.pending[i].t = self.now + self.cfg.late_keep_ms;
        self.persist();
        let p = self.pending[i].clone();
        self.log.line(&format!("mail held by {} id={id}: {hold:?}", p.target));
        if let Some(room) = &p.room {
            self.room_held_notice(&p, room, hold).await;
        } else if !Self::is_system_notice(&p.from_agent) && !self.bounce_notices.contains(id) {
            let text = format!("（收發室）{} 還沒開始處理這封信：{}信沒有不見，不用再寄一次。", DisplayName::new(&p.target), hold.why());
            self.send_back_kept(&Origin::of(&p), &text, p.target_id.as_ref(), None).await;
        }
    }

    pub(super) fn engine_only_reply(&self, f: impl Fn(&EngineSet) -> Option<String>) -> Option<String> {
        if !self.cfg.engine_only {
            return None;
        }
        self.engines.as_ref().and_then(|e| f(e))
    }

    pub(super) fn defers_ack(&self, to: Option<&PartnerId>) -> bool {
        let eng = self.engine_of(to);
        self.engines.as_ref().is_some_and(|e| e.ack_after_reply(&eng))
    }

    pub(super) fn is_payment_error(why: &str) -> bool {
        let w = why.to_lowercase();
        ["payment required", "balance exhausted", "http 402", "http/1.1 402", "http/2 402", "status 402", "status: 402", "status code 402", "api 402", "error 402", "error: 402", "code 402", "(402)", "402 {"].iter().any(|k| w.contains(k))
    }

    /// 失敗原因是不是「對方收到了、但它的回覆被內容過濾擋下」（不是沒轉交）
    pub(in crate::bridge) fn reply_blocked(why: &str) -> bool {
        let l = why.to_lowercase();
        l.contains("blocked by content safety") || l.contains("content safety filter")
    }

    pub(super) fn fail_notice_text(target: &DisplayName, why: &str) -> String {
        if Self::reply_blocked(why) {
            return format!("[收發室] {target} 收到信了，但它的回覆被內容過濾擋下，沒有回到你這裡。可以請它再回一次。");
        }
        if why == ELEVATED_WHY {
            return format!("[收發室] 轉交給 {target} 沒有成功：{why}");
        }
        if fail_notice::quota_spent(why) {
            return format!("{}{target} 的{}，這封可能沒做完，再寄一次之前先看一下。", dev_prefix::OLD_HEAD, fail_notice::spent_text(why));
        }
        let said = fail_notice::plain_why(why);
        if why.contains(RECEIVED) {
            return format!("{}{said}", dev_prefix::OLD_HEAD);
        }
        let mid = if said.starts_with('。') { "" } else { "：" };
        format!("[收發室] 轉交給 {target} 失敗{mid}{said}")
    }

    pub async fn on_fail(&mut self, id: &str, reason: &str) {
        self.up_retry.forget(id);
        self.forget_rules_given(id);
        self.up_sync_file();
        self.exact_ids.remove(id);
        channel_turns::clear(&self.cfg.work_dir, id);
        self.channel_wait.remove(id);
        self.ack_wait.remove(id);
        self.reply_fail.remove(id);
        let Some(i) = self.idx(id) else { return };
        if self.pending[i].state == State::Done {
            return;
        }
        self.ledger_replied(&[id.to_string()]).await;
        let Some(i) = self.idx(id) else { return };
        let arrived = matches!(self.pending[i].state, State::Waiting | State::Notified);
        if self.replied_directly(id) || (arrived && self.sent_to_sender(&self.pending[i])) {
            self.log.line(&format!("forward failure notice not sent id={id}: {} already replied", self.pending[i].target));
            self.ack_ids(&[id.to_string()]).await;
            self.remove(id);
            return;
        }
        self.pending[i].state = State::Done;
        let (o, target, from_agent) = (Origin::of(&self.pending[i]), self.pending[i].target.clone(), self.pending[i].from_agent.clone());
        let target_id = self.pending[i].target_id.clone();
        if let Some(to) = target_id.as_ref() {
            self.up_retry.note_fail(to);
        }
        self.log.line(&format!("forward failed id={id}: {reason}"));
        if self.pending[i].room.is_some() {
            self.room_forward_failed(id, "room", false, false, reason).await;
            self.remove(id);
            return;
        }
        let shown = DisplayName::new(&target);
        self.count_forward_fail("mail", id, &shown);
        if Self::is_system_notice(&from_agent) {
            self.log.line(&format!("forward failure notice to mailbox sender {}/{} not sent id={id}", o.from_node, from_agent));
        } else if self.bounce_notices.contains(id) {
            self.log.line(&format!("forward failure notice not sent id={id}: the failed mail is itself a notice"));
        } else {
            let why = if reason.is_empty() { "原因不明" } else { reason };
            self.send_back_kept(&o, &Self::fail_notice_text(&shown, why), target_id.as_ref(), None).await;
        }
        self.ack_ids(&[id.to_string()]).await;
        self.remove(id);
    }

    /// 對不上任何來信的回覆：該視窗 24 小時內有最近一次交辦它的寄件人，就轉給他；沒有才丟棄
    pub(super) async fn forward_unmatched(&mut self, from: &str, text: &str, expects: Option<bool>) {
        // 名單上同名好幾位時不知道是哪一位在回，不能拿排第一那位的最近交辦者
        let at = self.partners_at(None, from);
        let lr = match at.as_slice() {
            [one] => self.last_requester.get(one).cloned(),
            _ => None,
        };
        let keep = self.cfg.late_keep_ms;
        let Some(lr) = lr.filter(|l| self.now.saturating_sub(l.t) <= keep) else {
            let why = if at.len() > 1 { format!("{} windows share this name, requester unknown", at.len()) } else { format!("no pending mail and no requester within {}h", keep / 3_600_000) };
            self.log.line(&format!("unmatched reply from {from} ({} chars) dropped: {why}", text.chars().count()));
            return;
        };
        let o = Origin { id: lr.mail_id.clone(), from_node: lr.from_node.clone(), from_agent: lr.from_agent.clone() };
        let (sent, (i, part)) = self.send_reply_parts(from, &o, &format!("（收發室：這則回覆對不上特定來信，依最近一次交辦轉給你）\n{text}"), expects).await;
        let ok = matches!(sent, outbox::ReplyOutcome::Sent);
        if matches!(sent, outbox::ReplyOutcome::Failed) {
            self.tell_reply_failed(from, &o, &part, i);
        }
        if ok {
            self.corr_note(self.partner_seen(from).as_ref(), Dir::Replied, from, &Self::node_agent(&o.from_node, &o.from_agent), &o.id, text, &[]);
        }
        self.log.line(&format!("unmatched reply from {from} ({} chars) -> last requester {}/{} reply_to={} sent={ok}", text.chars().count(), lr.from_node, lr.from_agent, lr.mail_id));
    }
}
