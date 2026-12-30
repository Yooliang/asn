use super::super::config::OPENED_BY_ENV;
use super::*;
use crate::env_table::EnvVars;
use crate::launch::term::term_ident::TermSeen;

const BOOK_FILE: &str = "wezterm-owners.json";
const TALKS_MAX: usize = 1000;
pub(crate) const START_TOLERANCE_MS: u64 = if cfg!(target_os = "linux") { crate::bridge::roster::SAME_PROC_TOLERANCE_MS } else { 0 };

static LOGIN_NODE: std::sync::OnceLock<(String, Vec<String>)> = std::sync::OnceLock::new();

pub(crate) fn set_login_node(node: &str, same_person: Vec<String>) {
    if crate::identity::valid_id(node) {
        LOGIN_NODE.get_or_init(|| (node.to_string(), same_person));
    } else if !node.is_empty() {
        elog!("terminal owners off: this node id has an unexpected format");
    }
}

#[cfg(term_host)]
pub(super) fn login_node() -> Option<(String, Vec<String>)> {
    LOGIN_NODE.get().cloned()
}

pub(super) fn stored_node<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(Option::<String>::deserialize(d)?.filter(|node| crate::identity::valid_id(node)))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Outside {
    pid: u32,
    started_ms: u64,
    opened_by: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Talk {
    talk: String,
    opened_by: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct Book {
    #[serde(default)]
    outside: Vec<Outside>,
    #[serde(default)]
    talks: Vec<Talk>,
}

impl Book {
    fn read(file: &Path) -> Result<Book, String> {
        let text = match std::fs::read_to_string(file) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Book::default()),
            Err(e) => return Err(format!("terminal owners unreadable: {e}")),
        };
        let mut book: Book = serde_json::from_str(&text).unwrap_or_else(|e| {
            elog!("terminal owners not valid, starting a new list: {e}");
            Book::default()
        });
        book.outside.retain(|o| crate::identity::valid_id(&o.opened_by));
        book.talks.retain(|t| crate::identity::valid_id(&t.opened_by));
        Ok(book)
    }

    fn owner_of(&self, talk: &str) -> Option<&String> {
        self.talks.iter().find(|t| t.talk == talk).map(|t| &t.opened_by)
    }

    fn outside_opener(&self, pid: u32, started_ms: u64) -> Option<String> {
        self.outside.iter().find(|o| o.pid == pid && o.started_ms.abs_diff(started_ms) <= START_TOLERANCE_MS).map(|o| o.opened_by.clone())
    }

    fn note_outside(&mut self, pid: u32, started_ms: u64, opened_by: String) {
        self.outside.retain(|o| o.pid != pid);
        self.outside.push(Outside { pid, started_ms, opened_by });
    }

    fn learn(&mut self, talk: &str, node: &str) {
        if talk.is_empty() || self.owner_of(talk).is_some_and(|held| held == node) {
            return;
        }
        self.talks.retain(|t| t.talk != talk);
        self.talks.push(Talk { talk: talk.to_string(), opened_by: node.to_string() });
        let extra = self.talks.len().saturating_sub(TALKS_MAX);
        self.talks.drain(..extra);
    }
}

#[derive(Default)]
pub(super) struct Kept {
    book: Option<Book>,
    unsaved: bool,
    unread: bool,
}

impl Kept {
    fn load(&mut self, file: &Path) -> Result<&mut Book, String> {
        if self.book.is_none() {
            let read = Book::read(file);
            if let Err(e) = &read {
                if !std::mem::replace(&mut self.unread, true) {
                    elog!("{e}");
                }
            }
            self.book = Some(read?);
        }
        Ok(self.book.get_or_insert_default())
    }
}

pub(super) enum Found {
    Row { pid: u32, talk: Option<String>, opened_by: Option<String> },
    Outside { pid: u32, talk: Option<String> },
}

impl Found {
    pub(super) fn new(seen: &TermSeen, row: Option<Option<String>>) -> Self {
        let (pid, talk) = (seen.pid, seen.session.clone());
        match row {
            Some(opened_by) => Found::Row { pid, talk, opened_by },
            None => Found::Outside { pid, talk },
        }
    }
}

pub(super) fn env_opened_by(env: &EnvVars, node: Option<&str>) -> EnvVars {
    let mut env = env.clone();
    env.remove(OPENED_BY_ENV);
    env.extend(node.map(|node| (OPENED_BY_ENV.to_string(), node.to_string())));
    env
}

