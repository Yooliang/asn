use super::*;
use crate::bridge::compact;
use mail::frame::{say, word};
use mail::frame_write::{self, Around};
use mail::tips;

const RULES_EVERY_MS: u64 = 15 * 60_000;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Given {
    letter: MailId,
    at: u64,
    sid: Option<String>,
    v: u64,
    compacted: u32,
}

pub(super) struct Shown {
    pub(super) text: String,
    given: Option<Given>,
    login: Option<super::login_line::Login>,
    note: Option<Given>,
}

pub(super) struct Said<'a> {
    pub(super) id: &'a str,
    pub(super) sender: String,
    pub(super) to: Option<&'a PartnerId>,
    pub(super) engine: &'a str,
    pub(super) plugin: bool,
    pub(super) tips: Option<&'a Value>,
    pub(super) notes: Vec<String>,
}

pub(super) fn is_due(last: Option<&Given>, next: &Given) -> bool {
    last.is_none_or(|g| next.at < g.at || next.at - g.at >= RULES_EVERY_MS || g.sid != next.sid || g.v != next.v || next.compacted > g.compacted)
}

fn runs_commands(engine: &str) -> bool {
    !matches!(engine, "acp" | "respond") && !crate::bridge::engines::service::is_service(engine)
}

fn cli_cmd(sub: &str, plugin: bool) -> String {
    (!plugin).then(|| crate::cli::cmd_prefix(sub)).flatten().unwrap_or_else(|| format!("asn-cli {sub}"))
}

fn own_note(note: &Value, how: Option<String>) -> Option<(u64, String)> {
    let text = mail::without_marks(note["text"].as_str()?.trim());
    let at = note["at"].as_str().and_then(crate::timeutil::parse_ts_ms).and_then(|t| u64::try_from(t).ok()).unwrap_or_default();
    let head = how.map_or_else(|| word("rules", "own_note").to_string(), |cmd| say("rules", "own_note_how", &[("cmd", &cmd)]));
    (!text.is_empty()).then(|| (at, format!("{head}\n{text}")))
}

fn cli_rule(ledger: bool, plugin: bool) -> String {
    let cmd = |sub: &str| cli_cmd(sub, plugin);
    say("rules", if ledger { "ledger" } else { "help" }, &[("ledger", &cmd("ledger")), ("help", &cmd("help"))])
}

impl Core {
    pub(super) fn reads_frame(&self, to: Option<&PartnerId>) -> bool {
        let sid = self.window(to).and_then(|w| w.session_id.clone());
        match (self.engine_of(to).as_str(), sid) {
            _ if self.is_respond(to) => true,
            ("claude", Some(sid)) => roster::mod_reads_frame(&self.cfg.status_dir, &sid),
            ("pi", Some(sid)) => self.engines.as_ref().is_some_and(|e| e.reads_frame("pi", &sid)),
            ("pi", None) => false,
            _ => true,
        }
    }

    fn around(&mut self, said: &Said, acts: &[&str], own_rules: Vec<String>) -> (Around, Shown) {
        let sid = self.window(said.to).and_then(|w| w.session_id.clone());
        let compacted = sid.as_deref().and_then(compact::count_of).unwrap_or(0);
        let ledger = self.ledger_on();
        let login = self.login_due(said, sid.clone(), compacted);
        let texts = self.tip_texts.given(said.tips);
        let (v, mut rules) = tips::fixed_rules(texts, tips::vendor_for(said.engine, said.plugin));
        let next = Given { letter: said.id.into(), at: self.now, sid, v, compacted };
        let plugin = said.engine != "claude" || said.plugin;
        let note = said.tips.and_then(|t| own_note(&t["note"], runs_commands(said.engine).then(|| cli_cmd("note set", plugin))));
        let note = note.map(|(v, text)| (Given { v, ..next.clone() }, text)).filter(|(g, _)| {
            let last = said.to.and_then(|p| self.notes_given.get(p));
            last.is_none_or(|l| l.v <= g.v) && is_due(last, g)
        });
        let situation = tips::act_rules(texts, acts);
        let quota = frame_write::quota_lines(said.tips, tips::quota_words(texts));
        let taught = said.tips.is_some() || mail::sends_own_mail(said.engine);
        let due = taught && said.to.is_none_or(|p| is_due(self.rules_given.get(p), &next));
        if !due {
            rules.clear();
        } else if runs_commands(said.engine) {
            rules.push(cli_rule(ledger, plugin));
            rules.extend((!plugin).then(|| if self.relay.pairs_on() { mail::send_ways() } else { mail::send_how(None) }));
        }
        let note = note.map(|(given, text)| {
            rules.push(text);
            given
        });
        rules.extend(own_rules);
        rules.extend(situation);
        rules.extend(login.as_ref().map(|l| l.line.clone()));
        let path_line = said.to.filter(|_| !ledger && runs_commands(said.engine)).map(|p| self.corr.path_line(p));
        (Around { notes: said.notes.clone(), quota, path_line, rules }, Shown { text: String::new(), given: due.then_some(next), login, note })
    }

