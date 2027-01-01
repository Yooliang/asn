use super::*;
use crate::letter_post::Way;

impl Core {
    #[cfg(test)]
    pub(in crate::bridge) async fn send_back_for_test(&self, node: &str, agent: &str, body: &str, from: Option<&PartnerId>) -> bool {
        let o = Origin { id: "00000000-0000-0000-0000-000000000009".into(), from_node: node.into(), from_agent: agent.into() };
        self.send_back(&o, body, from, None).await
    }

    pub(super) async fn send_back(&self, o: &Origin, body: &str, from: Option<&PartnerId>, expects_reply: Option<bool>) -> bool {
        self.send_back_as(o, body, from, expects_reply, &crate::relay::new_client_id()).await.is_ok()
    }

    pub(super) async fn send_back_as(&self, o: &Origin, body: &str, from: Option<&PartnerId>, expects_reply: Option<bool>, client_id: &str) -> Result<(), String> {
        let on_behalf = from.is_some();
        let raw = dev_prefix::without_old_head(body, on_behalf);
        if !on_behalf {
            let mut waits = self.relay.send_backoff_ms().iter().filter(|_| o.id.is_empty());
            let answer = loop {
                let answer = self.relay.api_status("bridge_notice", notice_route::body(&o.id, (&o.from_node, &o.from_agent), raw)).await;
                match waits.next() {
                    Some(ms) if answer.as_ref().map_or(true, |(status, _)| matches!(status, 502..=504)) => tokio::time::sleep(std::time::Duration::from_millis(*ms)).await,
                    _ => break answer,
                }
            };
            let (status, resp) = match answer {
                Ok(answer) => answer,
                Err(e) => {
                    self.log.line(&format!("bridge notice failed id={}: {e}", o.id));
                    return Err(e);
                }
            };
            match notice_route::classify(Some(status), &resp) {
                notice_route::NoticeOutcome::Sent => {
                    if let Some(r) = notice_route::skipped_reason(&resp) {
                        self.log.line(&format!("bridge notice not sent id={}: {r}", o.id));
                    }
                    return Ok(());
                }
                notice_route::NoticeOutcome::Drop => {
                    self.log.line(&format!("bridge notice failed id={} HTTP {status}", o.id));
                    return Err(format!("bridge_notice HTTP {status}"));
                }
                notice_route::NoticeOutcome::Fallback => {}
            }
        }
        let dev = if on_behalf { None } else { self.notice_device().await };
        let mut b = json!({ "to_node": o.from_node, "body": dev_prefix::with_notice_prefix(raw, on_behalf, dev.as_deref()), "reply_to": o.id, "from_agent": self.sender_name(from), "client_id": client_id });
        if !o.from_agent.is_empty() {
            b["to_agent"] = json!(o.from_agent);
        }
        if let Some(e) = expects_reply {
            b["expects_reply"] = json!(e);
        }
        let way = match from {
            Some(_) => self.way_back(&o.id, (&o.from_node, &o.from_agent), &self.sender_name(from)).await,
            None => Way::Old,
        };
        self.post_letter(way, b, None).await.map(|_| ()).inspect_err(|e| self.log.line(&format!("send back failed id={}: {e}", o.id)))
    }

    pub(super) fn sender_name(&self, from: Option<&PartnerId>) -> String {
        from.map(|id| self.shown_of(id)).filter(|n| !n.is_empty()).unwrap_or_else(|| self.cfg.mailbox_name.clone())
    }

    pub(super) async fn ack_ids(&mut self, ids: &[String]) {
        if ids.is_empty() {
            return;
        }
        self.first_line_done(ids);
        let ids = &self.settle_letters(ids).await;
        if ids.is_empty() {
            return;
        }
        match self.relay.api("ack", Some(json!({ "ids": ids }))).await {
            Ok(_) => self.note_acked(ids),
            Err(e) => {
                self.log.line(&format!("ack failed: {e}"));
                self.note_ack_failed(ids);
            }
        }
    }
}
