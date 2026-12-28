//! Core：把結果寄回給寄件人。
use super::*;

impl Core {
    /// 測試用：直接寄一則給 node/agent（走和正式一樣的 send_back，含設備名前綴）
    #[cfg(test)]
    pub(in crate::bridge) async fn send_back_for_test(&self, node: &str, agent: &str, body: &str, from: Option<&PartnerId>) -> bool {
        let o = Origin { id: "00000000-0000-0000-0000-000000000009".into(), from_node: node.into(), from_agent: agent.into() };
        self.send_back(&o, body, from, None).await
    }

    /// 把結果寄回給寄件人。`from`＝代哪一位夥伴寄（信上的寄件人寫那一位現在的名字）；`None`＝收發室自己說話。
    /// 代誰寄一律給代號：名單上找不到那一位時，寄件人欄退回寫收發室自己的名字
    pub(super) async fn send_back(&self, o: &Origin, body: &str, from: Option<&PartnerId>, expects_reply: Option<bool>) -> bool {
        // 收發室自己說話：舊字頭先拿掉。先走後台 bridge_notice（寄件人「ASN 通知」，後台自己在第一行加設備名，這裡不加）；
        // 跨帳號（409）、舊後台（404）、原信過期（422 no_origin）退回舊寄法，舊寄法由橋自己在第一行加「<設備名>：」
        let on_behalf = from.is_some();
        let raw = dev_prefix::without_old_head(body, on_behalf);
        if notice_route::use_bridge_notice(!on_behalf, &o.id) {
            let (status, resp) = match self.relay.api_status("bridge_notice", notice_route::body(&o.id, raw)).await {
                Ok((s, v)) => (Some(s), v),
                Err(e) => {
                    self.log.line(&format!("bridge notice failed id={}: {e}", o.id));
                    (None, Value::Null)
                }
            };
            match notice_route::classify(status, &resp) {
                notice_route::NoticeOutcome::Sent => {
                    if let Some(r) = notice_route::skipped_reason(&resp) {
                        self.log.line(&format!("bridge notice not sent id={}: {r}", o.id));
                    }
                    return true;
                }
                notice_route::NoticeOutcome::Drop => {
                    if status.is_some() {
                        self.log.line(&format!("bridge notice failed id={} HTTP {}", o.id, status.unwrap_or(0)));
                    }
                    return false;
                }
                notice_route::NoticeOutcome::Fallback => {}
            }
        }
        let dev = if on_behalf { None } else { self.notice_device().await };
        let body = dev_prefix::with_notice_prefix(raw, on_behalf, dev.as_deref());
        self.send_back_legacy(o, &body, from, expects_reply).await
    }

    pub(super) async fn send_back_legacy(&self, o: &Origin, body: &str, from: Option<&PartnerId>, expects_reply: Option<bool>) -> bool {
        // 信上寫的寄件人：代寄的是那一位現在的名字（名單上沒有就用目錄記的顯示名），否則是收發室自己
        let sender = from.map(|id| self.shown_of(id)).filter(|n| !n.is_empty()).unwrap_or_else(|| self.cfg.mailbox_name.clone());
        let mut b = json!({ "to_node": o.from_node, "body": body, "reply_to": o.id, "from_agent": sender });
        if !o.from_agent.is_empty() {
            b["to_agent"] = json!(o.from_agent);
        }
        if let Some(e) = expects_reply {
            b["expects_reply"] = json!(e);
        }
        match self.relay.api("send", Some(b)).await {
            Ok(_) => true,
            Err(e) => {
                self.log.line(&format!("send back failed id={}: {e}", o.id));
                false
            }
        }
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
