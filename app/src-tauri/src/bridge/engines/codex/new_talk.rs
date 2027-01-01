use super::holder::{talks_per_window, Held};
use super::Inner;
use crate::bridge::engines::codex_shared::Talk;
use crate::bridge::engines::codex_state::{born_ms, every_label_of, never_spoken};
use crate::bridge::engines::OpenWindow;
use crate::key_tables::ThreadIdSet;
use crate::partner::id::SessionId;
use serde_json::json;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

pub(super) fn unspoken_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.unspoken")
}

fn let_go_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex.unspoken_let_go")
}

static MOVED: Mutex<Vec<(SessionId, SessionId)>> = Mutex::new(vec![]);

struct Seat {
    started: Option<u64>,
    talk: Held,
    between: bool,
}

#[derive(Default)]
pub(super) struct Seats(HashMap<u32, Seat>);

impl Seats {
    fn drop_closed(&mut self) {
        self.0.retain(|pid, s| s.started.is_some() && crate::heartbeat::process_started_ms(*pid) == s.started);
    }
    pub fn windows_in(&self, open: &[Talk]) -> Vec<OpenWindow> {
        self.0.iter().filter_map(|(pid, s)| Some(open.iter().find(|t| t.id == s.talk.id)?.at(*pid))).collect()
    }
}

#[derive(Default)]
pub(super) struct Followed {
    pub behind: Vec<String>,
    pub unspoken: Vec<String>,
    pub let_go: Vec<String>,
    pub labels: Vec<(String, String)>,
}

impl Followed {
    pub fn note_on(&self, id: &String) -> Option<&'static str> {
        if self.let_go.contains(id) {
            return Some(let_go_text());
        }
        self.unspoken.contains(id).then(unspoken_text)
    }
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

