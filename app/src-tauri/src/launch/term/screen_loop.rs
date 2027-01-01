use super::account_watch::{read_view, AccountWatch};
use super::*;
use crate::key_tables::{TermIdKeys, TermIdMap};
use crate::launch::screen_watch::{pace_of, window_pace, Pace, Schedule};
use crate::launch::stuck_prompt::StuckWatch;
use crate::launch::{auto_continue as auto, claude_screen, cli_gate};

const STILL_MS: u64 = 60_000;
const STUCK_MS: u64 = 10_000;

type Note<'a> = &'a dyn Fn(u64, &str);

#[derive(Default)]
pub(super) struct ScreenLoop {
    unattended: bool,
    asn_dir: Option<PathBuf>,
    stuck: Option<StuckWatch>,
    schedule: Schedule,
    account: AccountWatch,
    notices: TermIdMap<PartnerNotice>,
    attention_logged: TermIdKeys,
    unknown_menus: TermIdKeys,
    others: TermIdMap<Moving>,
    refresh_at: u64,
}

struct Moving {
    text: String,
    since: u64,
}

struct Rows {
    others: Vec<String>,
    all: Vec<(String, String)>,
    partners: Vec<(String, PartnerId)>,
    noticed: Vec<(String, PartnerId)>,
    sessions: Vec<(String, String)>,
}

fn of<'a, T>(rows: &'a [(String, T)], id: &str) -> Option<&'a T> {
    rows.iter().find(|(row, _)| row == id).map(|(_, v)| v)
}

impl Rows {
    fn read<R: Runner, F: Fs>(terms: &TermService<R, F>) -> Self {
        let (all, partners) = (terms.watched_partners(), terms.row_partners());
        let sessions = all.iter().filter_map(|(id, _)| Some((id.clone(), terms.session_of_partner(of(&partners, id)?)?))).filter(|(_, sid)| crate::bridge::roster::valid_sid(sid)).collect();
        let others = all.iter().filter(|(id, _)| !terms.is_claude_row(id)).map(|(id, _)| id.clone()).collect();
        Rows { others, noticed: terms.notice_partners(), all, partners, sessions }
    }

    fn claude(&self, id: &str) -> bool {
        !self.others.iter().any(|row| row == id)
    }
}

impl ScreenLoop {
    pub(super) fn new(unattended: bool, asn_dir: Option<PathBuf>, stuck: Option<StuckWatch>) -> Self {
        ScreenLoop { unattended, asn_dir, stuck, ..Default::default() }
    }

    fn session_pace(&self, sid: &str) -> Pace {
        let Some(asn) = &self.asn_dir else { return pace_of(None) };
        let changing = asn.join("control").join(format!("{sid}.json")).exists();
        window_pace(changing, |dir, key| super::watch::session_word(&asn.join(dir), sid, key))
    }

    fn windows(&mut self, rows: &Rows, now: u64, note: Note) -> Vec<(String, Pace)> {
        let ids: Vec<&str> = rows.all.iter().map(|(id, _)| id.as_str()).collect();
        let mut out = Vec::new();
        for id in ids.iter().map(|id| id.to_string()) {
            if !rows.claude(&id) {
                let still = !self.notices.contains_key(&id) && self.others.get(&id).is_some_and(|m| now.saturating_sub(m.since) >= STILL_MS);
                out.push((id, if still { Pace::Slow } else { Pace::Frequent }));
            } else if let Some(sid) = of(&rows.sessions, &id) {
                out.push((id, self.session_pace(sid)));
            } else if self.unattended {
                out.push((id, pace_of(None)));
            } else if self.schedule.early(&id, now, &ids) {
                let pace = self.schedule.early_pace(&id, now);
                out.push((id, pace));
            } else if let Some(line) = self.schedule.early_stopped(&id, &ids) {
                note(now, &line);
            }
        }
        out
    }

    fn see_account<R: Runner, F: Fs>(&mut self, terms: &TermService<R, F>, rows: &Rows, id: &str, text: &str, now: u64, read: bool, note: Note) -> bool {
        let Some(name) = of(&rows.all, id).filter(|_| rows.claude(id)) else { return false };
        if !read {
            self.account.tell_only((id, name), &rows.noticed, text, now, note);
            return false;
        }
        let pressed = self.account.see(terms, (id, name), &rows.noticed, text, now, note);
        if self.unattended {
            self.account.tell_held((id, name), &rows.noticed, now, note);
        }
        pressed
    }

