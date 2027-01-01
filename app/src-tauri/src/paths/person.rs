use crate::carry::{self, carry_dir, copy_synced, Copier, Job, Outcome};
use crate::{file_lock, heartbeat, identity, people, private_fs};
use std::fs;
use std::path::{Path, PathBuf};

pub const OLD_FILES_OWNER: &str = "old-files-owner";
const MARKER: &str = ".moved-to-person.json";
const LEDGER: &str = "ledger";
const HANDOFF: &str = "handoff";
const INBOX: &str = "inbox";
const MOVED: [&str; 3] = [LEDGER, HANDOFF, INBOX];
const FOLLOWS: [&str; 4] = [HANDOFF, INBOX, "agents.json", "launcher.json"];

pub struct Person {
    home: PathBuf,
    node: String,
    before: Vec<String>,
    old_handoff: PathBuf,
}

fn passing(rel: &str) -> bool {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.ends_with(".lock") || private_fs::is_leftover(name) || name.starts_with(".write-check.")
}

fn node_in(file: &Path) -> Option<String> {
    Some(fs::read_to_string(file).ok()?.trim().to_string()).filter(|n| !n.is_empty())
}

fn owner_of(home: &Path) -> Option<String> {
    node_in(&home.join(OLD_FILES_OWNER))
}

pub fn files_split(home: &Path) -> bool {
    owner_of(home).is_some()
}

pub fn left_behind(now: &Path) -> Option<PathBuf> {
    let (item, work) = (now.file_name()?, now.parent()?);
    let node = work.file_name()?.to_str()?.strip_prefix("machine-")?;
    let home = work.parent()?;
    let old = home.join(item);
    (owner_of(home).as_deref() == Some(node) && old.exists()).then_some(old)
}

fn person_here() -> Person {
    let home = crate::home::resolve();
    Person::of(&home.primary, &identity::node_now(&home).unwrap_or_default())
}

pub fn here(item: &str) -> PathBuf {
    person_here().place(item)
}

pub fn own_here(item: &str) -> PathBuf {
    person_here().own(item)
}

pub fn home_here(item: &str) -> PathBuf {
    parent(&here(item))
}

fn parent(place: &Path) -> PathBuf {
    place.parent().unwrap_or(place).to_path_buf()
}

impl Person {
    pub fn of(home: &Path, node: &str) -> Person {
        let old_handoff = if cfg!(test) { home.join(HANDOFF) } else { crate::home::system_item(&identity::home_dir(), HANDOFF) };
        let mut before = people::same_person(home, node);
        before.retain(|n| n != node);
        Person { home: home.to_path_buf(), node: node.to_string(), before, old_handoff }
    }

    fn work(&self) -> PathBuf {
        identity::work_dir(&self.home, &self.node)
    }

    fn old(&self, item: &str) -> PathBuf {
        if item == HANDOFF { self.old_handoff.clone() } else { self.home.join(item) }
    }

    fn old_owner(&self) -> String {
        owner_of(&self.home).or_else(|| node_in(&self.home.join("node"))).unwrap_or_else(|| self.node.clone())
    }

    fn olds(&self, item: &str) -> Vec<PathBuf> {
        let (owner, before) = (self.old_owner(), if FOLLOWS.contains(&item) { &self.before[..] } else { &[] });
        let mut olds: Vec<PathBuf> = before.iter().map(|n| identity::work_dir(&self.home, n).join(item)).collect();
        if owner == self.node || before.contains(&owner) {
            olds.push(self.old(item));
        }
        olds.retain(|p| p.exists());
        olds
    }

    pub fn place(&self, item: &str) -> PathBuf {
        let mine = self.own(item);
        if mine.exists() { mine } else { self.olds(item).into_iter().next().unwrap_or(mine) }
    }

    fn own(&self, item: &str) -> PathBuf {
        if self.node.is_empty() { self.old(item) } else { self.work().join(item) }
    }

    pub fn home_of(&self, item: &str) -> PathBuf {
        parent(&self.place(item))
    }

    fn claim(&self) -> std::io::Result<()> {
        if owner_of(&self.home).is_some() {
            return Ok(());
        }
        let file = self.home.join(OLD_FILES_OWNER);
        let text = format!("{}\n", self.old_owner());
        if !private_fs::write_private_new(&file, text.as_bytes())? && owner_of(&self.home).is_none() {
            private_fs::write_private(&file, text.as_bytes())?;
        }
        Ok(())
    }

