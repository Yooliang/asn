use super::*;
use crate::presence_pace::States;
use std::sync::atomic::AtomicU8;
use tokio::sync::watch;

const READY_NEVER: u8 = 0;
const READY_YES: u8 = 1;
const READY_OWES_FALSE: u8 = 2;

pub(super) struct Link {
    states: watch::Sender<Option<States>>,
    ready: AtomicU8,
}

impl Default for Link {
    fn default() -> Link {
        Link { states: watch::channel(None).0, ready: AtomicU8::new(READY_NEVER) }
    }
}

pub(crate) fn presence_jitter() -> u32 {
    jitter_rand()
}

impl Relay {
    pub(crate) async fn presence_cert(&self) -> Result<super::presence_token::PresenceCert, String> {
        let body = self.api_with("presence_token", Some(json!({})), Duration::from_secs(15)).await?;
        let cert = super::presence_token::parse_reply(&body)?;
        if !cert.topic().starts_with(crate::presence_wire::TOPIC_PREFIX) {
            return Err("後台回的頻道名不是忙閒頻道".to_string());
        }
        Ok(cert)
    }

    pub(crate) fn offer_presence_states(&self, states: States) {
        self.presence_link.states.send_if_modified(|cur| {
            if cur.as_ref() == Some(&states) {
                return false;
            }
            *cur = Some(states);
            true
        });
    }

    pub(crate) fn presence_states_rx(&self) -> watch::Receiver<Option<States>> {
        self.presence_link.states.subscribe()
    }

    pub(crate) fn set_presence_ready(&self, ready: bool) {
        let flag = &self.presence_link.ready;
        let changed = if ready {
            flag.swap(READY_YES, Ordering::SeqCst) != READY_YES
        } else {
            flag.compare_exchange(READY_YES, READY_OWES_FALSE, Ordering::SeqCst, Ordering::SeqCst).is_ok()
        };
        if changed {
            self.presence_wake.notify_one();
        }
    }

    pub(crate) fn log_presence(&self, line: &str) {
        self.log_line(line);
    }

    pub(super) fn presence_ready_field(&self) -> Option<bool> {
        match self.presence_link.ready.load(Ordering::SeqCst) {
            READY_YES => Some(true),
            READY_OWES_FALSE => Some(false),
            _ => None,
        }
    }

    pub(super) fn presence_ready_sent(&self, field: Option<bool>) {
        if field == Some(false) {
            self.presence_link.ready.compare_exchange(READY_OWES_FALSE, READY_NEVER, Ordering::SeqCst, Ordering::SeqCst).unwrap_or_else(|seen| seen);
        }
    }
}
