use super::{settle, InboxStore, MailApi};
use crate::bell::{bridge_pull, BridgePull, Ring};
use crate::bridge::core::BridgeLog;
use crate::link_run::Pace;
use crate::relay::Relay;
use serde_json::Value;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::Notify;

const MAIL_FORMAT: u64 = 1;
pub(super) const WAITING_MAX: usize = 64;

#[derive(Debug, Default, PartialEq)]
pub(super) struct Arrived {
    pub(super) pull: bool,
    pub(super) mails: Vec<Value>,
}

#[derive(Default)]
pub struct Inflow {
    due: Notify,
    pub(super) ops: Notify,
    pub(super) bell_up: AtomicBool,
    pub(super) link_up: AtomicBool,
    waiting: Mutex<Arrived>,
}

fn id_of(mail: &Value) -> &str {
    mail["id"].as_str().unwrap_or_default()
}

fn mails_of(frame: &Value) -> Option<&Vec<Value>> {
    if frame["t"] != "msg" || frame["a"] != "inbox" || frame["fmt"] != MAIL_FORMAT {
        return None;
    }
    let mails = frame["b"]["messages"].as_array()?;
    let whole = !mails.is_empty() && mails.iter().all(|m| !id_of(m).is_empty() && m["body"].is_string());
    whole.then_some(mails)
}

impl Inflow {
    fn waiting(&self) -> MutexGuard<'_, Arrived> {
        self.waiting.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub(super) fn arrive(&self, ring: &Ring, frame: &Value) {
        self.ring_ops(ring, &self.link_up);
        let mails = mails_of(frame);
        if mails.is_none() && bridge_pull(ring) == BridgePull::None {
            return;
        }
        let mut waiting = self.waiting();
        match mails {
            Some(mails) if waiting.mails.len() + mails.len() <= WAITING_MAX => waiting.mails.extend(mails.iter().cloned()),
            _ => waiting.pull = true,
        }
        drop(waiting);
        self.due.notify_one();
    }

    pub(super) async fn take(&self) -> Arrived {
        self.due.notified().await;
        std::mem::take(&mut *self.waiting())
    }
}

pub(super) async fn land<A: MailApi>(api: &A, store: &mut InboxStore, mails: Vec<Value>, now_iso: &(dyn Fn() -> String + Sync), log: &(dyn Fn(&str) + Sync)) -> Result<usize, String> {
    let fresh: Vec<Value> = mails.into_iter().filter(|m| !store.has(id_of(m))).collect();
    let (stored, unwritten) = settle(api, store, fresh, now_iso, log).await?;
    if unwritten > 0 {
        return Err(format!("{unwritten} mail(s) from the link not written"));
    }
    Ok(stored)
}

pub fn start_link(relay: Arc<Relay>, work_dir: &Path, inflow: Arc<Inflow>, log: Arc<BridgeLog>) -> Option<crate::rt::JoinHandle<()>> {
    start_link_with(relay, work_dir, inflow, log, Pace::default())
}

pub(super) fn start_link_with(relay: Arc<Relay>, work_dir: &Path, inflow: Arc<Inflow>, log: Arc<BridgeLog>, pace: Pace) -> Option<crate::rt::JoinHandle<()>> {
    crate::link_run::start_to(relay, work_dir, pace, Arc::new(move |ring, frame| inflow.arrive(&ring, frame)), Arc::new(move |line| log.line(line)), "headless")
}
