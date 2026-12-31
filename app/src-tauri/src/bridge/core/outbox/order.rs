use super::*;

const TRIED_JUST_NOW_MS: u64 = 60_000;
const OFFLINE_GAPS: u32 = 3;

impl OutboxItem {
    pub(super) fn to(&self) -> SenderKey {
        SenderKey::new(&self.to_node, &self.to_agent)
    }

    pub(super) fn gap(&self) -> u64 {
        retry_gap(if self.reached { self.attempts } else { self.attempts.min(OFFLINE_GAPS) })
    }

    fn tried_just_now(&self, now: u64) -> bool {
        now < self.next_at.saturating_sub(self.gap()) + TRIED_JUST_NOW_MS
    }

    pub(super) fn failed(&mut self, e: &str, now: u64) {
        self.reached = !crate::relay::never_sent(e);
        self.attempts += 1;
        self.next_at = now + self.gap();
    }
}

impl Outbox {
    pub(super) fn waits_for(&self, to: &SenderKey) -> bool {
        self.items.iter().any(|i| i.gave_up.is_none() && i.to() == *to)
    }

    pub(super) fn is_due(&self, it: &OutboxItem, now: u64) -> bool {
        it.next_at <= now || (it.reached && !it.tried_just_now(now) && self.wanted_behind(it, now))
    }

    fn wanted_behind(&self, it: &OutboxItem, now: u64) -> bool {
        let to = it.to();
        self.items.iter().skip_while(|i| i.client_id != it.client_id).skip(1).any(|i| i.gave_up.is_none() && i.reply_to != it.reply_to && i.next_at <= now && i.to() == to)
    }

    pub(super) fn sent_one(&mut self, now: u64) {
        for i in self.items.iter_mut().filter(|i| !i.reached && i.gave_up.is_none()) {
            i.next_at = i.next_at.min(now);
        }
    }

    pub(in crate::bridge::core) fn back_online(&mut self, now: u64) {
        for i in &mut self.items {
            i.next_at = i.next_at.min(now);
        }
    }
}

impl Core {
    pub(in crate::bridge::core) async fn send_back_kept(&mut self, o: &Origin, body: &str, from: Option<&PartnerId>, expects: Option<bool>) {
        let mut it = self.notice_item(o, body, from, expects);
        let behind = self.outbox.waits_for(&o.sender());
        if !behind {
            let Err(e) = self.send_notice(&it).await else { return };
            if !crate::relay::is_transient_api_err(&e) {
                return;
            }
            it.reached = !crate::relay::never_sent(&e);
        }
        self.outbox_store(it, behind).await;
    }

    pub(in crate::bridge::core) async fn tell_timeout(&mut self, p: &Pending, text: &str, unsent: bool) -> bool {
        let o = Origin::of(p);
        if unsent {
            let it = self.notice_item(&o, text, None, None);
            return !self.send_notice(&it).await.is_err_and(|e| crate::relay::is_transient_api_err(&e));
        }
        self.send_back_kept(&o, text, None, None).await;
        true
    }

    fn notice_item(&self, o: &Origin, body: &str, from: Option<&PartnerId>, expects: Option<bool>) -> OutboxItem {
        OutboxItem {
            client_id: crate::relay::new_client_id(),
            to_node: o.from_node.clone(),
            to_agent: o.from_agent.clone(),
            body: body.to_string(),
            reply_to: o.id.clone(),
            from_agent: self.sender_name(from),
            expects_reply: expects,
            first_failed_at: self.now,
            notice: true,
            behalf: from.cloned(),
            ..Default::default()
        }
    }

    pub(super) async fn send_notice(&self, it: &OutboxItem) -> Result<Value, String> {
        let o = Origin { id: it.reply_to.clone(), from_node: it.to_node.clone(), from_agent: it.to_agent.clone() };
        self.send_back_as(&o, &it.body, it.behalf.as_ref(), it.expects_reply, &it.client_id).await.map(|()| Value::Null)
    }
}