    pub(super) fn mail_frame(&mut self, m: &Mail, said: Said) -> Shown {
        let mut acts = m.tips.as_ref().map(tips::acts_of).unwrap_or_default();
        if m.voice && !acts.contains(&"voice") {
            acts.push("voice");
        }
        let (around, shown) = self.around(&said, &acts, vec![]);
        Shown { text: frame_write::mail_block(m, said.engine, said.plugin, around), ..shown }
    }

    pub(super) fn room_frame(&mut self, group: &str, room_id: &str, msg: &Value, waited_ms: u64, mut said: Said) -> Shown {
        let acts = msg.get("tips").map(tips::acts_of).unwrap_or_default();
        let card = crate::bridge::card_hint::card_hint(room_id, msg, self.cfg.room_cmd.as_deref());
        let mut own = vec![rooms::ROOM_HINT.to_string()];
        own.extend(rooms::has_relation(msg).then(|| word("rules", "relation").to_string()));
        if said.engine == "claude" && !said.plugin {
            own.push(mail::send_how(Some(room_id)));
        }
        if said.engine == "acp" {
            own.push(if card.is_none() { rooms::ACP_ROOM_NOTE } else { rooms::ACP_CARD_NOTE }.to_string());
        }
        said.notes.splice(0..0, rooms::from_note_line(msg).map(|l| l.replace(word("rules", "from_note_old"), word("rules", "from_note"))).into_iter().chain(card));
        let (around, shown) = self.around(&said, &acts, own);
        Shown { text: frame_write::room_block(group, said.id, msg, waited_ms, around), ..shown }
    }

    pub(super) fn sealed(&self, text: String, to: Option<&PartnerId>) -> String {
        if mail::frame::read(&text).is_some() { frame_write::closed(text) } else { self.with_path_line(text, to) }
    }

    pub(super) fn note_rules_given(&mut self, to: Option<&PartnerId>, shown: Option<Shown>) {
        let (Some(to), Some(Shown { given, login, note, .. })) = (to, shown) else { return };
        if let Some(given) = given {
            self.rules_given.insert(to.clone(), given);
        }
        if let Some(note) = note {
            self.notes_given.insert(to.clone(), note);
        }
        if let Some(login) = login {
            self.note_login_said(to, login);
        }
    }

    pub(super) fn forget_rules_given(&mut self, id: &str) {
        [&mut self.rules_given, &mut self.notes_given].into_iter().for_each(|t| t.retain(|_, g| g.letter.as_str() != id));
        self.forget_login_said(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn given(at: u64, sid: &str, v: u64, compacted: u32) -> Given {
        Given { letter: "a".into(), at, sid: Some(sid.into()), v, compacted }
    }

    #[test]
    fn _9005_固定守則什麼時候要再帶() {
        let last = given(1_000_000, "s1", 2, 1);
        let due = |g: Given| is_due(Some(&last), &g);
        assert!(is_due(None, &last), "第一封");
        assert!(!due(given(1_000_000 + RULES_EVERY_MS - 1, "s1", 2, 1)));
        assert!(due(given(1_000_000 + RULES_EVERY_MS, "s1", 2, 1)), "滿十五分鐘");
        assert!(due(given(1_000_001, "s2", 2, 1)), "新開的視窗");
        assert!(due(given(1_000_001, "s1", 3, 1)), "守則換了版本");
        assert!(due(given(1_000_001, "s1", 2, 2)), "對話剛壓縮");
        assert!(due(given(999_999, "s1", 2, 1)), "時鐘往回撥");
        assert!(!due(given(1_000_001, "s1", 2, 0)), "暫時讀不到壓縮次數不算壓縮過");
    }

    #[test]
    fn _9005_查帳本那句_帳本開著才有_內建通道沒有() {
        assert_eq!(cli_rule(true, true), "查以前聊過什麼用 asn-cli ledger。ASN 的其他用法打 asn-cli help。");
        assert_eq!(cli_rule(false, true), "ASN 的其他用法打 asn-cli help。");
        assert_eq!(["claude", "pi", "codex", "acp", "aegis", "service", "respond"].map(runs_commands), [true, true, true, false, false, false, false]);
    }
}
