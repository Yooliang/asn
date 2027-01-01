use super::*;
use super::reply_parts::reply_parts;

pub(super) const SOCKET_ADDRESS_PREFIX: &str = "uds:";

pub(super) fn head_of(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect()
}

pub(super) fn again(done: usize) -> String {
    match done {
        0 => "要重寄請再傳一次".to_string(),
        n => format!("這封太長，分成幾則寄：前 {n} 則已經寄到，不要重傳；從下面這段開頭起沒有寄到，只重傳這段以後的"),
    }
}

fn names(h: &SendHead, o: &Origin) -> bool {
    h.to_node.eq_ignore_ascii_case(&mail::head_name(&o.from_node)) && h.to_agent.as_ref().is_none_or(|a| *a == mail::head_name(&o.from_agent))
}

impl Core {
    pub(super) async fn send_new(&mut self, from: &str, h: &SendHead) {
        if h.body.is_empty() {
            self.tell_empty(from, h);
            return;
        }
        let to = Self::node_agent(&h.to_node, h.to_agent.as_deref().unwrap_or(""));
        let parts = reply_parts(&h.body);
        for (i, part) in parts.iter().enumerate() {
            let waits = h.reply.as_deref() == Some("yes") && i + 1 == parts.len();
            let mut b = json!({ "to_node": h.to_node, "body": part, "from_agent": from, "expects_reply": waits });
            if let Some(a) = &h.to_agent {
                b["to_agent"] = json!(a);
            }
            match self.post_letter(self.way_first(from), b, None).await {
                Ok(r) => {
                    let nid = r.get("id").and_then(Value::as_str).unwrap_or("?");
                    self.log.line(&format!("new mail from {from} -> {}/{} id={nid} sent=true reply={}", h.to_node, h.to_agent.clone().unwrap_or_default(), h.reply.clone().unwrap_or_default()));
                    self.corr_note(self.partner_seen(from).as_ref(), Dir::Replied, from, &to, nid, part, &[]);
                }
                Err(e) => {
                    self.log.line(&format!("new mail from {from} -> {} failed: {e}", h.to_node));
                    self.tell_window(self.partner_at(from).as_ref(), &format!("（收發室）你寄給 {to} 的信沒有寄出去（{}）。{}。（這是系統通知，不用回覆。）內文開頭：{}", room_post_reason(&e), again(i), head_of(part)));
                    return;
                }
            }
        }
    }

    pub(super) fn tell_empty(&mut self, from: &str, h: &SendHead) {
        let to = h.room.clone().unwrap_or_else(|| Self::node_agent(&h.to_node, h.to_agent.as_deref().unwrap_or("")));
        self.log.line(&format!("mail from {from} to {to} not sent: empty body"));
        self.tell_window(self.partner_at(from).as_ref(), &format!("（收發室）你寄給 {to} 的信沒有寄出去：只有第一行抬頭，沒有內文。內文寫在抬頭下面，再傳一次。（這是系統通知，不用回覆。）"));
    }

    pub(super) fn refuse_send(&mut self, from: &str, h: &SendHead) {
        self.log.line(&format!("new mail from {from} to {} refused: no reply=yes|no in [RELAY 寄信] head (not sent)", h.to_node));
        let head: String = h.body.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
        self.tell_window(self.partner_at(from).as_ref(), &format!("[收發室] 你傳給收發室的代寄信沒有寄出：第一行 [RELAY 寄信] to=… 少了 reply=yes 或 reply=no。等對方回信就寫 reply=yes、只是告知就寫 reply=no（回信 re=<id> 也一樣要寫），補上後請重傳一次。（這是系統通知，不用回覆。）內文開頭：{head}"));
    }

    pub(super) fn is_engine_window(&self, name: &str) -> bool {
        self.engines.as_ref().is_some_and(|e| e.windows().iter().any(|w| w.name == name))
    }