fn named_by_codex(label: &str, first_words: &str) -> bool {
    let plain = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let label = plain(label.trim_end_matches(['…', '.']));
    !label.is_empty() && plain(first_words).starts_with(&label)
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
    fn left_in(&self, pid: u32) -> Option<Held> {
        let started = crate::heartbeat::process_started_ms(pid);
        self.seats.lock().unwrap().0.get(&pid).filter(|s| s.started == started).map(|s| s.talk.clone())
    }

    fn sit(&self, pid: u32, talk: Held, between: bool) {
        let started = crate::heartbeat::process_started_ms(pid);
        self.seats.lock().unwrap().0.insert(pid, Seat { started, talk, between });
    }

    pub(super) fn between_talks(&self, id: &str) -> bool {
        self.seats.lock().unwrap().0.values().any(|s| s.between && s.talk.id == id)
    }

    pub(super) async fn follow_new_talks(&self, held: &ThreadIdSet) -> Followed {
        let mut out = Followed::default();
        self.seats.lock().unwrap().drop_closed();
        for (pid, mut talks) in talks_per_window(&self.home, held) {
            let left = self.left_in(pid).filter(|b| !held.contains(&b.id));
            if let (1, None) = (talks.len(), &left) {
                self.sit(pid, talks.remove(0), false);
                continue;
            }
            let gone = left.as_ref().map(|l| l.id.clone());
            talks.extend(left);
            talks.sort_by_key(|t| t.since);
            let mut spoken: Vec<Held> = vec![];
            let mut first_words = String::new();
            let mut fresh = false;
            for t in talks {
                match self.request("thread/read", json!({ "threadId": t.id, "includeTurns": false })).await {
                    Ok(v) if super::is_main_talk(&v["thread"]) => {
                        spoken.push(t);
                        first_words = v["thread"]["preview"].as_str().unwrap_or_default().to_string();
                        fresh = false;
                    }
                    Ok(_) => {}
                    Err(e) if never_spoken(&e) => fresh = true,
                    Err(e) => self.once(&format!("follow-read-{}", t.id), format!("codex: cannot read conversation {} in the window, skipped this round: {e}", t.id)),
                }
            }
            let Some(now) = spoken.pop() else { continue };
            let between = fresh && gone.as_ref() == Some(&now.id);
            self.sit(pid, now.clone(), between);
            if fresh {
                out.unspoken.push(now.id.clone());
            }
            if between {
                out.let_go.push(now.id.clone());
            }
            let from = carried_from(&self.home, &spoken, &now);
            if from.is_none() && last_label(&self.home, &now.id).is_none() {
                let shown = spoken.iter().rposition(|t| last_label(&self.home, &t.id).is_some());
                out.behind.extend(spoken.into_iter().enumerate().filter(|(i, _)| Some(*i) != shown).map(|(_, t)| t.id));
                continue;
            }
            if let Some((b, label)) = from {
                let own_name = last_label(&self.home, &now.id).is_some_and(|l| !named_by_codex(&l, &first_words));
                if !own_name && !every_label_of(&self.home, &now.id).contains(&label) {
                    if let Err(e) = self.request("thread/name/set", json!({ "threadId": now.id, "name": label.clone() })).await {
                        self.once(&format!("follow-{}", now.id), format!("codex: window moved to new conversation {} but the name could not follow, mail still goes to {}: {e}", now.id, b.id));
                        let gone = gone.as_ref() == Some(&b.id);
                        self.sit(pid, b.clone(), gone);
                        if gone {
                            out.let_go.push(b.id.clone());
                        }
                        out.behind.push(now.id);
                        out.behind.extend(spoken.iter().filter(|t| t.id != b.id).map(|t| t.id.clone()));
                        continue;
                    }
                    self.ctx.log(format!("codex: window moved to a new conversation, following: {} -> {}", b.id, now.id));
                    out.labels.push((now.id.clone(), label.clone()));
                }
                let first = self.warned.lock().unwrap().insert(format!("moved-{}-{}", b.id, now.id));
                if let (true, Ok(from), Ok(to)) = (first, b.id.parse(), now.id.parse()) {
                    MOVED.lock().unwrap_or_else(|e| e.into_inner()).push((from, to));
                }
                let carried = last_label(&self.home, &now.id).as_deref() == Some(label.as_str());
                let still_named = last_label(&self.home, &b.id).as_deref() == Some(label.as_str());
                let key = format!("cleared-{}-{}", b.id, now.id);
                let (done, tries) = {
                    let warned = self.warned.lock().unwrap();
                    (warned.contains(&key), (1..=3).filter(|n| warned.contains(&format!("{key}-try{n}"))).count())
                };
                if carried && still_named && !done && tries < 3 {
                    self.warned.lock().unwrap().insert(format!("{key}-try{}", tries + 1));
                    match self.request("thread/name/set", json!({ "threadId": b.id, "name": format!("{label}{}", crate::i18n::fixed("zh-Hant", "codex.old_talk_suffix")) })).await {
                        Ok(_) => {
                            self.warned.lock().unwrap().insert(key);
                        }
                        Err(e) => self.once(&format!("{key}-failed"), format!("codex: name followed to {} but the old conversation {} still carries it: {e}", now.id, b.id)),
                    }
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

    #[cfg(target_os = "linux")]
    #[test]
    fn _7743_視窗關掉以後不再記著它在哪一段() {
        let me = std::process::id();
        let now = crate::heartbeat::process_started_ms(me);
        let seat = |started| Seat { started, talk: Held { id: "t".into(), since: 1 }, between: true };
        let mut seats = Seats([(me, seat(now)), (u32::MAX, seat(Some(1)))].into());
        seats.drop_closed();
        assert_eq!(seats.0.keys().collect::<Vec<_>>(), [&me]);
        seats.0.insert(me, seat(Some(1)));
        seats.drop_closed();
        assert!(seats.0.is_empty(), "同一個編號換了別的程序");
    }

    #[test]
    fn _7743_第一句話自動取的名字才算_codex_取的() {
        assert!(named_by_codex("幫我看  這個檔", "幫我看 這個檔\n然後改好"));
        assert!(named_by_codex("幫我看…", "幫我看 這個檔"));
        assert!(!named_by_codex("小美", "幫我看 這個檔") && !named_by_codex("小美", "") && !named_by_codex("", "幫我看"));
    }

    #[test]
    fn _7743_建立和上鎖差不多同時才算在這扇視窗開的_早就建立的是接回來的() {
        let at = |since: u64| opened_here(&Held { id: "01a2b61e-abc7-7821-89cb-fd4cc4e52110".into(), since: 0x01a2b61eabc7 + since });
        assert!(at(0) && at(OPENED_WITHIN_MS) && !at(OPENED_WITHIN_MS + 1));
        assert!(!opened_here(&Held { id: "01a2b61e-abc7-4821-89cb-fd4cc4e52110".into(), since: 0 }));
    }
}
