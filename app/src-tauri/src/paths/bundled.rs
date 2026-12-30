use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const PRODUCT: &str = "ASN";

fn locate(exe_dir: &Path, folder: &str) -> PathBuf {
    let beside = exe_dir.join(folder);
    if beside.is_dir() || cfg!(windows) {
        return beside;
    }
    let packed = exe_dir.parent().map(|p| p.join("lib").join(PRODUCT).join(folder)).filter(|p| p.is_dir());
    packed.unwrap_or(beside)
}

fn read_tree(root: &Path) -> std::io::Result<BTreeMap<PathBuf, Vec<u8>>> {
    let mut out = BTreeMap::new();
    let mut dirs = vec![root.to_path_buf()];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d)? {
            let p = e?.path();
            if p.is_dir() {
                dirs.push(p);
            } else {
                out.insert(p.strip_prefix(root).map_err(std::io::Error::other)?.to_path_buf(), std::fs::read(&p)?);
            }
        }
    }
    Ok(out)
}

include!(concat!(env!("OUT_DIR"), "/bundled_files.rs"));

fn packed_of(files: &[(&str, &[u8])], folder: &str) -> BTreeMap<PathBuf, Vec<u8>> {
    files.iter().filter_map(|(to, bytes)| Some((PathBuf::from(to.strip_prefix(folder)?.strip_prefix('/')?), bytes.to_vec()))).collect()
}

fn mirror(src: &Path, dst: &Path) -> std::io::Result<()> {
    mirror_tree(&read_tree(src)?, dst)
}

fn mirror_tree(want: &BTreeMap<PathBuf, Vec<u8>>, dst: &Path) -> std::io::Result<()> {
    if read_tree(dst).is_ok_and(|have| have == *want) {
        return Ok(());
    }
    let fresh = dst.with_extension(format!("new-{}", std::process::id()));
    if fresh.exists() {
        std::fs::remove_dir_all(&fresh)?;
    }
    for (rel, bytes) in want {
        let to = fresh.join(rel);
        std::fs::create_dir_all(to.parent().unwrap_or(&fresh))?;
        std::fs::write(&to, bytes)?;
    }
    if dst.exists() {
        std::fs::remove_dir_all(dst)?;
    }
    std::fs::rename(&fresh, dst)
}

fn settled(found: PathBuf, keep_in: Option<PathBuf>) -> PathBuf {
    let Some(dst) = keep_in.filter(|_| found.is_dir()) else { return found };
    match mirror(&found, &dst) {
        Ok(()) => dst,
        Err(e) => {
            elog!("安裝檔附的檔案沒有複製成功（{}）：{e}", dst.display());
            found
        }
    }
}

fn keep_in(from_image: bool, base: Option<PathBuf>, folder: &str) -> Option<PathBuf> {
    base.filter(|_| from_image).map(|b| b.join(PRODUCT).join("bundled").join(folder))
}

static UNPACKING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn unpacked(want: &BTreeMap<PathBuf, Vec<u8>>, dst: PathBuf) -> Option<PathBuf> {
    if want.is_empty() {
        return None;
    }
    let _one = UNPACKING.lock().unwrap_or_else(|e| e.into_inner());
    match mirror_tree(want, &dst) {
        Ok(()) => Some(dst),
        Err(e) => {
            elog!("執行檔裡附的檔案沒有放出來（{}）：{e}", dst.display());
            None
        }
    }
}

fn resolve(exe_dir: &Path, folder: &str, packed: &[(&str, &[u8])], base: Option<PathBuf>, from_image: bool, unpack_root: &Path) -> PathBuf {
    let found = locate(exe_dir, folder);
    if found.is_dir() {
        return settled(found, keep_in(from_image, base, folder));
    }
    unpacked(&packed_of(packed, folder), unpack_root.join("bundled").join(folder)).unwrap_or(found)
}

fn resolve_packed(exe_dir: &Path, folder: &str, base: Option<PathBuf>, from_image: bool, unpack_root: &Path) -> PathBuf {
    resolve(exe_dir, folder, PACKED, base, from_image, unpack_root)
}

pub fn dir(folder: &str) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(resolve_packed(exe.parent()?, folder, crate::launch::mux::default_base(), crate::appimage::running(), &crate::identity::relay_home()))
}

#[cfg(test)]
#[path = "bundled_tests.rs"]
mod tests;
