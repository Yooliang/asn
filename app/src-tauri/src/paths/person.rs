use crate::carry::{self, carry_dir, copy_synced, Copier, Job, Outcome};
use crate::{file_lock, heartbeat, identity, private_fs};
use std::fs;
use std::path::{Path, PathBuf};

pub const OLD_FILES_OWNER: &str = "old-files-owner";
const MARKER: &str = ".moved-to-person.json";
const LEDGER: &str = "ledger";
const HANDOFF: &str = "handoff";
const MOVED: [(&str, &str); 3] = [(LEDGER, "訊息帳本"), (HANDOFF, "往來記錄"), ("inbox", "收件匣")];

pub struct Person {
    home: PathBuf,
    node: String,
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
        Person { home: home.to_path_buf(), node: node.to_string(), old_handoff }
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

    fn old_is_mine(&self) -> bool {
        self.old_owner() == self.node
    }

    pub fn place(&self, item: &str) -> PathBuf {
        let (old, mine) = (self.old(item), self.own(item));
        if !mine.exists() && old.exists() && self.old_is_mine() { old } else { mine }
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
        let (work, me) = (self.work(), std::process::id());
        #[cfg(desktop)]
        if let Some(pid) = crate::bridge::lock::foreign_holder(&work, me, crate::bridge::lock::holder_alive(&work)) {
            return Some(format!("另一個 ASN 還在收信（pid {pid}）"));
        }
        crate::datadir::other_asn_alive(&work, me, now, heartbeat::stale_ms(), heartbeat::pid_alive, |_| None).map(|h| format!("「{}」還在自己收信（pid {}）", h.name, h.pid))
    }

    pub fn move_in(&self, now: u64) -> Vec<String> {
        self.move_with(&|| self.in_use(now), &copy_synced, now)
    }

    fn move_with(&self, busy: &dyn Fn() -> Option<String>, copier: Copier, now: u64) -> Vec<String> {
        if self.node.is_empty() {
            return vec![];
        }
        if let Err(e) = self.claim() {
            return vec![format!("個人的檔案這次不搬：記不下舊位置是誰的：{e}")];
        }
        if !self.old_is_mine() {
            return vec![];
        }
        let ready = private_fs::create_dir_all(&self.work()).and_then(|_| file_lock::try_exclusive(&self.work().join("person-move.lock")));
        let _alone = match ready {
            Ok(Some(held)) => held,
            Ok(None) => return vec!["個人的檔案這次不搬：另一個 ASN 正在搬".into()],
            Err(e) => return vec![format!("個人的檔案這次不搬：工作資料夾寫不進去：{e}")],
        };
        MOVED.iter().filter_map(|(item, label)| self.move_one(item, label, busy, copier, now)).collect()
    }

    fn move_one(&self, item: &str, label: &str, busy: &dyn Fn() -> Option<String>, copier: Copier, now: u64) -> Option<String> {
        let (old, new) = (self.old(item), self.work().join(item));
        let mut writer = None;
        let done = if item == LEDGER && old.is_dir() && !new.exists() {
            match file_lock::try_exclusive(&old.join("node.writer.lock")) {
                Ok(Some(held)) => {
                    writer = Some(held);
                    None
                }
                Ok(None) => Some(Outcome::Blocked("還有程式在寫舊的帳本".into())),
                Err(e) => Some(Outcome::Failed(format!("鎖不住舊的帳本：{e}"))),
            }
        } else {
            None
        };
        let done = done.unwrap_or_else(|| carry_dir(&Job { old: &old, new: &new, marker: MARKER, skip: &passing }, busy, copier, now / 1000));
        drop(writer);
        match done {
            Outcome::Copied { files, bytes } => Some(format!("{label}已複製到個人資料夾（{files} 個檔、{bytes} 位元組），舊位置那份留著")),
            Outcome::Blocked(why) => Some(format!("{label}這次不搬，照用舊位置，下次開啟再試：{why}")),
            Outcome::Failed(why) => Some(format!("{label}沒搬成，照用舊位置，下次開啟再試：{why}")),
            Outcome::AlreadyNew => self.newer_at_old(&old, &new).then(|| format!("{label}用的是個人資料夾那份；舊位置有比較新的內容（多半是裝回舊版時寫的），沒有併過來")),
            Outcome::Fresh | Outcome::NothingToCopy => None,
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