    pub(super) fn tell_reply_failed(&mut self, from: &str, o: &Origin, text: &str, done: usize) {
        let to = Self::node_agent(&mail::head_name(&o.from_node), &mail::head_name(&o.from_agent));
        let head = head_of(text);
        let place = self.letter_seat(&o.id).filter(|seat| self.relay.pairs_on() && seat.came_from((&o.from_node, &o.from_agent))).map_or_else(|| format!("to={to} re={}", o.id), |seat| format!("room={} re={}", seat.room, seat.seq));
        self.log.line(&format!("reply from {from} id={} not sent: told the window", o.id));
        self.tell_window(self.partner_at(from).as_ref(), &format!("[收發室] 你剛才的回信沒有寄出去（寄送失敗）：收件人 {to}，回的是信件 {}。{}，第一行寫 [RELAY 寄信] {place} reply=no（要等對方回信就寫 reply=yes）。（這是系統通知，不用回覆。）內文開頭：{head}", o.id, again(done)));
    }

    pub(super) async fn tell_room_reply_failed(&mut self, from: &str, id: &str, err: &str, left: (usize, &str)) {
        let why = room_post_reason(err);
        if !self.is_engine_window(from) {
            let label = match self.room_trig.get(id) {
                Some(t) if !t.name.is_empty() => format!("群組「{}」", t.name),
                _ => "某個群組".to_string(),
            };
            self.log.line(&format!("room reply from {from} id={id} not posted: told the window"));
            self.tell_window(self.partner_at(from).as_ref(), &format!("[收發室] 你在{label}的回信沒有送出去（{why}）。{}。（這是系統通知，不用回覆。）{}", again(left.0), if left.0 > 0 { format!("沒送出去的開頭：{}", head_of(left.1)) } else { String::new() }));
            return;
        }
        let Some(t) = self.room_trig.remove(id) else {
            self.log.line(&format!("room reply from {from} id={id} not posted: trigger unknown (or already told), only logged"));
            return;
        };
        let Some((node, agent)) = trigger_target(&t.from) else {
            self.log.line(&format!("room reply from {from} id={id} not posted: trigger is not an addressable node, only logged"));
            return;
        };
        let name = if t.name.is_empty() { "群組".to_string() } else { format!("群組「{}」", t.name) };
        // 沒有原信可掛（群組訊息不是信）：空編號會跳過 bridge_notice，走寄信那條，由收發室的信箱寄出，不含回信內文
        let o = Origin { id: String::new(), from_node: node, from_agent: agent };
        // 標成不用回信（同 --no-reply）：觸發者多半也是 AI 視窗，收到告知不該再回一輪
        let sent = self.send_back(&o, &format!("收發室：{from} 在{name}的回覆沒能貼進去（{why}）。要它再答請重新點名。這封不用回覆。"), None, Some(false)).await;
        self.log.line(&format!("room reply from {from} id={id} not posted: notified the trigger sent={sent}"));
    }

    /// 這個程序現在在名單上是哪位夥伴（Claude 視窗）
    pub(super) fn partner_of_pid(&self, pid: u32) -> Option<PartnerId> {
        self.roster.iter().find(|w| w.pid == pid && w.engine == "claude").and_then(|w| w.partner_id.clone())
    }

    /// 排著的通知送給那些程序現在對應的夥伴
    pub(super) fn flush_window_tells(&mut self) {
        for (pid, text) in std::mem::take(&mut self.window_tells) {
            self.tell_window_pid(pid, &text);
        }
    }

    pub(super) fn tell_window(&mut self, to: Option<&PartnerId>, text: &str) {
        self.told_window(to, text);
    }