pub(super) fn pi_talk(argv: &[String]) -> Option<String> {
    let file = crate::bridge::engines::pi_adopt::session_arg(argv)?;
    let name = file.rsplit(['/', '\\']).next()?.strip_suffix(".jsonl")?;
    name.rsplit_once('_').map(|(_, id)| id.to_string())
}

impl<R: Runner, F: Fs> TermService<R, F> {
    #[cfg(any(term_host, test))]
    pub(super) fn set_login(&mut self, node: Option<String>) {
        self.login = node;
    }

    #[cfg(any(term_host, test))]
    pub(super) fn set_login_with(&mut self, login: Option<(String, Vec<String>)>) {
        let (node, same_person) = login.unzip();
        self.login = node;
        self.same_person = same_person.unwrap_or_default();
    }

    fn is_me(&self, node: &str) -> bool {
        self.login.as_deref() == Some(node) || self.same_person.iter().any(|n| n == node)
    }

    fn book_file(&self) -> PathBuf {
        self.store.with_file_name(BOOK_FILE)
    }

    fn book(&self) -> Result<Book, String> {
        self.owners.lock().unwrap().load(&self.book_file()).cloned()
    }

    fn edit_book(&self, change: impl FnOnce(&mut Book)) -> Result<(), String> {
        let mut kept = self.owners.lock().unwrap();
        let book = kept.load(&self.book_file())?;
        let before = book.clone();
        change(book);
        let text = serde_json::to_string_pretty(book).map_err(|e| format!("terminal owners not encoded: {e}"))?;
        if *book == before && !kept.unsaved {
            return Ok(());
        }
        let saved = crate::settings::atomic::write(&self.book_file(), text.as_bytes(), crate::settings::atomic::STATE);
        kept.unsaved = saved.is_err();
        saved.map_err(|e| format!("terminal owners not saved: {e}"))
    }

    fn talk_owner(&self, talk: Option<&str>) -> Option<String> {
        talk.and_then(|talk| match self.book() {
            Ok(book) => book.owner_of(talk).cloned(),
            Err(_) => None,
        })
    }

    pub(super) fn opener_of(&self, talk: Option<&str>) -> Option<String> {
        self.talk_owner(talk).filter(|_| self.only_own_since.is_none()).or_else(|| self.login.clone())
    }

    #[cfg(any(term_host, test))]
    pub(super) fn keep_only_own(&mut self, since_ms: u64) {
        self.only_own_since = Some(since_ms);
    }

    pub(crate) fn keeps_only_own(&self) -> bool {
        self.only_own_since.is_some() && self.login.is_some()
    }

    pub(super) fn is_own_row(&self, opened_by: Option<&str>) -> bool {
        !self.keeps_only_own() || opened_by.is_none_or(|by| self.is_me(by))
    }

    pub(super) fn own_rows<'a>(&'a self, inner: &'a Inner) -> impl Iterator<Item = &'a Session> {
        inner.sessions.iter().filter(|s| self.is_own_row(s.opened_by.as_deref()))
    }

    pub(crate) fn is_own_window(&self, os: &dyn switch::Os, pid: u32, talk: Option<&str>) -> bool {
        let Some((login, since_ms)) = self.login.as_deref().zip(self.only_own_since) else { return true };
        let of_talk = || self.talk_owner(talk).unwrap_or_else(|| login.to_string());
        if pid == 0 {
            return self.is_me(&of_talk());
        }
        let Some(started_ms) = os.started_ms(pid) else { return self.is_me(&of_talk()) };
        if let Some(by) = self.settled.lock().unwrap().get(&pid).filter(|(at, _)| at.abs_diff(started_ms) <= START_TOLERANCE_MS).map(|(_, by)| by.clone()) {
            return self.is_me(&by);
        }
        let line: Vec<u32> = std::iter::once(pid).chain(switch::ancestors(&os.processes(), pid)).collect();
        let row = line.iter().find_map(|up| self.row_opener(os, *up));
        let in_row = row.is_some();
        let by = match row {
            Some(by) => by,
            None => match self.book() {
                Ok(book) => match line.iter().find_map(|up| book.outside_opener(*up, os.started_ms(*up)?)) {
                    Some(by) => by,
                    None if started_ms >= since_ms => login.to_string(),
                    None => of_talk(),
                },
                Err(_) => return started_ms >= since_ms,
            },
        };
        {
            let mut settled = self.settled.lock().unwrap();
            settled.retain(|pid, _| os.alive(*pid));
            settled.insert(pid, (started_ms, by.clone()));
        }
        let own = self.is_me(&by);
        if !in_row {
            if let Err(e) = self.edit_book(|book| book.note_outside(pid, started_ms, by)) {
                elog!("{e}");
            }
        }
        own
    }

