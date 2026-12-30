use super::*;

impl Relay {
    pub(crate) fn note_roster_names(&self, names: Vec<String>) {
        *self.roster_names.lock().unwrap() = Some(names);
    }

    pub(crate) fn forget_roster_names(&self) {
        *self.roster_names.lock().unwrap() = None;
    }

    pub(crate) fn roster_names(&self) -> Option<Vec<String>> {
        self.roster_names.lock().unwrap().clone()
    }

    pub(crate) fn note_roster_kept(&self, kept: Option<bool>) {
        *self.roster_kept_at.lock().unwrap() = (kept == Some(true)).then(tokio::time::Instant::now);
    }

    pub(crate) fn roster_may_rest(&self) -> bool {
        let kept = self.roster_kept_at.lock().unwrap().is_some_and(|at| at.elapsed() < crate::poll_pace::RESUME_EVERY * 2);
        kept && self.link.polls.watch().is_slow() && self.presence_live_wait().is_some()
    }

    pub(crate) fn resume_asking(&self, action: &str, body: Option<Value>) -> Option<Value> {
        let (Some(mut b), "resume") = (body.clone(), action) else { return body };
        if let Some(names) = self.roster_names().filter(|_| self.presence_live_wait().is_some()) {
            b["roster_names"] = json!(names);
        }
        let ride = self.bridge_on.load(Ordering::Relaxed);
        if let (true, Some(o)) = (ride, b.as_object_mut()) {
            o.remove("only_marks");
            if let Some(c) = o.get_mut("cursor").and_then(Value::as_object_mut) {
                c.insert("mail".into(), Value::Null);
            }
        }
        self.mail_riding.store(ride, Ordering::Relaxed);
        let mine: Vec<String> = self.active_names().into_iter().filter(|n| !n.is_empty() && !n.contains(',')).collect();
        if !mine.is_empty() {
            b["exclude"] = json!(mine.join(","));
        }
        let ask = self.presence_live_wait().and_then(|_| self.presence_ask(env!("CARGO_PKG_VERSION")));
        if let Some(ask) = &ask {
            b["presence"] = ask.body.clone();
        }
        *self.presence_riding.lock().unwrap() = ask;
        Some(b)
    }

    pub(crate) fn resume_heard(&self, action: &str, got: &Result<Value, String>) {
        if action != "resume" {
            return;
        }
        self.note_roster_kept(got.as_ref().ok().and_then(|v| v.get("roster_kept")).and_then(Value::as_bool));
        if self.mail_riding.swap(false, Ordering::Relaxed) {
            self.link.mail_from(action, got);
        } else {
            self.link.polls.mail_known(false);
        }
        let Some(ask) = self.presence_riding.lock().unwrap().take() else { return };
        let Some(answer) = got.as_ref().ok().and_then(|v| v.get("presence")).filter(|p| p.is_object() && p.get("error").is_none()) else { return };
        self.presence_answered(&ask, Ok(answer.clone()));
        *self.presence_covered_at.lock().unwrap() = Some(tokio::time::Instant::now());
        if self.remote_asked() {
            self.presence_wake.notify_one();
        }
    }

    pub(super) fn presence_covered_after(&self, at: tokio::time::Instant) -> Option<tokio::time::Instant> {
        self.presence_covered_at.lock().unwrap().filter(|c| *c > at)
    }
}
