use super::*;
use crate::i18n::text;

const TURNS: u64 = 3;
const KEEP_MS: u64 = 86_400_000;
const KEEP_MAX: usize = 500;
const HEARD: &str = "heard";
const SAID: &str = "said";

#[derive(Default)]
pub(super) struct Talk {
    turns: u64,
    unasked: bool,
    told: bool,
    at: u64,
}

#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) enum Letter {
    Heard(MailId),
    Said(MailId),
}

pub(super) type Talks = HashMap<Letter, Talk>;

fn heard(id: &str) -> Letter {
    Letter::Heard(id.into())
}

fn said(id: &str) -> Letter {
    Letter::Said(id.into())
}

fn sent_by_itself(m: &Mail) -> bool {
    let person = crate::relay::is_person_alias(m.from_agent.as_deref().unwrap_or(""));
    let asks = || m.body.lines().any(|l| l.starts_with(&text("zh-Hant", "mail.auto_asks", &[])));
    !person && (m.expects_reply != Some(true) || asks())
}

impl Core {
    pub(super) fn talk_heard(&mut self, m: &Mail) {
        let turns = m.reply_to.as_ref().filter(|_| sent_by_itself(m)).and_then(|id| self.talks.get(&said(id))).map_or(0, |t| t.turns + 1);
        let unasked = !wants_reply(m.expects_reply, &m.body);
        if turns > 0 || unasked {
            self.talk_keep(heard(&m.id), Talk { turns, unasked, at: self.now, ..Default::default() });
        }
    }

    pub(super) fn talk_over(&self, m: &Mail) -> bool {
        sent_by_itself(m) && m.reply_to.as_ref().and_then(|id| self.talks.get(&said(id))).is_some_and(|t| t.turns >= TURNS)
    }

    pub(in crate::bridge) fn talk_said(&mut self, answered: &str, sent: &Value) {
        if let Some(id) = sent["id"].as_str() {
            let turns = self.talks.get(&heard(answered)).map_or(0, |t| t.turns);
            self.talk_keep(said(id), Talk { turns, at: self.now, ..Default::default() });
            self.persist();
        }
    }

    fn talk_keep(&mut self, id: Letter, talk: Talk) {
        self.talks.insert(id, talk);
        if self.talks.len() > KEEP_MAX {
            if let Some(oldest) = self.talks.iter().min_by_key(|(_, t)| t.at).map(|(id, _)| id.clone()) {
                self.talks.remove(&oldest);
            }
        }
    }

    pub(super) fn last_word(&mut self, answered: &str, words: &str, expects: Option<bool>) -> (String, Option<bool>) {
        let Some(t) = self.talks.get_mut(&heard(answered)).filter(|t| expects.is_none() && (t.turns >= TURNS || t.unasked)) else {
            return (words.to_string(), expects);
        };
        if t.turns < TURNS || std::mem::replace(&mut t.told, true) {
            return (words.to_string(), Some(false));
        }
        (format!("{}\n{words}", text("zh-Hant", "mail.auto_paused", &[])), Some(false))
    }

    pub(super) fn talks_save(&self, snap: &mut Value) {
        for (id, t) in self.talks.iter().filter(|(_, t)| self.now.saturating_sub(t.at) < KEEP_MS) {
            let (side, id) = match id {
                Letter::Heard(id) => (HEARD, id),
                Letter::Said(id) => (SAID, id),
            };
            snap["talks"][side][id.to_string()] = json!([t.turns, t.unasked, t.told, t.at]);
        }
    }

    pub(super) fn talks_load(&mut self, saved: &Value) {
        for (side, of) in [(HEARD, heard as fn(&str) -> Letter), (SAID, said)] {
            for (id, t) in saved["talks"][side].as_object().into_iter().flatten() {
                if let (Some(turns), Some(at)) = (t[0].as_u64(), t[3].as_u64().filter(|at| self.now.saturating_sub(*at) < KEEP_MS)) {
                    self.talks.insert(of(id), Talk { turns, unasked: t[1] == true, told: t[2] == true, at });
                }
            }
        }
    }
}
