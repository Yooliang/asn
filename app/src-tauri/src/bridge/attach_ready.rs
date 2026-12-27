use super::attach::{is_note, AFTER_DOWNLOAD};
use super::engines::BoxFut;
use crate::attach::is_uuid;
use crate::relay::Relay;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::oneshot::{channel, error::TryRecvError, Receiver, Sender};

pub type Fetch = Arc<dyn Fn(String) -> BoxFut<'static, Result<PathBuf, String>> + Send + Sync>;

const WAIT: Duration = Duration::from_secs(45);

#[derive(Clone)]
pub struct AttachReady {
    pub cmd: String,
    pub fetch: Fetch,
    pub log: Arc<dyn Fn(String) + Send + Sync>,
}

pub fn from_relay(relay: Arc<Relay>, work_dir: PathBuf) -> Fetch {
    Arc::new(move |id| {
        let (relay, dir) = (relay.clone(), work_dir.join("attachments"));
        Box::pin(async move { crate::cli::download_attachment(&relay, &id, &dir, None).await.map(|s| s.path).map_err(|e| e.msg) })
    })
}

impl AttachReady {
    fn split<'a>(&self, line: &'a str) -> Option<(&'a str, &'a str)> {
        let (head, id) = line.split_once(&format!("下載：{} --id ", self.cmd))?;
        (is_note(head) && is_uuid(id)).then_some((head, id))
    }

    pub fn wanted(&self, text: &str) -> bool {
        text.lines().any(|l| self.split(l).is_some())
    }

    pub async fn fill(&self, text: String) -> String {
        self.fill_within(text, WAIT).await
    }

    async fn fill_within(&self, text: String, wait: Duration) -> String {
        let until = tokio::time::Instant::now() + wait;
        let mut out = vec![];
        for line in text.split('\n') {
            let Some((head, id)) = self.split(line) else {
                out.push(line.to_string());
                continue;
            };
            let got = tokio::time::timeout_at(until, (self.fetch)(id.to_string())).await.unwrap_or_else(|_| Err("下載太久".into()));
            out.push(match got {
                Ok(path) => format!("{head}{AFTER_DOWNLOAD}{}", path.display()),
                Err(e) => {
                    (self.log)(format!("附件 {id} 沒有先下載好，信裡照舊給下載指令：{e}"));
                    line.to_string()
                }
            });
        }
        out.join("\n")
    }
}

#[derive(Default)]
pub struct Lines(Mutex<HashMap<(String, String), Receiver<()>>>);

pub struct Turn {
    before: Option<Receiver<()>>,
    _done: Sender<()>,
}

impl Lines {
    pub fn join(&self, engine: &str, to: &str, waits: bool) -> Option<Turn> {
        let mut lines = self.0.lock().unwrap();
        lines.retain(|_, last| last.try_recv() == Err(TryRecvError::Empty));
        let who = (engine.to_string(), to.to_string());
        if !waits && !lines.contains_key(&who) {
            return None;
        }
        let (_done, last) = channel();
        Some(Turn { before: lines.insert(who, last), _done })
    }
}

impl Turn {
    pub async fn come(&mut self) {
        if let Some(before) = self.before.take() {
            let _ = before.await;
        }
    }
}

#[cfg(test)]
#[path = "attach_ready_tests.rs"]
mod tests;
