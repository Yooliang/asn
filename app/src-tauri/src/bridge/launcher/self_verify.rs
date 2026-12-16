use super::*;

pub(super) const REOPEN_LINE: &str = "[自驗 #3816] 關掉第一個再開同名（應開得起來） 過";

struct Held {
    lower: String,
    launched: Option<String>,
}

#[derive(Default)]
pub(super) struct Reopen(Mutex<Option<Held>>);

fn parts(req: &Value) -> (String, String) {
    let s = |k: &str| req.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    (s("name").to_lowercase(), s("id"))
}

impl Reopen {
    pub(super) fn blocked(&self, req: &Value) {
        *self.0.lock().unwrap() = Some(Held { lower: parts(req).0, launched: None });
    }

    pub(super) fn spawned(&self, req: &Value) {
        let (lower, id) = parts(req);
        if let Some(held) = self.0.lock().unwrap().as_mut().filter(|h| h.lower == lower) {
            held.launched = Some(id);
        }
    }

    fn opened(&self, req: &Value) -> bool {
        let (lower, id) = parts(req);
        let mut g = self.0.lock().unwrap();
        if g.as_ref().is_some_and(|h| h.lower == lower && h.launched.as_deref() == Some(id.as_str())) {
            *g = None;
            return true;
        }
        false
    }
}

impl Launcher {
    pub(super) fn note_reopened(&self, req: &Value) {
        if self.reopen.opened(req) {
            self.log.line(REOPEN_LINE);
        }
    }

    #[cfg(test)]
    pub(crate) fn hold_same_name_for_test(&self, req: &Value) {
        self.reopen.blocked(req);
    }

    #[cfg(test)]
    pub(crate) fn held_for_test(&self) -> bool {
        self.reopen.0.lock().unwrap().is_some()
    }
}
