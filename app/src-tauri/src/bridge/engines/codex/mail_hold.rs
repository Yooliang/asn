use super::Inner;
use crate::key_tables::ThreadIdSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

static HELD: Mutex<Vec<String>> = Mutex::new(vec![]);
const LOOK_MS: u64 = 500;

pub(super) struct Letter {
    pub thread: String,
    pub id: String,
    pub to: String,
    pub text: String,
}

pub(crate) fn set(thread: &str, hold: bool) {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    held.retain(|t| t != thread);
    if hold {
        held.push(thread.to_string());
    }
}

pub(super) fn is_held(thread: &str) -> bool {
    HELD.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|t| t == thread)
}

pub(super) fn being_replaced(open: &ThreadIdSet) -> Vec<String> {
    HELD.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|t| !open.contains(*t)).cloned().collect()
}

impl Inner {
    fn waiting_for(&self, thread: &str) -> bool {
        self.parked.lock().unwrap().iter().any(|l| l.thread == thread)
    }

    pub(super) fn must_park(&self, thread: &str) -> bool {
        is_held(thread) || self.waiting_for(thread)
    }

    pub(super) fn park(self: &Arc<Self>, letter: Letter) {
        let told = format!("codex: handing over, mail held id={} -> {}", letter.id, letter.to);
        let thread = letter.thread.clone();
        let first = !self.waiting_for(&thread);
        self.parked.lock().unwrap().push(letter);
        self.ctx.log(told);
        if !first {
            return;
        }
        let me = self.clone();
        crate::rt::spawn(async move {
            while is_held(&thread) {
                tokio::time::sleep(Duration::from_millis(LOOK_MS)).await;
            }
            me.list().await;
            let letters: Vec<Letter> = me.parked.lock().unwrap().extract_if(.., |l| l.thread == thread).collect();
            for l in letters {
                let id = l.id.clone();
                let back = match me.queue_tx.lock().unwrap().as_ref() {
                    Some(tx) => tx.send(l).is_ok(),
                    None => false,
                };
                if !back {
                    me.ctx.log(format!("codex: engine stopped after the handover, mail not taken, will be taken on next start id={id}"));
                }
            }
        });
    }
}
