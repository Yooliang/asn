use crate::ledger_files::sync_dir;
use crate::private_fs;
use serde::Serialize;
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const STAGING_SUFFIX: &str = ".migrating";

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    AlreadyNew,
    Fresh,
    NothingToCopy,
    Copied { files: usize, bytes: u64, links: Vec<String> },
    Blocked(String),
    Failed(String),
}

pub fn choose(outcome: &Outcome, old: &Path, new: &Path) -> PathBuf {
    match outcome {
        Outcome::Blocked(_) | Outcome::Failed(_) => old.to_path_buf(),
        _ => new.to_path_buf(),
    }
}

pub fn staging_of(new: &Path) -> PathBuf {
    let mut n = new.file_name().map(|s| s.to_os_string()).unwrap_or_default();
    n.push(STAGING_SUFFIX);
    new.with_file_name(n)
}

pub type Skip<'a> = &'a dyn Fn(&str) -> bool;
pub type Copier<'a> = &'a dyn Fn(&Path, &Path) -> io::Result<u64>;

pub struct Job<'a> {
    pub old: &'a Path,
    pub new: &'a Path,
    pub marker: &'a str,
    pub skip: Skip<'a>,
}

#[derive(Debug, PartialEq, Eq)]
struct Seen {
    rel: String,
    size: u64,
    changed: Option<SystemTime>,
}

fn list_tree(root: &Path, skip: Skip) -> io::Result<Vec<Seen>> {
    list_with_links(root, skip).map(|(files, _)| files)
}

fn list_with_links(root: &Path, skip: Skip) -> io::Result<(Vec<Seen>, Vec<String>)> {
    let (mut files, mut links) = (Vec::new(), Vec::new());
    let mut stack: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        for e in fs::read_dir(&dir)? {
            let e = e?;
            let name = e.file_name().to_string_lossy().to_string();
            let rel = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            let kind = e.file_type()?;
            if skip(&rel) {
                continue;
            } else if kind.is_symlink() {
                links.push(rel);
            } else if kind.is_dir() {
                stack.push((e.path(), rel));
            } else if kind.is_file() {
                let m = e.metadata()?;
                files.push(Seen { rel, size: m.len(), changed: m.modified().ok() });
            }
        }
    }
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    links.sort();
    Ok((files, links))
}

pub fn newest_ms(root: &Path, skip: Skip) -> io::Result<Option<u64>> {
    let ms = |t: SystemTime| t.duration_since(SystemTime::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64);
    Ok(list_tree(root, skip)?.iter().filter_map(|f| f.changed.and_then(ms)).max())
}

pub fn copy_synced(from: &Path, to: &Path) -> io::Result<u64> {
    let mut src = fs::File::open(from)?;
    let meta = src.metadata()?;
    let mut dst = fs::OpenOptions::new().write(true).create_new(true).open(to)?;
    let n = io::copy(&mut src, &mut dst)?;
    if let Ok(t) = meta.modified() {
        dst.set_modified(t)?;
    }
    dst.sync_all()?;
    drop(dst);
    fs::set_permissions(to, meta.permissions())?;
    Ok(n)
}

fn copy_listing(src: &Path, dst: &Path, files: &[Seen], copier: Copier) -> io::Result<()> {
    private_fs::create_dir_all(dst)?;
    let mut dirs = BTreeSet::from([dst.to_path_buf()]);
    for f in files {
        let to = dst.join(&f.rel);
        for dir in to.ancestors().skip(1).take_while(|d| *d != dst) {
            private_fs::create_dir_all(dir)?;
            dirs.insert(dir.to_path_buf());
        }
        copier(&src.join(&f.rel), &to)?;
    }
    dirs.iter().try_for_each(|d| sync_dir(d))
}

#[derive(Serialize)]
struct MarkerBody<'a> {
    from: &'a str,
    to: &'a str,
    at: u64,
    files: usize,
    bytes: u64,
}

fn sizes(files: &[Seen]) -> Vec<(&str, u64)> {
    files.iter().map(|f| (f.rel.as_str(), f.size)).collect()
}

fn fill(job: &Job, staging: &Path, files: &[Seen], copier: Copier, now_secs: u64) -> Result<u64, String> {
    let Job { old, new, marker, skip } = job;
    copy_listing(old, staging, files, copier).map_err(|e| format!("copy failed: {e}"))?;
    let got = list_tree(staging, &|_| false).map_err(|e| format!("check failed: {e}"))?;
    if sizes(&got) != sizes(files) {
        return Err("the copy does not match the old folder".into());
    }
    if list_tree(old, skip).map_err(|e| format!("check failed: {e}"))? != files {
        return Err("the old folder changed while it was being copied".into());
    }
    let bytes: u64 = files.iter().map(|f| f.size).sum();
    let body = MarkerBody { from: &old.to_string_lossy(), to: &new.to_string_lossy(), at: now_secs, files: files.len(), bytes };
    let text = serde_json::to_string_pretty(&body).map_err(|e| format!("marker: {e}"))?;
    private_fs::write_private(&staging.join(marker), format!("{text}\n").as_bytes()).map_err(|e| format!("marker not written: {e}"))?;
    sync_dir(staging).map_err(|e| format!("marker not written: {e}"))?;
    fs::rename(staging, new).map_err(|e| format!("the finished copy could not be put in place: {e}"))?;
    if let Some(Err(e)) = new.parent().map(sync_dir) {
        elog!("[ASN] a copied folder is in place, but the disk did not confirm it: {e}");
    }
    Ok(bytes)
}

pub fn carry_dir(job: &Job, busy: &dyn Fn() -> Option<String>, copier: Copier, now_secs: u64) -> Outcome {
    if job.new.exists() {
        return Outcome::AlreadyNew;
    }
    if !job.old.is_dir() {
        return Outcome::Fresh;
    }
    let (files, links) = match list_with_links(job.old, job.skip) {
        Ok((files, _)) if files.is_empty() => return Outcome::NothingToCopy,
        Ok(found) => found,
        Err(e) => return Outcome::Failed(format!("cannot read the old folder: {e}")),
    };
    if let Some(why) = busy() {
        return Outcome::Blocked(why);
    }
    let staging = staging_of(job.new);
    if staging.exists() {
        if let Err(e) = fs::remove_dir_all(&staging) {
            return Outcome::Failed(format!("cannot clear the last unfinished copy: {e}"));
        }
    }
    match fill(job, &staging, &files, copier, now_secs) {
        Ok(bytes) => Outcome::Copied { files: files.len(), bytes, links },
        Err(why) => {
            if let Err(e) = fs::remove_dir_all(&staging) {
                elog!("[ASN] an unfinished copy stays until the next start: {e}");
            }
            Outcome::Failed(why)
        }
    }
}
