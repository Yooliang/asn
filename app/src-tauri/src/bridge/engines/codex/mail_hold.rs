use super::Inner;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

static HELD: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
const LOOK_MS: u64 = 500;

pub(super) type Letter = (String, String, String);

pub(crate) fn set(thread: &str, hold: bool) {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    if hold {
        held.insert(thread.to_string());
    } else {
        held.remove(thread);
    }
}

pub(super) fn is_held(thread: &str) -> bool {
    HELD.lock().unwrap_or_else(|e| e.into_inner()).contains(thread)
}

impl Inner {
    fn still_held(&self, to: &str) -> bool {
        self.by_name.lock().unwrap().get(to).is_some_and(|w| is_held(&w.thread_id))
    }

    pub(super) fn park(self: &Arc<Self>, letter: Letter) {
        self.ctx.log(format!("codex 換班中，信先留著 id={} -> {}", letter.0, letter.1));
        let first = {
            let mut parked = self.parked.lock().unwrap();
            parked.push(letter);
            parked.len() == 1
        };
        if !first {
            return;
        }
        let me = self.clone();
        crate::rt::spawn(async move {
            while me.parked.lock().unwrap().iter().any(|(_, to, _)| me.still_held(to)) {
                tokio::time::sleep(Duration::from_millis(LOOK_MS)).await;
            }
            me.list().await;
            let letters = std::mem::take(&mut *me.parked.lock().unwrap());
            for (id, to, text) in letters {
                me.hand_in(id, to, text).await;
            }
        });
    }
}
