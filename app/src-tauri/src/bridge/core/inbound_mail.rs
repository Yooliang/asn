use super::*;
use super::frame_text::Said;
use super::typed_mail::{Stage, Typed};

impl Core {
    pub async fn handle_mail(&mut self, m: Mail) {
        self.handle_mail_raw(m, None).await;
    }

    pub async fn handle_mail_raw(&mut self, mut m: Mail, raw: Option<Value>) -> Option<String> {
        self.settle_submits().await;
        if let Some(stage) = self.typed_book.stage(&m.id) {
            return self.settle_typed(&m, stage).await;
        }
        let by_id: Option<PartnerId> = m.to_agent.as_deref().filter(|t| t.parse::<PartnerId>().is_ok()).and_then(|t| self.partner_at(t)).or_else(|| m.to_agent.as_deref().and_then(|t| self.alias_only_partner(t))).or_else(|| self.meant_and_open(&m));
        if let Some(named) = self.window(by_id.as_ref()).map(|w| w.name.clone()) {
            m.to_agent = Some(named);
        }
        if let Some(to) = m.to_agent.clone() {
            if crate::relay::is_person_alias(&to) && !m.is_system_notice() {
                if self.hold_for_owner(&m, raw.clone()) {
                    self.log.line(&format!("id={} to={to} is the owner's person alias: kept in inbox for the owner, not acked", m.id));
                }
                return Some(to);
            }
            if self.relay.active_names().contains(&to) {
                if self.self_handled.insert(m.id.clone().into()) {
                    self.log.line(&format!("id={} to={to} is ASN's own window: bridge skips ({})", m.id, crate::relay::ui_seen_text(crate::heartbeat::now_ms(), self.relay.ui_inbox_at())));
                }
                return Some(to);
            }
            let at = by_id.clone().or_else(|| self.partner_at(&to));
            if self.hears_by_itself(at.as_ref(), &to) {
                if self.self_handled.insert(m.id.clone().into()) {
                    self.log.line(&format!("id={} to={to} window receives by itself (recv heartbeat): bridge skips", m.id));
                }
                return Some(to);
            }
            // 只能自己收信的視窗（本人接進收發室的）：信留在信箱等它自己收；寄件人說一次；太久沒收就退回
            if let Some(p) = at.as_ref().filter(|p| self.pulls_own_mail(Some(p))) {
                return self.hold_for_self_pull(&m, p).await;
            }
            // 剛接進來、名單還沒重讀：名單上沒有這個名字，但登記已經有效 → 馬上重讀名單，這封照「只能自己收信」留著，不退回「找不到」。
            // 名單上已有同名的活視窗時不走這條（既有的視窗優先，和名單那邊一致）
            if at.is_none() && self.self_pull_registered(&to) {
                self.log.line(&format!("id={} to={to}: just added as self-pull window, refreshing roster", m.id));
                self.refresh_roster(self.now).await;
                if let Some(p) = self.partner_at(&to).filter(|p| self.pulls_own_mail(Some(p))) {
                    return self.hold_for_self_pull(&m, &p).await;
                }
            }
        }
        let from_agent = m.from_agent.clone().unwrap_or_default();
        let mut note = String::new();
        let target = match m.to_agent.clone() {
            Some(t) => self.canonical_target(&m.id, &t),
            None => match self.unaddressed_window() {
                // 使用者指定了「沒指定收件人的信交給誰」而且那個視窗在線：照設定給它
                Some(w) => {
                    note = unaddressed_window_note(&w);
                    self.log.line(&format!("id={} has no to_agent: handed to configured window {w}", m.id));
                    w
                }
                // 否則交給本人（ASN 視窗）：信留在信箱不 ack，ASN 畫面收下才 ack。不再丟給隨便一個 session
                None => {
                    // 僅引擎模式（Aegis 主機沒有本人視窗）：引擎自己說明怎麼指定收件人，不留在信箱
                    if let Some(text) = self.engine_only_reply(|e| e.unaddressed_reply()) {
                        self.log.line(&format!("id={} has no to_agent: engine asked sender to specify", m.id));
                        if !m.is_system_notice() {
                            let o = Origin { id: m.id.clone(), from_node: m.from_node.clone(), from_agent: from_agent.clone() };
                            if !self.send_back(&o, &text, None, None).await {
                                return None; // 寄回失敗：留在信箱，下次補拉再來
                            }
                        }
                        self.ack_ids(&[m.id.clone()]).await;
                        return None;
                    }
                    self.hand_to_owner(&m, raw, &from_agent).await;
                    return None;
                }
            },
        };
        self.refresh_roster_if_stale(&target).await;
        let mut matched = self.partners_at(None, &target);
        let mut to = match &by_id {
            Some(id) => {
                if !matched.contains(id) {
                    matched = vec![id.clone()];
                }
                Some(id.clone())
            }
            None => matched.first().cloned(),
        };
        if to.is_none() && self.dup_held.contains_key(&m.id) {
            matched = self.claude_same_ids(&target);
            to = matched.first().cloned();
        }
        let always = { let eng = self.engine_of(to.as_ref()); self.engines.as_ref().is_some_and(|e| e.always_replies(&eng)) };
        let no_reply = (!wants_reply(m.expects_reply, &m.body) && (!always || self.talk_over(&m))) || m.is_system_notice();
        let mut p = Pending::new(&m.id, &m.from_node, &from_agent, &target, self.now, no_reply);
        p.sender_desc = mail::sender_line(&m).trim_start_matches("寄件人：").to_string();
        p.target_id = to.clone();
        p.letter = self.ledger_slip(&m.id);
        let offline = if to.is_none() { self.partners_meant(&m, &target) } else { Vec::new() };
        let returning = to.is_none() && self.awaiting_return(&offline);
        let closed = to.is_none() && !returning && self.owner_waits(&m, &offline) && (self.await_first.contains_key(&m.id) || !self.is_awaiting_partner(&target).await);
        let cut = to.is_none() && self.cut_waits(&m.id, &offline);
        if (returning || closed || cut) && self.hold_for_return(&offline, &m.id) {
            if returning || cut {
                self.tell_sender_waiting(&m, &offline).await;
            }
            return Some(target);
        }
        let Some(to) = to else {
            let names = if self.roster.is_empty() { "(無)".to_string() } else { self.roster.iter().map(|w| w.name.as_str()).collect::<Vec<_>>().join("、") };
            p.state = State::Done;
            if m.is_system_notice() {
                self.log.line(&format!("id={} target {target} not found; notice to mailbox sender not sent", m.id));
            } else {
                let awaiting = self.is_awaiting_partner(&target).await;
                let text = awaiting.then(|| crate::launch::awaiting::mail_reply_for(&target, self.headless_viewable())).or_else(|| self.engines.as_ref()?.down_reply(&target)).or_else(|| self.engine_only_reply(|e| e.unreachable_reply(&target))).or_else(|| self.owner_unreachable(&m, &offline, &target)).unwrap_or_else(|| format!("找不到名叫「{target}」的 session（目前可達：{names}）{}", self.unreachable_note(&offline)));
                self.send_back_kept(&Origin::of(&p), &text, None, None).await;
            }
            self.ack_ids(&[m.id.clone()]).await;
            return None;
        };
        let direct = self.claude_same_address(&to, &matched, by_id.is_some());
        if let Some(r) = self.dup_gate(&m, (&to, &matched), &Origin::of(&p), by_id.is_some(), direct.is_some()).await {
            return r;
        }
        let mut no_mod_notice = false;
        if let Some(cmd) = slash::parse(&m) {
            let po = self.partner_ops.clone();
            if let Some(done) = po.as_ref().and_then(|po| po.command_state(&m.id)) {
                // 已經在處理或做完了：不再執行；做完了但 ack 沒成功的，這裡補 ack
                if done {
                    self.ack_ids(&[m.id.clone()]).await;
                    return None;
                }
                return Some(target);
            }
            if let Some((po, sid)) = po.as_ref().and_then(|po| Some((po, po.codex_command_target(&to)?))) {
                if !self.take_letter(&m.id).await {
                    return Some(target);
                }
                self.log.line(&format!("id={} from={}/{} is a slash command /{} for {target}: handled for the codex window", m.id, m.from_node, from_agent, cmd.command));
                po.start_codex_command(CommandJob { mail_id: m.id.clone(), partner: to.clone(), window: target.clone(), command: cmd.command, args: cmd.args, from_node: m.from_node.clone(), from_agent: from_agent.clone(), sender: p.sender_desc.clone(), reply_from: self.cfg.mailbox_name.clone(), seat: self.letter_seat(&m.id) }, sid);
                return Some(target);
            }
            if let Some(po) = po.as_ref().filter(|po| po.worker_takes_commands(&to)) {
                if !self.take_letter(&m.id).await {
                    return Some(target);
                }
                self.log.line(&format!("id={} from={}/{} is a slash command /{} for {target}: handled for the background partner", m.id, m.from_node, from_agent, cmd.command));
                po.start_worker_command(CommandJob { mail_id: m.id.clone(), partner: to.clone(), window: target.clone(), command: cmd.command, args: cmd.args, from_node: m.from_node.clone(), from_agent: from_agent.clone(), sender: p.sender_desc.clone(), reply_from: self.cfg.mailbox_name.clone(), seat: self.letter_seat(&m.id) });
                return Some(target);
            }
            let sid = if self.engine_of(Some(&to)) == "claude" { po.as_ref().and_then(|po| po.command_target(&to)) } else { None };
            match (po, sid) {
                (Some(po), Some(sid)) => {
                    if !self.take_letter(&m.id).await {
                        return Some(target);
                    }
                    self.log.line(&format!("id={} from={}/{} is a slash command /{} for {target}: handed to the window's plugin", m.id, m.from_node, from_agent, cmd.command));
                    let sender = p.sender_desc.clone();
                    po.start_command(CommandJob { mail_id: m.id.clone(), partner: to.clone(), window: target.clone(), command: cmd.command, args: cmd.args, from_node: m.from_node.clone(), from_agent: from_agent.clone(), sender, reply_from: self.cfg.mailbox_name.clone(), seat: self.letter_seat(&m.id) }, sid);
                    return Some(target);
                }
                _ => no_mod_notice = true,
            }
        }
        // 視窗是系統管理員身分開的、收發室（一般權限）轉不進去：不交給 worker，直接回寄件人原因（走一般的轉交失敗通知，信 ack 掉）
        if self.via_worker(Some(&to)) && !self.is_respond(Some(&to)) && self.is_elevated(Some(&to)) {
            self.log.line(&format!("id={} to={target}: window is elevated (higher integrity than ASN), not handed to the worker", m.id));
            self.note_if_notice(&m.id, &m.body, m.is_system_notice());
            self.pending.push(p);
            self.on_fail(&m.id, ELEVATED_WHY).await;
            return None;
        }
        if self.quota_active(self.now) && self.via_worker(Some(&to)) && !self.probing && !self.is_respond(Some(&to)) {
            return if self.quota_hold_mail(p, &m, raw).await { None } else { Some(target) };
        }
        if self.respond_paused(Some(&to)) {
            if !no_reply {
                self.respond_tell(&Origin::of(&p)).await;
            }
            return Some(target);
        }
        if self.via_worker(Some(&to)) && !self.is_respond(Some(&to)) && self.fwd_busy(&format!("id={}", m.id)) {
            return Some(target);
        }
        if self.submit_must_wait(&m, &to) {
            return Some(target);
        }
        if !self.take_letter(&m.id).await {
            return Some(target);
        }
        let late = self.late_from.take().or_else(|| self.held_first.get(&m.id).copied());
        let await_at = self.await_first.remove(&m.id).map(|t| m.sent_ms.unwrap_or(t));
        let origin = Origin::of(&p);
        self.talk_heard(&m);
        self.note_delivered(&p);
        self.pending.push(p);
        let mut resend_note = "";
        if self.channel_back.remove(&m.id) {
            if channel_turns::resent(&self.cfg.work_dir, &m.id) {
                self.log.line(&format!("id={} channel mail unfinished after one resend: giving up", m.id));
                self.on_fail(&m.id, &crate::bridge::engines::acp_worker::half_done(&target, CHANNEL_GIVE_UP)).await;
                return None;
            }
            if channel_turns::started(&self.cfg.work_dir, &m.id) {
                resend_note = CHANNEL_RESEND_NOTE;
            }
            self.log.line(&format!("id={} channel mail resent after restart (started before: {})", m.id, !resend_note.is_empty()));
            channel_turns::clear_started(&self.cfg.work_dir, &m.id);
            if let Err(e) = channel_turns::mark_resent(&self.cfg.work_dir, &m.id) {
                self.log.line(&format!("id={} cannot record the resend: {e}", m.id));
            }
        }
        if !no_reply {
            self.last_requester.insert(to.clone(), LastReq { from_node: m.from_node.clone(), from_agent: from_agent.clone(), mail_id: m.id.clone(), t: self.now });
        }
        self.persist();
        let typed_body = attach::notes_for(&mail::escape_body(&m.body), &m.attachments, self.cfg.attach_cmd.as_deref());
        let pre_engine = if self.is_respond(Some(&to)) { "respond".to_string() } else { self.engine_of(Some(&to)) };
        if let Some(line) = self.status_nudge_note(&to, m.trust == "owner").await {
            note = if note.is_empty() { line.to_string() } else { format!("{note}\n{line}") };
        }
        let has_plugin = self.window_has_plugin(Some(&to));
        let section = self.tips_section(m.tips.as_ref(), &pre_engine, has_plugin);
        let body = match m.tips.as_ref().filter(|_| section.is_some()) {
            Some(tips) => attach::notes_for(&mail::escape_body(&self.tip_texts.shown_body(&m.body, tips)), &m.attachments, self.cfg.attach_cmd.as_deref()),
            None => typed_body.clone(),
        };
        let framed = self.reads_frame(Some(&to));
        let shown = framed.then(|| {
            let mut notes: Vec<String> = late.map(|t| mail::hold_late_line(t, self.held_auth.contains(&m.id))).into_iter().chain(await_at.map(mail::await_late_line)).collect();
            notes.extend([resend_note.to_string(), note.clone()]);
            self.mail_frame(&m, Said { id: &m.id, sender: mail::from_address(&m), to: Some(&to), engine: &pre_engine, plugin: has_plugin, tips: m.tips.as_ref(), notes })
        });
        let pre_body = shown.as_ref().map(|s| s.text.clone()).unwrap_or_else(|| format!("{}\n{}{}{}", mail_head(&m, &self.engine_label_of(Some(&to))), mail::insert_await_line(mail::preamble_tips(&m, &pre_engine, late, self.held_auth.contains(&m.id), has_plugin, section.as_deref()), await_at), if resend_note.is_empty() { String::new() } else { format!("{resend_note}\n") }, if note.is_empty() { String::new() } else { format!("{note}\n") }));
        let text = self.sealed(format!("{pre_body}{body}"), Some(&to));
        let typed_body = if framed { text.clone() } else { typed_body };
        let mut typed = false;
        let given = match self.owner_mail_into_window(&m, &to, &typed_body).await {
            Ok(given) => given,
            Err(why) => {
                self.log.line(&format!("id={} still in the input box of {target}, left in inbox: {why}", m.id));
                self.remove(&m.id);
                return Some(target);
            }
        };
        let delivered = match given {
            Typed::Sent => {
                typed = true;
                self.record_typed(&m.id, Stage::Sent);
                self.active.insert(to.clone(), self.now);
                self.log.line(&format!("id={} typed into {target}", m.id));
                Ok(())
            }
            Typed::Skipped(why) => {
                if !why.is_empty() {
                    self.log.line(&format!("id={} owner mail not typed: {why}", m.id));
                }
                if direct.is_some() {
                    self.log.line(&format!("id={} to={target}: another window has a name Claude treats as the same, sent to this window's messaging address", m.id));
                }
                self.deliver_followed(&m, &to, direct.as_deref().unwrap_or(&target), &text)
            }
            Typed::Unsure(why) => {
                self.log.line(&format!("id={} typed mail unconfirmed in {target}: {why}", m.id));
                self.record_typed(&m.id, Stage::Unsure);
                self.remove(&m.id);
                return if self.tell_typing_unsure(&origin, &target).await { None } else { Some(target) };
            }
        };
        match delivered {
            Ok(_) => {
                self.note_rules_given(Some(&to), shown);
                self.log.line(&format!("handed id={} from={}/{} to={target}", m.id, m.from_node, from_agent));
                self.note_if_notice(&m.id, &m.body, m.is_system_notice());
                if self.fwd_origin.len() >= 400 {
                    self.fwd_origin.clear();
                }
                self.fwd_origin.insert(m.id.clone().into(), origin.clone());
                if !typed && !self.is_respond(Some(&to)) && self.via_worker(Some(&to)) {
                    self.fwd_items.insert(m.id.clone().into(), HeldItem { mail: m.clone(), raw: raw.clone(), received_at: late.unwrap_or(self.now) });
                    self.rotate.short.note(&m.id, pre_body, body);
                }
                let names: Vec<String> = m.attachments.iter().map(|a| a.name.clone()).collect();
                self.corr_note(Some(&to), Dir::Received, &Self::node_agent(&m.from_node, &from_agent), &target, &m.id, &m.body, &names);
                if no_mod_notice && !self.is_respond(Some(&to)) {
                    self.send_back(&origin, NO_MOD_NOTICE, None, Some(false)).await;
                }
                if typed || self.is_respond(Some(&to)) {
                    self.on_sent(&m.id).await; // 交給自己的 worker＝已轉交：沿用既有的 ack／等回覆／逾時流程
                }
            }
            Err(e) => {
                self.remove(&m.id);
                self.log.line(&format!("cannot hand id={}: {e} (left in inbox)", m.id));
                if !m.is_system_notice() {
                    self.tell_worker_down(Some(&to), &origin).await;
                }
                return Some(target);
            }
        }
        None
    }