    fn in_use(&self, now: u64) -> Option<String> {
        let me = std::process::id();
        std::iter::once(&self.node).chain(&self.before).map(|n| identity::work_dir(&self.home, n)).find_map(|work| {
            #[cfg(desktop)]
            if let Some(pid) = crate::bridge::lock::foreign_holder(&work, me, crate::bridge::lock::holder_alive(&work)) {
                return Some(format!("another ASN is receiving mail (pid {pid})"));
            }
            crate::datadir::other_asn_alive(&work, me, now, heartbeat::stale_ms(), heartbeat::pid_alive, |_| None).map(|h| format!("a window is receiving its own mail (pid {})", h.pid))
        })
    }

    pub fn move_in(&self, now: u64) -> Vec<String> {
        self.move_with(&|| self.in_use(now), &copy_synced, now)
    }

    fn move_with(&self, busy: &dyn Fn() -> Option<String>, copier: Copier, now: u64) -> Vec<String> {
        if self.node.is_empty() {
            return vec![];
        }
        if let Err(e) = self.claim() {
            return vec![format!("personal files not moved: cannot note whose the old ones are: {e}")];
        }
        if MOVED.iter().all(|item| self.olds(item).is_empty()) {
            return vec![];
        }
        let ready = private_fs::create_dir_all(&self.work()).and_then(|_| file_lock::exclusive(&self.work().join("person-move.lock")));
        let _alone = match ready {
            Ok(held) => held,
            Err(e) => return vec![format!("personal files not moved: the folder cannot be written: {e}")],
        };
        MOVED.iter().flat_map(|item| self.move_one(item, busy, copier, now)).collect()
    }

    fn move_one(&self, item: &str, busy: &dyn Fn() -> Option<String>, copier: Copier, now: u64) -> Vec<String> {
        let (olds, new) = (self.olds(item), self.work().join(item));
        let Some(old) = olds.first() else { return vec![] };
        let mut writer = None;
        let done = if item == LEDGER && old.is_dir() && !new.exists() {
            match file_lock::try_exclusive(&old.join("node.writer.lock")) {
                Ok(Some(held)) => {
                    writer = Some(held);
                    None
                }
                Ok(None) => Some(Outcome::Blocked("another program is writing it".into())),
                Err(e) => Some(Outcome::Failed(format!("cannot lock it: {e}"))),
            }
        } else {
            None
        };
        let done = done.unwrap_or_else(|| carry_dir(&Job { old, new: &new, marker: MARKER, skip: &passing }, busy, copier, now / 1000));
        drop(writer);
        match done {
            Outcome::Copied { files, bytes, links } => {
                let left = if links.is_empty() { String::new() } else { format!("; links are not copied: {}", links.join(", ")) };
                vec![format!("{item} copied into this person's folder ({files} files, {bytes} bytes); the old one stays{left}")]
            }
            Outcome::Blocked(why) => vec![format!("{item} not moved, the old one stays in use until the next start: {why}")],
            Outcome::Failed(why) => vec![format!("{item} failed to move, the old one stays in use until the next start: {why}")],
            #[cfg(desktop)]
            Outcome::AlreadyNew if item == INBOX => olds.iter().filter_map(|old| self.late_mails(old, &new, busy)).collect(),
            Outcome::AlreadyNew => olds.iter().filter(|old| self.newer_at_old(old, &new)).map(|_| format!("{item}: the old folder has newer files, probably from an older version; they are not merged")).collect(),
            Outcome::Fresh | Outcome::NothingToCopy => vec![],
        }
    }

    #[cfg(desktop)]
    fn late_mails(&self, old: &Path, new: &Path, busy: &dyn Fn() -> Option<String>) -> Option<String> {
        if !old.is_dir() || busy().is_some() {
            return None;
        }
        match crate::inbox_mode::add_missing(old, new) {
            Ok(0) => None,
            Ok(n) => Some(format!("{INBOX}: {n} lines an older version left in the old folder were added")),
            Err(e) => Some(format!("{INBOX}: what an older version left in the old folder could not be added, the next start tries again: {e}")),
        }
    }

    fn newer_at_old(&self, old: &Path, new: &Path) -> bool {
        let moved = fs::metadata(new.join(MARKER)).and_then(|m| m.modified()).ok();
        let moved = moved.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
        old.is_dir() && matches!(carry::newest_ms(old, &passing), Ok(Some(at)) if at > moved)
    }
}

#[path = "person_tests.rs"]
#[cfg(test)]
mod tests;
