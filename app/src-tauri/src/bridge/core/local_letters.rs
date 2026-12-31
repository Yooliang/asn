use super::*;
use crate::bridge::local_mail::LocalMail;
use crate::letter_post::Way;

impl Core {
    pub(in crate::bridge) fn local_mail(&self) -> Arc<LocalMail> {
        self.local_mail.clone()
    }

    pub(in crate::bridge) async fn hand_local_mail(&mut self, now: u64) {
        self.now = now;
        for letter in self.local_mail.letters() {
            let to = letter["to_agent"].as_str().and_then(|to| self.partner_at(to));
            if self.pulls_own_mail(to.as_ref()) {
                self.local_mail.take(&[letter["id"].as_str().unwrap_or_default().to_string()]);
                self.send_to_self_pull(&letter).await;
            }
        }
        let left = self.local_mail.letters();
        if !left.is_empty() {
            self.pull_stock(left).await;
        }
    }

    async fn send_to_self_pull(&self, letter: &Value) {
        let body = json!({ "to_node": self.cfg.node, "to_agent": letter["to_agent"], "from_agent": letter["from_agent"], "body": letter["body"], "expects_reply": false, "client_id": letter["id"] });
        if let Err(e) = self.post_letter(Way::Old, body, None).await {
            self.log.line(&format!("local mail id={} for a self-pull window not sent: {e}", letter["id"].as_str().unwrap_or_default()));
        }
    }
}
