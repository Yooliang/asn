use super::Inner;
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

impl Inner {
    pub(super) fn park(self: &Arc<Self>, letter: Letter) {
        self.ctx.log(format!("codex 換班中，信先留著 id={} -> {}", letter.id, letter.to));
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
            while me.parked.lock().unwrap().iter().any(|l| is_held(&l.thread)) {
                tokio::time::sleep(Duration::from_millis(LOOK_MS)).await;
            }
            me.list().await;
            let letters = std::mem::take(&mut *me.parked.lock().unwrap());
            for l in letters {
                let back = match me.queue_tx.lock().unwrap().as_ref() {
                    Some(tx) => tx.send((l.id.clone(), l.to, l.text)).is_ok(),
                    None => false,
                };
                if !back {
                    me.ctx.log(format!("codex 換班後引擎已停，信沒有收下，下次啟動再收 id={}", l.id));
                }
            }
        });
    }
}