    fn see_prompt(&mut self, rows: &Rows, id: &str, view: &Result<Option<(Option<&'static str>, String)>, String>, auto_pressed: bool, now: u64, note: Note) {
        let sid = of(&rows.sessions, id).map(String::as_str);
        let name = of(&rows.all, id).map(String::as_str);
        let seen = view.as_ref().ok().and_then(Option::as_ref);
        let claude = rows.claude(id);
        if let (true, Some(stuck), Some(name), Ok(_)) = (claude, self.stuck.as_mut(), name, view) {
            stuck.tick_session(id, &DisplayName::new(name), of(&rows.partners, id), sid, seen.map(|(_, t)| t.as_str()), now, &|line| note(now, line));
        }
        match seen {
            Some((_, text)) if claude => super::notices::mark_login(id, text),
            Some((_, text)) if self.others.get(id).is_none_or(|m| m.text != *text) => {
                self.others.insert(id.to_string(), Moving { text: text.clone(), since: now });
            }
            Some((None, text)) if self.others.get(id).is_some_and(|m| now.saturating_sub(m.since) >= STUCK_MS) => crate::launch::screen_reading::unknown::look_at(text, now),
            _ => {}
        }
        if claude && seen.and_then(|(_, text)| claude_screen::classify(text)).is_some_and(|s| s.pickable) {
            self.unknown_menus.insert(id.to_string());
        } else {
            self.unknown_menus.remove(id);
        }
        let other_account = claude_screen::status_code(claude_screen::ClaudeScreenKind::OtherAccount);
        let code = seen.and_then(|(code, _)| *code).filter(|code| *code != other_account || !(auto_pressed || self.account.pending(id, now)));
        if let (Some(asn), Some(sid)) = (&self.asn_dir, sid) {
            write_screen_code(&asn.join(crate::bridge::roster::SCREEN_DIR), sid, code, now);
        }
        super::notices::record_notice(&mut self.notices, &mut self.attention_logged, id, name, code, of(&rows.noticed, id).cloned(), &|line| note(now, line));
        if view.is_ok() {
            self.schedule.note_asking(id, self.notices.get(id).map(|n| n.code), now);
        }
    }

    #[cfg(test)]
    pub(super) fn notice_codes(&self) -> Vec<&'static str> {
        self.notices.values().map(|n| n.code).collect()
    }

    pub(super) fn tick<R: Runner, F: Fs>(&mut self, terms: &TermService<R, F>, now: u64, read: bool, free_bytes: Option<u64>, note: Note) {
        self.account.take_answers(now);
        let prompts = !crate::launch::screen_watch::user_off();
        if !prompts {
            self.notices.clear();
            self.unknown_menus.clear();
            super::notices::clear_published();
        }
        if (self.unattended || !prompts) && now >= self.refresh_at {
            auto::request_refresh();
            self.refresh_at = now + auto::REFRESH_EVERY_MS;
        }
        let rows = Rows::read(terms);
        let windows = self.windows(&rows, now, note);
        let watched = |id: &str| windows.iter().any(|(w, _)| w == id);
        self.notices.retain(|id, _| watched(id));
        self.unknown_menus.retain(|id| watched(id));
        self.others.retain(|id, _| watched(id));
        self.account.retain(&rows.all.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>());
        if let Some(stuck) = self.stuck.as_mut() {
            let keys: Vec<_> = windows.iter().filter_map(|(id, _)| crate::launch::stuck_prompt::key_for(of(&rows.partners, id), of(&rows.sessions, id).map(String::as_str))).collect();
            stuck.retain_windows(&keys);
        }
        let capped_before = self.schedule.capped_total();
        let due = self.schedule.due(now, &windows, free_bytes);
        super::cli_gate::global().add_capped(self.schedule.capped_total().saturating_sub(capped_before));
        for id in due {
            let Some(pace) = of(&windows, &id).copied() else { continue };
            let view = read_view(terms, &id);
            if matches!(&view, Err(e) if cli_gate::is_skipped(e)) {
                self.schedule.skipped(&id, now);
                continue;
            }
            let auto_pressed = match &view {
                Ok(Some((_, text))) => self.see_account(terms, &rows, &id, text, now, read, note),
                _ => false,
            };
            if prompts {
                self.see_prompt(&rows, &id, &view, auto_pressed, now, note);
            }
            if let Some(line) = self.schedule.done(&id, pace, view.is_ok(), now) {
                note(now, &line);
            }
        }
        if prompts {
            super::notices::publish_notices(&self.notices, &self.unknown_menus, &rows.noticed);
        }
        if self.schedule.take_wake(now) {
            crate::launch::mux_watch::request_recheck();
            note(now, "好幾扇視窗同時讀不到畫面，請終端服務監看馬上重看一次");
        }
        if let Some(line) = self.schedule.report(now, windows.len()) {
            note(now, &line);
        }
    }
}