    pub(super) fn told_window(&mut self, to: Option<&PartnerId>, text: &str) -> bool {
        let Some(to) = to else {
            self.log.line("notice not delivered: the window is not on the roster");
            return false;
        };
        let name = self.shown_of(to);
        if self.is_respond(Some(to)) {
            self.log.line(&format!("notice to {name} not delivered: it is the bridge's own auto-reply window"));
            return false;
        }
        let id = self.note_notice(to);
        let sent = self.deliver(&id, &name, text);
        if let Err(e) = &sent {
            self.log.line(&format!("cannot tell window {name}: {e}"));
        }
        sent.is_ok()
    }

    pub(super) fn tell_window_pid(&mut self, pid: u32, text: &str) {
        let Some(w) = self.roster.iter().find(|w| w.pid == pid && w.engine == "claude").cloned() else {
            self.log.line(&format!("notice to pid={pid} not delivered: the window is not on the roster"));
            return;
        };
        let twins = self.partners_at(None, &w.name).len().max(self.claude_same_ids(&w.name).len());
        if twins <= 1 {
            self.tell_window(w.partner_id.as_ref(), text);
            return;
        }
        let Some(to) = w.partner_id.clone() else {
            self.log.line(&format!("notice to pid={pid} not delivered: {twins} windows share the name {} and this one has no partner id yet", w.name));
            return;
        };
        let Some(address) = self.socket_address(pid, w.session_id.as_deref()) else {
            self.log.line(&format!("notice to pid={pid} not delivered: {twins} windows share the name {} and its session file has no messaging socket", w.name));
            self.tell_user(&format!("[ASN] 有 {twins} 個視窗都叫「{}」，收發室有一則系統提醒要給其中一個，但分不出是哪一個，所以沒有寄出。請把其中一個改成不同的名字", w.name));
            return;
        };
        let id = self.note_notice(&to);
        match self.deliver_at(&id, Some(&to), &address, text) {
            Ok(()) => self.log.line(&format!("notice to pid={pid} sent to that window alone: {twins} windows share the name {}", w.name)),
            Err(e) => self.log.line(&format!("cannot tell window {} pid={pid}: {e}", w.name)),
        }
    }

    pub(super) fn socket_address(&self, pid: u32, session_id: Option<&str>) -> Option<String> {
        roster::read_messaging_socket(&self.cfg.sessions_dir, pid, session_id).map(|s| format!("{SOCKET_ADDRESS_PREFIX}{s}"))
    }

    fn note_notice(&mut self, to: &PartnerId) -> String {
        let id = crate::rand_id::uuid_v4();
        let now = self.now;
        self.notice_ids.retain(|_, t| now.saturating_sub(*t) < NOTICE_TTL_MS);
        self.notice_windows.retain(|_, t| now.saturating_sub(*t) < NOTICE_TTL_MS);
        self.notice_ids.insert(id.clone().into(), now);
        self.notice_windows.insert(to.clone(), now);
        id
    }

    pub(super) async fn send_reply_parts(&mut self, from: &str, o: &Origin, text: &str, expects: Option<bool>) -> (outbox::ReplyOutcome, (usize, String)) {
        let mut outcome = outbox::ReplyOutcome::Sent;
        let (text, expects) = self.last_word(&o.id, text, expects);
        let parts = reply_parts(&text);
        let last = parts.len() - 1;
        for (i, part) in parts.into_iter().enumerate() {
            match self.send_reply(from, o, &part, if i == last { expects } else { Some(false) }).await {
                outbox::ReplyOutcome::Sent => {}
                outbox::ReplyOutcome::Stored => outcome = outbox::ReplyOutcome::Stored,
                outbox::ReplyOutcome::Failed => return (outbox::ReplyOutcome::Failed, (i, part)),
            }
        }
        (outcome, (0, String::new()))
    }