    pub(super) fn is_own_gui(&self, gui_pid: u32) -> bool {
        if !self.keeps_only_own() {
            return true;
        }
        let others = {
            let g = self.inner.lock().unwrap();
            let theirs = |by: &Option<String>, pid: u32| pid == gui_pid && !self.is_own_row(by.as_deref());
            g.sessions.iter().any(|s| theirs(&s.opened_by, s.window.gui_pid)) || g.parked.iter().any(|t| theirs(&t.opened_by, t.pid))
        };
        let Ok(book) = self.book() else { return false };
        let inside = self.runner.descendants_of(gui_pid);
        !others && !book.outside.iter().any(|o| (o.pid == gui_pid || inside.contains(&o.pid)) && !self.is_own_row(Some(&o.opened_by)))
    }

    pub(super) fn remember_opened(&self, id: &str) {
        let row = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().find(|s| s.id == id).and_then(|s| s.session_id.clone().zip(s.opened_by.clone()))
        };
        let Some((talk, node)) = row else { return };
        if let Err(e) = self.edit_book(|book| book.learn(&talk, &node)) {
            elog!("{e}");
        }
    }

    pub(super) fn adopt_ownerless(&self, terms: &mut [StoreTerm]) {
        for t in terms.iter_mut().filter(|t| t.opened_by.is_none()) {
            t.opened_by = self.talk_owner(t.session_id.as_deref()).or_else(|| self.login.clone());
        }
        let known = terms.iter().filter_map(|t| t.session_id.as_deref().zip(t.opened_by.as_deref()));
        if let Err(e) = self.edit_book(|book| known.for_each(|(talk, node)| book.learn(talk, node))) {
            elog!("{e}");
        }
    }

    pub(crate) fn inherit_talk(&self, old: &str, new: &str) -> Result<(), String> {
        self.edit_book(|book| {
            if let Some(node) = book.owner_of(old).cloned() {
                book.learn(new, &node);
            }
        })
    }

    pub(super) fn note_owners(&self, os: &dyn switch::Os, found: &[Found]) -> Result<(), String> {
        let Some(login) = &self.login else { return Ok(()) };
        let book = self.book()?;
        let in_rows: Vec<u32> = found.iter().filter_map(|f| if let Found::Row { pid, .. } = f { Some(*pid) } else { None }).collect();
        let same = |o: &Outside| os.started_ms(o.pid).map_or_else(|| os.alive(o.pid), |at| at.abs_diff(o.started_ms) <= START_TOLERANCE_MS);
        let mut outside: Vec<Outside> = book.outside.iter().filter(|o| !in_rows.contains(&o.pid) && same(o)).cloned().collect();
        let mut talks: Vec<(String, String)> = Vec::new();
        for f in found {
            let (talk, node) = match f {
                Found::Row { talk, opened_by, .. } => (talk, opened_by.clone()),
                Found::Outside { pid, talk } => {
                    let held = outside.iter().find(|o| o.pid == *pid).map(|o| o.opened_by.clone());
                    let node = held.clone().or_else(|| book.owner_of(talk.as_deref()?).cloned()).unwrap_or_else(|| login.clone());
                    if let Some(started_ms) = os.started_ms(*pid).filter(|_| *pid != 0 && held.is_none()) {
                        outside.push(Outside { pid: *pid, started_ms, opened_by: node.clone() });
                    }
                    (talk, Some(node).filter(|_| talk.as_deref().is_some_and(|t| book.owner_of(t).is_none())))
                }
            };
            talks.extend(talk.clone().zip(node));
        }
        self.edit_book(|now| {
            let added: Vec<Outside> = now.outside.iter().filter(|o| !book.outside.contains(o)).cloned().collect();
            outside.retain(|o| !added.iter().any(|a| a.pid == o.pid));
            outside.extend(added);
            now.outside = outside;
            talks.iter().for_each(|(talk, node)| now.learn(talk, node));
        })
    }
}
