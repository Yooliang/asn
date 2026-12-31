use super::*;
use crate::bridge::local_mail::LocalMail;
use crate::letter_post::Way;

fn id_of(letter: &Value) -> String {
    letter["id"].as_str().unwrap_or_default().to_string()
}

impl Core {
    pub(in crate::bridge) fn local_mail(&self) -> Arc<LocalMail> {
        self.local_mail.clone()
    }

    pub(super) fn hears_by_itself(&self, at: Option<&PartnerId>, to: &str) -> bool {
        self.engine_of(at) == "claude" && crate::heartbeat::read_heartbeat(&self.cfg.work_dir, to).is_some_and(|h| crate::heartbeat::alive_fresh(&h, self.now, crate::heartbeat::stale_ms(), |p| (self.alive)(p)))
    }

    fn reads_own_box(&self, letter: &Value) -> bool {
        let to = letter["to_agent"].as_str().unwrap_or_default();
        let at = self.partner_at(to);
        self.hears_by_itself(at.as_ref(), to) || self.pulls_own_mail(at.as_ref()) || (at.is_none() && self.self_pull_registered(to))
    }

    pub(super) fn local_letters(&self) -> Vec<Value> {
        self.local_mail.letters().into_iter().filter(|letter| !self.reads_own_box(letter)).collect()
    }

    pub(super) async fn local_mail_tick(&mut self, now: u64) {
        for letter in self.local_mail.too_old(now) {
            self.log.line(&format!("local mail id={} not handed over for a day: dropped", id_of(&letter)));
        }
        if self.local_mail.again(now) {
            self.hand_local_mail(now).await;
        }
    }

    pub(in crate::bridge) async fn hand_local_mail(&mut self, now: u64) {
        self.now = now;
        self.local_mail.try_now(now);
        for letter in self.local_mail.letters() {
            if self.reads_own_box(&letter) && self.put_in_box(&letter).await {
                self.local_mail.take(&[id_of(&letter)]);
            }
        }
        let left = self.local_letters();
        if !left.is_empty() {
            self.pull_stock(left).await;
        }
    }

    async fn put_in_box(&self, letter: &Value) -> bool {
        let body = json!({ "to_node": self.cfg.node, "to_agent": letter["to_agent"], "from_agent": letter["from_agent"], "body": letter["body"], "expects_reply": false, "client_id": letter["id"] });
        let Err(e) = self.post_letter(Way::Old, body, None).await else { return true };
        let again = crate::relay::is_transient_api_err(&e);
        self.log.line(&format!("local mail id={} not put in the box of a window that reads by itself (again={again}): {e}", id_of(letter)));
        !again
    }
}