    async fn answer_told_only(&mut self, from: &str, id: &str, text: &str, expects: Option<bool>) {
        let quiet = self.cfg.respond.as_deref() == Some(from) || self.is_engine_window(from);
        let Some(o) = self.told_only.get(id).and_then(|(_, o, _)| o.clone()).filter(|_| !quiet) else {
            self.log.line(&format!("reply from {from} id={id} dropped: nobody asked for this answer"));
            return;
        };
        if let (outbox::ReplyOutcome::Failed, (i, part)) = self.send_reply_parts(from, &o, text, expects).await {
            self.tell_reply_failed(from, &o, &part, i);
        }
        self.log.line(&format!("reply from {from} -> {} id={id}: the mail asked for no reply, sent to its own sender", o.from_node));
    }

    fn own_mail(&self, who: Option<&PartnerId>, id: &str) -> Option<&Pending> {
        let who = who?;
        self.pending.iter().chain(self.past.iter().rev()).find(|p| p.id == id && p.target_id.as_ref() == Some(who))
    }

    fn sender_of(&self, who: Option<&PartnerId>, id: &str) -> Option<Origin> {
        if let Some((to, o, _)) = self.told_only.get(id) {
            return o.clone().filter(|_| who.is_none() || to.as_ref() == who);
        }
        self.own_mail(who, id).map(Origin::of).or_else(|| {
            let l = self.last_requester.get(who?).filter(|l| l.mail_id == id)?;
            Some(Origin { id: id.into(), from_node: l.from_node.clone(), from_agent: l.from_agent.clone() })
        })
    }

    async fn answer_closed(&mut self, from: &str, who: Option<&PartnerId>, id: &str, (to, text, expects): (Option<&SendHead>, &str, Option<bool>)) {
        if let Some(p) = self.own_mail(who, id).filter(|_| to.is_none()).cloned() {
            if let Some(r) = &p.room {
                if rooms::is_no_reply(text) {
                    self.log.line(&format!("room reply from {from} room={} #{} marked no-reply: not posted", r.id, r.seq));
                    return;
                }
                let ok = self.post_room_parts(from, id, (r, p.target_id.as_ref()), text).await;
                self.log.line(&format!("room reply from {from} -> room={} #{} posted={ok}: that mention was not waiting", r.id, r.seq));
                return;
            }
        }
        let engine = self.is_engine_window(from);
        let known = match to {
            Some(h) => Some(Origin { id: id.into(), from_node: h.to_node.clone(), from_agent: h.to_agent.clone().unwrap_or_default() }),
            None => self.sender_of(who, id),
        };
        let Some(o) = known else {
            self.log.line(&format!("reply from {from} id={id} not sent: that mail is not waiting and its sender is not known"));
            if !engine && who.is_some() {
                self.tell_window(who, &crate::i18n::text("zh-Hant", "bridge.reply_unknown_mail", &[("id", id), ("head", &head_of(text))]));
            }
            return;
        };
        let (outcome, (i, part)) = self.send_reply_parts(from, &o, text, expects).await;
        let sent = match outcome {
            outbox::ReplyOutcome::Sent => {
                self.corr_note(who, Dir::Replied, from, &Self::node_agent(&o.from_node, &o.from_agent), &o.id, text, &[]);
                "true"
            }
            outbox::ReplyOutcome::Stored => "queued",
            outbox::ReplyOutcome::Failed => {
                if !engine {
                    self.tell_reply_failed(from, &o, &part, i);
                }
                "false"
            }
        };
        if let Some(p) = self.pending.iter_mut().find(|p| p.id == id && who.is_some() && p.target_id.as_ref() == who) {
            p.replied = true;
            if let Err(e) = super::marks::answered_mark(&self.cfg.work_dir, id) {
                self.log.line(&format!("id={id} answered mark not written: {e}"));
            }
            self.persist();
        }
        self.log.line(&format!("reply from {from} -> {} id={id} sent={sent}: that mail was not waiting", o.from_node));
    }

    fn asked_partner(&self, id: &str) -> Option<PartnerId> {
        let mail = self.pending.iter().chain(self.past.iter().rev()).find(|p| p.id == id).and_then(|p| p.target_id.clone());
        mail.or_else(|| self.told_only.get(id).and_then(|(to, _, _)| to.clone()))
    }

