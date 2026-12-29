use crate::bell::{BellKind, Ring};
use crate::link_run::Rings;
use serde_json::Value;

pub(crate) fn news_in(body: &Value) -> Option<(bool, bool)> {
    if body["v"] != 1 || !body["cursor"].is_object() {
        return None;
    }
    let (mail, rooms) = (body["mail"].as_array()?, body["rooms"].as_array()?);
    let more = body["has_more"] == true;
    Some((!mail.is_empty() || more, !rooms.is_empty() || more))
}

impl Rings {
    pub(crate) fn mail_from(&self, action: &str, got: &Result<Value, String>) {
        if action != "resume" {
            return;
        }
        let Some((mail, rooms)) = got.as_ref().ok().and_then(news_in) else {
            self.polls.mail_known(false);
            return;
        };
        if mail {
            self.ring(Ring::Bell(BellKind::Scoped("mail".into())));
        }
        if rooms {
            self.ring(Ring::Bell(BellKind::Scoped("room".into())));
        }
        self.polls.mail_known(self.has_ears() && !mail && !rooms);
    }
}
