use super::{modules_of, NpmTool};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io;
use std::path::{Path, PathBuf};

fn note(home: &Path, tool: &str) -> PathBuf {
    home.join(format!("npm-{tool}.json"))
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

fn sum_of(exe: &Path, dir: &Path) -> io::Result<String> {
    let mut all = vec![];
    walk(dir, &mut all)?;
    all.sort();
    let mut sum = Sha256::new();
    for path in std::iter::once(exe.to_path_buf()).chain(all) {
        let mut one = Sha256::new();
        if path.symlink_metadata()?.file_type().is_symlink() {
            one.update(std::fs::read_link(&path)?.to_string_lossy().as_bytes());
        } else {
            io::copy(&mut std::fs::File::open(&path)?, &mut one)?;
        }
        sum.update(path.strip_prefix(dir).unwrap_or(&path).to_string_lossy().as_bytes());
        sum.update([0]);
        sum.update(one.finalize());
    }
    Ok(crate::hex_lower::hex_of(&sum.finalize()))
}

fn dir_of(npm: &NpmTool, exe: &Path) -> PathBuf {
    npm.package.split('/').fold(modules_of(exe), |p, s| p.join(s))
}

pub fn keep(home: &Path, npm: &NpmTool, exe: &Path) -> io::Result<()> {
    let sum = sum_of(exe, &dir_of(npm, exe))?;
    std::fs::create_dir_all(home)?;
    std::fs::write(note(home, npm.tool), json!({ "exe": exe, "sum": sum }).to_string())
}

pub fn noted(home: &Path, tool: &str) -> Option<(PathBuf, String)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(note(home, tool)).ok()?).ok()?;
    let exe = PathBuf::from(v["exe"].as_str()?);
    exe.is_file().then(|| Some((exe, v["sum"].as_str()?.to_string())))?
}

pub fn unchanged(home: &Path, npm: &NpmTool) -> Option<PathBuf> {
    let (exe, sum) = noted(home, npm.tool)?;
    (sum_of(&exe, &dir_of(npm, &exe)).ok()? == sum).then_some(exe)
}

#[cfg(test)]
#[path = "kept_tests.rs"]
mod tests;
