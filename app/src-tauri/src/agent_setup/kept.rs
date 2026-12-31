use crate::settings::atomic;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io;
use std::path::{Path, PathBuf};

fn note(home: &Path, tool: &str) -> PathBuf {
    home.join(format!("kept-{tool}"))
}

fn walk(dir: &Path, all: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            walk(&entry.path(), all)?;
        } else {
            all.push(entry.path());
        }
    }
    Ok(())
}

fn sum_of(exe: &Path, dir: Option<&Path>) -> io::Result<String> {
    let mut all = vec![];
    dir.map_or(Ok(()), |d| walk(d, &mut all))?;
    all.sort();
    let mut sum = Sha256::new();
    for path in std::iter::once(exe.to_path_buf()).chain(all) {
        let mut one = Sha256::new();
        if dir.is_some() && path.symlink_metadata()?.file_type().is_symlink() {
            one.update(std::fs::read_link(&path)?.to_string_lossy().as_bytes());
        } else {
            io::copy(&mut std::fs::File::open(&path)?, &mut one)?;
        }
        sum.update(dir.and_then(|d| path.strip_prefix(d).ok()).unwrap_or(&path).to_string_lossy().as_bytes());
        sum.update([0]);
        sum.update(one.finalize());
    }
    Ok(crate::hex_lower::hex_of(&sum.finalize()))
}

pub fn keep(home: &Path, tool: &str, exe: &Path, dir: Option<&Path>) -> io::Result<()> {
    let sum = sum_of(exe, dir)?;
    atomic::write(&note(home, tool), json!({ "exe": exe, "dir": dir, "sum": sum }).to_string().as_bytes(), atomic::STATE)
}

fn noted(home: &Path, tool: &str) -> Option<(PathBuf, Option<PathBuf>, String)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(note(home, tool)).ok()?).ok()?;
    Some((v["exe"].as_str()?.into(), v["dir"].as_str().map(PathBuf::from), v["sum"].as_str()?.into()))
}

fn has(home: &Path, tool: &str) -> bool {
    noted(home, tool).is_some_and(|(exe, ..)| exe.is_file())
}

pub fn unchanged(home: &Path, tool: &str) -> Option<PathBuf> {
    let (exe, dir, sum) = noted(home, tool)?;
    (sum_of(&exe, dir.as_deref()).ok()? == sum).then_some(exe)
}

pub fn here() -> PathBuf {
    crate::identity::relay_home().join("setup")
}

pub fn unchanged_here(tool: &str) -> Option<PathBuf> {
    unchanged(&here(), tool)
}

pub fn has_here(tool: &str) -> bool {
    has(&here(), tool)
}

#[cfg(test)]
#[path = "kept_tests.rs"]
mod tests;
