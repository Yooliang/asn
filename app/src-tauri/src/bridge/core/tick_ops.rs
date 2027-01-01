//! Core：視窗剛開好、逾時處理、每輪的 tick 與收尾。
use super::*;

impl Core {
    pub async fn on_launched(&mut self, ev: Launched, now: u64) {
        self.now = now;
        if let Some(e) = self.engines.clone() {
            e.refresh_one("pi").await;
            if crate::launch::codex_open::desk::manage_on() {
                e.refresh_one(crate::bridge::engines::codex::ENGINE_ID).await;
            }
        }
        self.refresh_roster(now).await;
        self.note_launched_id(&ev);
        if let Some(body) = ev.first_message.clone() {
            self.keep_first_line(&ev, &body);
            let m = Mail { id: ev.id, from_node: ev.requested_by, from_agent: None, to_agent: Some(ev.partner_id.unwrap_or(ev.name)), body, trust: "owner".into(), expects_reply: None, attachments: vec![], ..Default::default() };
            self.handle_mail(m).await;
        }
    }

    pub(super) async fn nudge_window(&mut self, id: &str) {
        let Some(i) = self.idx(id) else { return };
        let p = self.pending[i].clone();
        if p.replied || self.replied_directly(id) || self.sent_to_sender(&p) {
            self.pending[i].nudged = true;
            return;
        }
        let idle = self.window(p.target_id.as_ref()).is_some_and(|a| a.status.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("idle")));
        if !idle {
            return;
        }
        self.ledger_replied(&[id.to_string()]).await;
        let Some(i) = self.idx(id) else { return };
        if self.replied_directly(id) {
            self.pending[i].nudged = true;
            return;
        }
        self.pending[i].nudged = true;
        let who = if p.sender_desc.is_empty() { Some(mail::clean_label(&p.from_agent)).filter(|n| !n.is_empty()).unwrap_or_else(|| "對方".to_string()) } else { p.sender_desc.clone() };
        let to = if crate::relay::is_person_alias(&p.from_agent) { p.from_agent.to_string() } else { Self::node_agent(&mail::head_name(&p.from_node), &mail::head_name(&p.from_agent)) };
        let plugin = self.window_has_plugin(p.target_id.as_ref());
        let how = match (self.seat_of(id).await, plugin) {
            (Some(seat), true) => mail::reply_room_how(&seat.room, id),
            (Some(seat), false) => mail::reply_room_cmd(&seat.room, id),
            (None, true) => format!("asn_send（to={to}、reply_to={id}）或 {}", mail::reply_cmd(&to, id)),
            (None, false) => mail::reply_cmd(&to, id),
        };
        let text = format!("（收發室提醒）你還沒回覆 {who} 的信 {id}，若已處理完請用 {how} 寄回結果");
        self.tell_window(p.target_id.as_ref(), &text);
        self.log.line(&format!("nudged window {} for id={id}", p.target));
        self.persist();
    }

    pub(super) async fn settle_timeout(&mut self, id: &str) {
        self.ledger_replied(&[id.to_string()]).await;
        let Some(i) = self.idx(id) else { return };
        let now = self.now;
        if self.pending[i].replied {
            self.remove(id);
            return;
        }
        let p = self.pending[i].clone();
        if self.replied_directly(id) {
            self.remove(id);
            self.corr_note(p.target_id.as_ref(), Dir::Direct, &p.target, &Self::node_agent(&p.from_node, &p.from_agent), id, DIRECT_NOTE, &[]);
            self.log.line(&format!("reply wait over id={id}: {} replied directly (asn send --reply-to)", p.target));
            return;
        }
        if self.sent_to_sender(&p) {
            self.remove(id);
            self.corr_note(p.target_id.as_ref(), Dir::Direct, &p.target, &Self::node_agent(&p.from_node, &p.from_agent), id, DIRECT_NOTE, &[]);
            self.log.line(&format!("reply wait over id={id}: {} sent mail to {}/{} after forward", p.target, p.from_node, p.from_agent));
            return;
        }
        self.pending[i].state = State::Notified;
        self.pending[i].notified_at = Some(now);
        self.persist();
        self.evict_notified();
        self.log.line(&format!("reply wait over id={id} -> {}: no notice to sender (read status shows)", p.target));
    }

    fn keep_room_late(&mut self, id: &str) {
        let Some(i) = self.idx(id) else { return };
        if self.pending[i].replied {
            self.remove(id);
            return;
        }
        self.pending[i].state = State::Notified;
        self.pending[i].notified_at = Some(self.now);
        self.persist();
        self.evict_notified();
        self.log.line(&format!("room reply wait over id={id} -> {}: a later answer still goes to that room", self.pending.iter().find(|p| p.id == id).map(|p| p.target.as_str()).unwrap_or("")));
    }

    pub(super) fn evict_notified(&mut self) {
        let mut list: Vec<(String, (bool, u64))> = self.pending.iter().filter(|p| p.state == State::Notified).map(|p| (p.id.clone(), (p.room.is_none(), p.notified_at.unwrap_or(0)))).collect();
        list.sort_by_key(|x| x.1);
        let over = list.len().saturating_sub(self.cfg.late_max);
        for (id, _) in list.into_iter().take(over) {
            self.remove(&id);
            self.log.line(&format!("late-reply slot evicted id={id} (over {})", self.cfg.late_max));
        }
    }

    /// 定時檢查（每 tick_ms 一次）：轉交逾時、等回覆逾時、遲到回覆保留期
    pub async fn tick(&mut self, now: u64) {
        self.now = now;
        if let Some(e) = &self.engines {
            e.poll();
        }
        self.keyless_tick();
        self.ledger.tick_at = std::time::Instant::now();
        self.respond_tick().await;
        self.prune_inflight();
        self.roster_retry_tick(now).await;
        self.partner_retry_tick(now).await;
        self.release_held(now).await;
        self.local_mail_tick(now).await;
        self.quota_tick(now).await;
        self.respond_pause_tick(now).await;
        self.flush_owner_receipts(now).await;
        self.wait_notice_tick(now).await;
        self.rotate_tick(now).await;
        self.login_notice_tick(now).await;
        self.stuck_prompt_tick(now).await;
        self.auto_continue_tick(now).await;
        self.account_security_tick(now).await;
        self.mux_notice_tick(now).await;
        self.crash_notice_tick(now).await;
        self.mux_resume_notice_tick(now).await;
        self.compact_handoff_tick().await;
        if let (None, Some(ops)) = (&self.cfg.respond, self.partner_ops.clone()) {
            ops.pi_queue_tick(now).await;
        }
        self.usage_tick(now);
        self.mux_blind_tick(now).await;
        self.no_plugin_notice_tick(now).await;
        self.archive_tick(now).await;
        self.ack_retry_tick(now).await;
        self.background_left_tick().await;
        self.ledger_tick().await;
        self.settle_submits().await;
        self.upstream_retry_tick(now).await;
        self.outbox_bad_notice_tick(now).await;
        self.sys_alert_tick(now).await;
        self.outbox_tick(now).await;
        self.room_outbox_tick(now).await;
        self.selftest_tick(now).await;
        if self.hold_sent.is_some_and(|h| h != self.inbox_hold_until() || self.hold_cap_due()) && now.saturating_sub(self.hold_try_at) >= self.cfg.watch_gap_ms {
            self.hold_try_at = now;
            self.refresh_roster(now).await;
        }
        // 自動回信：自己視窗的忙碌／閒置變了就立刻重報名單（防抖間隔同本機視窗監看）
        if self.cfg.respond.is_some() && self.respond_status() != self.respond_sent && now.saturating_sub(self.roster_at) >= self.cfg.watch_gap_ms {
            self.refresh_roster(now).await;
        }
        // 這一輪一直沒結束（模型卡住）：等到轉交逾時就當它結束，後面的信才不會永遠等；卡住的那封照原本的逾時流程通知
        if self.fwd_turn_open.is_some_and(|t| now.saturating_sub(t) > self.cfg.forward_timeout_ms) {
            self.end_fwd_turn("timeout");
        }
        let ids: Vec<String> = self.pending.iter().map(|p| p.id.clone()).collect();
        for id in ids {
            let Some(i) = self.idx(&id) else { continue };
            let p = self.pending[i].clone();
            if p.state == State::Forwarding && self.engines.as_ref().is_some_and(|e| e.holding(&id)) {
                self.pending[i].t0 = now;
                continue;
            }
            if p.state == State::Forwarding && now.saturating_sub(p.t0) > self.cfg.forward_timeout_ms {
                if self.probe_id.as_deref() == Some(id.as_str()) {
                    if self.quota_probe_miss("probe unanswered") {
                    } else {
                        self.quota_hold_forwarding();
                        self.persist();
                        continue;
                    }
                }
                let unsent = self.never_left(&p);
                self.pending[i].state = State::Done;
                self.parser.forget(&id);
                self.fwd_text.remove(&id);
                self.write_inflight();
                if p.room.is_some() {
                    self.log.line(&format!("room forward timeout id={id} -> {}", p.target));
                    if self.room_forward_failed(&id, "room-timeout", true, unsent, "").await {
                        self.remove(&id);
                    } else {
                        self.hand_again(&p);
                    }
                    continue;
                }
                self.ledger_replied(&[id.clone()]).await;
                if self.answered_anyway(&p) {
                    self.log.line(&format!("forward unconfirmed but {} already replied id={id}: no timeout notice", p.target));
                    self.ack_ids(&[id.clone()]).await;
                    self.remove(&id);
                    continue;
                }
                crate::login_watch::record_forward_timeout(now as i64);
                self.count_forward_fail("mail-timeout", &id, &DisplayName::new(&p.target));
                if Self::is_system_notice(&p.from_agent) {
                    self.log.line(&format!("forward timeout notice to mailbox sender not sent id={id}"));
                } else if self.bounce_notices.contains(&id) {
                    self.log.line(&format!("forward timeout notice not sent id={id}: the failed mail is itself a notice"));
                } else {
                    let text = format!("轉交給 {} {}（收發室沒有完成轉交）", p.target, crate::err_code::TIMED_OUT);
                    if !self.tell_timeout(&p, &text, unsent).await {
                        self.hand_again(&p);
                        continue;
                    }
                }
                self.ack_ids(&[id.clone()]).await;
                self.remove(&id);
            } else if p.state == State::Waiting && now.saturating_sub(p.t) > self.cfg.reply_timeout_ms {
                if p.room.is_some() {
                    self.keep_room_late(&id);
                } else {
                    self.settle_timeout(&id).await;
                }
            } else if p.state == State::Waiting && !p.nudged && !p.no_reply && p.room.is_none() && now.saturating_sub(p.t) > self.cfg.nudge_ms && !self.defers_ack(p.target_id.as_ref()) && !self.is_respond(p.target_id.as_ref()) {
                self.nudge_window(&id).await;
            } else if p.state == State::Notified && now.saturating_sub(p.notified_at.unwrap_or(now)) > self.cfg.late_keep_ms && !(p.redo.is_some() && (self.respond_pause.is_some() || self.respond_left.contains(&p.id))) {
                self.remove(&id);
                self.log.line(&format!("late-reply slot expired id={id}"));
            }
        }
        let keep = self.cfg.late_keep_ms;
        self.last_requester.retain(|_, r| now.saturating_sub(r.t) <= keep);
        self.persist();
        self.prune_marks();
    }

    /// 結束前：把對應表存好
    pub fn flush(&mut self) {
        self.persist();
    }
}