    fn hold_for_owner(&mut self, m: &Mail, raw: Option<Value>) -> bool {
        let raw = raw.unwrap_or_else(|| {
            json!({ "id": m.id, "from_node": m.from_node, "from_agent": m.from_agent, "to_agent": m.to_agent.clone().filter(|a| crate::relay::is_person_alias(a)), "body": m.body, "trust": m.trust, "expects_reply": m.expects_reply,
                "created_at": null })
        });
        self.relay.hold_unaddressed(raw) && self.unrouted.insert(m.id.clone())
    }

    pub(super) async fn hand_to_owner(&mut self, m: &Mail, raw: Option<Value>, from_agent: &str) {
        if !self.hold_for_owner(m, raw) {
            return;
        }
        let owner = self.relay.window_name();
        self.log.line(&format!("id={} has no to_agent: kept in inbox for the owner ({owner}), not acked", m.id));
        if wants_reply(m.expects_reply, &m.body) && !m.is_system_notice() {
            let p = Pending::new(&m.id, &m.from_node, from_agent, &owner, self.now, true);
            self.owner_receipts.push((self.now + OWNER_RECEIPT_GRACE_MS, Origin::of(&p)));
        }
    }

    /// 到期的「交給本人」說明：信已被本人收下就不寄；同一寄件人十分鐘內只寄一次。信本身不動（不 ack、不移除）
    pub(super) async fn flush_owner_receipts(&mut self, now: u64) {
        if self.owner_receipts.is_empty() {
            return;
        }
        let (due, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut self.owner_receipts).into_iter().partition(|(t, _)| *t <= now);
        self.owner_receipts = rest;
        let held = self.relay.unaddressed_ids();
        let owner = self.relay.window_name();
        for (_, o) in due {
            if !held.contains(&o.id) {
                continue; // 本人已收下
            }
            let key = o.sender();
            if self.owner_receipt_at.get(&key).is_some_and(|t| now.saturating_sub(*t) < OWNER_RECEIPT_GAP_MS) {
                continue;
            }
            self.owner_receipt_at.insert(key, now);
            self.send_back(&o, &unaddressed_receipt(&owner), None, Some(false)).await;
        }
        self.owner_receipt_at.retain(|_, t| now.saturating_sub(*t) < OWNER_RECEIPT_GAP_MS);
    }
}
