use super::super::config::OPENED_BY_ENV;
use super::*;
use crate::env_table::EnvVars;
use crate::launch::term::term_ident::TermSeen;

const BOOK_FILE: &str = "wezterm-owners.json";
const TALKS_MAX: usize = 1000;
const START_TOLERANCE_MS: u64 = if cfg!(target_os = "linux") { crate::bridge::roster::SAME_PROC_TOLERANCE_MS } else { 0 };

static LOGIN_NODE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

pub(crate) fn set_login_node(node: &str) {
    if crate::identity::valid_id(node) {
        LOGIN_NODE.get_or_init(|| node.to_string());
    } else if !node.is_empty() {
        elog!("terminal owners off: this node id has an unexpected format");
    }
}

#[cfg(term_host)]
pub(super) fn login_node() -> Option<String> {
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
}

impl Kept {
    fn load(&mut self, file: &Path) -> Result<&mut Book, String> {
        if self.book.is_none() {
            self.book = Some(Book::read(file)?);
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

    pub(super) fn opener_of(&self, talk: Option<&str>) -> Option<String> {
        let held = talk.and_then(|talk| match self.book() {
            Ok(book) => book.owner_of(talk).cloned(),
            Err(e) => {
                elog!("{e}");
                None
            }
        });
        held.or_else(|| self.login.clone())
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
            t.opened_by = self.opener_of(t.session_id.as_deref());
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
        self.edit_book(|book| {
            book.outside = outside;
            talks.iter().for_each(|(talk, node)| book.learn(talk, node));
        })
    }
}