    pub(super) async fn on_engine_reply(&mut self, from: &str, text: &str, mail_id: Option<String>) {
        let who = mail_id.as_deref().and_then(|id| self.asked_partner(id));
        let now = who.as_ref().map(|id| self.shown_of(id)).filter(|n| n != from && self.is_engine_window(n));
        if let Some(now) = &now {
            self.log.line(&format!("reply id={}: the window was {from} when the mail arrived, now {now}", mail_id.as_deref().unwrap_or("-")));
        }
        self.reply_from(who, now.as_deref().unwrap_or(from), text, mail_id).await;
    }

    pub async fn on_reply(&mut self, from: &str, text: &str, mail_id: Option<String>) {
        self.reply_from(None, from, text, mail_id).await;
    }

    async fn reply_from(&mut self, who: Option<PartnerId>, from: &str, text: &str, mail_id: Option<String>) {
        let mut text = text.to_string();
        let mut mail_id = mail_id;
        let mut expects: Option<bool> = None;
        let mut head = parse_send_head(&text);
        if head.as_ref().is_some_and(|h| h.room.is_some()) {
            head = self.room_head(from, head.unwrap_or_default(), mail_id.as_deref()).await;
            if head.is_none() {
                return;
            }
        }
        if let Some(h) = &head {
            if h.re.is_none() && mail_id.is_none() {
                if h.reply.is_some() {
                    self.send_new(from, h).await;
                } else {
                    self.refuse_send(from, h);
                }
                return;
            }
            if let Some(re) = &h.re {
                if h.reply.is_none() {
                    self.refuse_send(from, h);
                    return;
                }
                if h.body.is_empty() {
                    self.tell_empty(from, h);
                    return;
                }
                mail_id = Some(re.clone());
                text = h.body.clone();
                expects = Some(h.reply.as_deref() == Some("yes"));
            }
        }
        let (sid, body) = strip_reply_head(&text);
        if let Some(sid) = sid {
            text = body;
            if mail_id.is_none() {
                mail_id = Some(sid);
            }
        }
        let known = who.is_some();
        let replier = who.or_else(|| self.partner_seen(from));
        let same_name = self.partners_at(None, from).len();
        if same_name > 1 && !known {
            self.log.line(&format!("reply from {from}: {same_name} windows share this name, cannot tell which one replied: not matched to any mail (re={})", mail_id.as_deref().unwrap_or("-")));
        }
        let theirs = |p: &Pending| replier.is_some() && p.target_id == replier;
        let cands: Vec<usize> = (0..self.pending.len()).filter(|&i| theirs(&self.pending[i]) && self.pending[i].state != State::Forwarding).collect();
        let active: Vec<usize> = cands.iter().copied().filter(|&i| self.pending[i].state != State::Notified).collect();
        let by_id = mail_id.as_ref().and_then(|m| cands.iter().copied().find(|&i| &self.pending[i].id == m));
        if let Some(h) = head.as_ref().filter(|h| h.re.is_some() && self.cfg.respond.as_deref() != Some(from)) {
            let id = h.re.as_deref().unwrap_or_default();
            match self.sender_of(replier.as_ref(), id) {
                Some(o) if names(h, &o) => {}
                Some(_) => return self.send_new(from, h).await,
                None => return self.answer_closed(from, replier.as_ref(), id, (Some(h), &text, expects)).await,
            }
        }
        if let Some(id) = mail_id.as_deref().filter(|id| by_id.is_none() && (self.told_only.get(*id).is_some_and(|(to, _, _)| replier.is_none() || *to == replier) || self.notice_ids.contains_key(*id))) {
            self.answer_told_only(from, id, &text, expects).await;
            return;
        }
        if let Some(id) = mail_id.as_deref().filter(|_| by_id.is_none() && self.cfg.respond.as_deref() == Some(from)) {
            if replier.as_ref().and_then(|r| self.last_requester.get(r)).is_some_and(|l| l.mail_id == id) {
                self.forward_unmatched(from, &text, expects).await;
            } else {
                self.log.line(&format!("reply from {from} id={id} dropped: that mail is not waiting any more"));
            }
            return;
        }
        if let Some(id) = mail_id.as_deref().filter(|_| by_id.is_none()) {
            self.answer_closed(from, replier.as_ref(), id, (None, &text, expects)).await;
            return;
        }
        let pick = by_id
            .or_else(|| active.iter().copied().find(|&i| !self.pending[i].replied))
            .or_else(|| active.last().copied())
            .or_else(|| cands.iter().copied().find(|&i| self.pending[i].state == State::Notified && self.pending[i].room.is_none()));
        let Some(i) = pick else {
            let by_notice = self.fresh(mail_id.as_ref().and_then(|m| self.notice_ids.get(m))) || self.fresh(replier.as_ref().and_then(|id| self.notice_windows.get(id)));
            if by_notice {
                if let Some(m) = &mail_id {
                    self.notice_ids.remove(m);
                }
                if let Some(id) = &replier {
                    self.notice_windows.remove(id);
                }
                self.log.line(&format!("reply from {from} dropped: answer to a bridge notice (not forwarded)"));
                return;
            }
            self.forward_unmatched(from, &text, expects).await;
            return;
        };
        let late = self.pending[i].state == State::Notified;
        self.pending[i].replied = true;
        if let Err(e) = super::marks::answered_mark(&self.cfg.work_dir, &self.pending[i].id) {
            self.log.line(&format!("id={} answered mark not written: {e}", self.pending[i].id));
        }
        let (o, t0) = (Origin::of(&self.pending[i]), self.pending[i].t0);
        let (room, to) = (self.pending[i].room.clone(), self.pending[i].target_id.clone());
        if late {
            self.remove(&o.id);
        } else {
            self.persist();
        }
        if let Some(r) = room {
            if rooms::is_no_reply(&text) {
                self.log.line(&format!("room reply from {from} room={} #{} marked no-reply: not posted", r.id, r.seq));
                self.respond_done(&o.id);
                return;
            }
            let ok = self.post_room_parts(from, &o.id, (&r, to.as_ref()), &text).await;
            self.log.line(&format!("room reply from {from} -> room={} #{} posted={ok}", r.id, r.seq));
            self.respond_done(&o.id);
            return;
        }
        let body = text.clone();
        let deferred = self.ack_wait.contains_key(&o.id);
        if deferred && self.reply_fail.contains(&o.id) {
            self.log.line(&format!("reply from {from} id={} not sent: an earlier part failed (mail stays in inbox)", o.id));
            return;
        }
        let (outcome, left) = self.send_reply_parts(from, &o, &body, expects).await;
        let failed = matches!(outcome, outbox::ReplyOutcome::Failed);
        let ok: &str = match outcome { outbox::ReplyOutcome::Sent => "true", outbox::ReplyOutcome::Stored => "queued", outbox::ReplyOutcome::Failed => "false" };
        if deferred && failed {
            self.reply_fail.insert(o.id.clone().into());
        }
        match outcome {
            outbox::ReplyOutcome::Sent => self.corr_note(to.as_ref(), Dir::Replied, from, &Self::node_agent(&o.from_node, &o.from_agent), &o.id, &text, &[]),
            outbox::ReplyOutcome::Stored => {}
            outbox::ReplyOutcome::Failed => {
                if !deferred && !self.is_engine_window(from) {
                    self.tell_reply_failed(from, &o, &left.1, left.0);
                }
            }
        }
        self.log.line(&format!("{}reply from {from} -> {} id={} sent={ok} ({}ms total)", if late { "late " } else { "" }, o.from_node, o.id, self.now.saturating_sub(t0)));
        self.respond_done(&o.id);
    }
}
