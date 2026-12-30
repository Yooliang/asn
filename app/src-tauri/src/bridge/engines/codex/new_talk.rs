use super::holder::{talks_per_window, Held};
use super::Inner;
use crate::bridge::engines::codex_state::{born_ms, every_label_of, never_spoken};
use crate::key_tables::ThreadIdSet;
use crate::partner::id::SessionId;
use serde_json::json;
use std::path::Path;
use std::sync::Mutex;

pub(super) fn unspoken_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.unspoken")
}

static MOVED: Mutex<Vec<(SessionId, SessionId)>> = Mutex::new(vec![]);

#[derive(Default)]
pub(super) struct Followed {
    pub behind: Vec<String>,
    pub unspoken: Vec<String>,
    pub labels: Vec<(String, String)>,
}

pub(crate) fn take_moved(mine: impl Fn(&SessionId) -> bool) -> Vec<(SessionId, SessionId)> {
    let mut all = MOVED.lock().unwrap_or_else(|e| e.into_inner());
    let (take, keep) = std::mem::take(&mut *all).into_iter().partition(|(from, _)| mine(from));
    *all = keep;
    take
}

fn last_label(home: &Path, id: &str) -> Option<String> {
    every_label_of(home, id).pop().filter(|l| !l.is_empty())
}

const OPENED_WITHIN_MS: u64 = 2_000;

fn opened_here(t: &Held) -> bool {
    born_ms(&t.id).is_some_and(|at| t.since.abs_diff(at) <= OPENED_WITHIN_MS)
}

fn carried_from<'a>(home: &Path, spoken: &'a [Held], now: &Held) -> Option<(&'a Held, String)> {
    let (mut next, mut found) = (now, None);
    for b in spoken.iter().rev() {
        if !opened_here(next) {
            break;
        }
        next = b;
        let labels = every_label_of(home, &b.id);
        let Some(label) = labels.last().filter(|l| !l.is_empty()) else { continue };
        found = Some((b, label.clone()));
        if labels.len() > 1 {
            break;
        }
    }
    found
}

impl Inner {
    pub(super) async fn follow_new_talks(&self, held: &ThreadIdSet) -> Followed {
        let mut out = Followed::default();
        for talks in talks_per_window(&self.home, held) {
            let mut spoken: Vec<Held> = vec![];
            let mut fresh = false;
            for t in talks {
                match self.request("thread/read", json!({ "threadId": t.id, "includeTurns": false })).await {
                    Ok(v) if super::is_main_talk(&v["thread"]) => {
                        spoken.push(t);
                        fresh = false;
                    }
                    Ok(_) => {}
                    Err(e) if never_spoken(&e) => fresh = true,
                    Err(e) => self.once(&format!("follow-read-{}", t.id), format!("codex: cannot read conversation {} in the window, skipped this round: {e}", t.id)),
                }
            }
            let Some(now) = spoken.pop() else { continue };
            if fresh {
                out.unspoken.push(now.id.clone());
            }
            let from = carried_from(&self.home, &spoken, &now);
            if from.is_none() && last_label(&self.home, &now.id).is_none() {
                let shown = spoken.iter().rposition(|t| last_label(&self.home, &t.id).is_some());
                out.behind.extend(spoken.into_iter().enumerate().filter(|(i, _)| Some(*i) != shown).map(|(_, t)| t.id));
                continue;
            }
            if let Some((b, label)) = from {
                if !every_label_of(&self.home, &now.id).contains(&label) {
                    if let Err(e) = self.request("thread/name/set", json!({ "threadId": now.id, "name": label })).await {
                        self.once(&format!("follow-{}", now.id), format!("codex: window moved to new conversation {} but the name could not follow, mail still goes to {}: {e}", now.id, b.id));
                        out.behind.push(now.id);
                        out.behind.extend(spoken.iter().filter(|t| t.id != b.id).map(|t| t.id.clone()));
                        continue;
                    }
                    self.ctx.log(format!("codex: window moved to a new conversation, following: {} -> {}", b.id, now.id));
                    out.labels.push((now.id.clone(), label));
                }
                let first = self.warned.lock().unwrap().insert(format!("moved-{}-{}", b.id, now.id));
                if let (true, Ok(from), Ok(to)) = (first, b.id.parse(), now.id.parse()) {
                    MOVED.lock().unwrap_or_else(|e| e.into_inner()).push((from, to));
                }
            }
            out.behind.extend(spoken.into_iter().map(|t| t.id));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _7743_對話代號前段就是建立的時間_不是這種代號就不猜() {
        assert_eq!(born_ms("01a2b61e-abc7-7821-89cb-fd4cc4e52110"), Some(0x01a2b61eabc7));
        assert_eq!(born_ms("01a2b61e-abc7-4821-89cb-fd4cc4e52110"), None);
    }

    #[test]
    fn _7743_建立和上鎖差不多同時才算在這扇視窗開的_早就建立的是接回來的() {
        let at = |since: u64| opened_here(&Held { id: "01a2b61e-abc7-7821-89cb-fd4cc4e52110".into(), since: 0x01a2b61eabc7 + since });
        assert!(at(0) && at(OPENED_WITHIN_MS) && !at(OPENED_WITHIN_MS + 1));
        assert!(!opened_here(&Held { id: "01a2b61e-abc7-4821-89cb-fd4cc4e52110".into(), since: 0 }));
    }
}
