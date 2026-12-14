use super::*;

const MAX_ENTRIES: usize = 4096;
const MAX_DEPTH: usize = 8;

#[cfg(unix)]
fn id_of(m: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (m.dev(), m.ino())
}

#[cfg(unix)]
fn linked(m: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    m.is_file() && m.nlink() > 1
}

#[cfg(unix)]
pub fn multi_linked(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| linked(&m))
}

#[cfg(not(unix))]
pub fn multi_linked(_p: &Path) -> bool {
    false
}

#[cfg(unix)]
impl SensitiveRoots {
    pub fn hardlink_hit(&self, p: &Path) -> bool {
        self.hardlink_hit_within(p, MAX_ENTRIES)
    }

    pub(super) fn hardlink_hit_within(&self, p: &Path, cap: usize) -> bool {
        let Ok(m) = std::fs::symlink_metadata(p) else { return false };
        if !linked(&m) {
            return false;
        }
        let want = id_of(&m);
        self.roots.iter().chain(self.env_roots.iter()).any(|r| self.root_has(Path::new(r), p, want, cap))
            || self.prefix_files.iter().any(|(dir, pre)| self.prefixed_has(Path::new(dir), pre, p, want, cap))
    }

    fn prefixed_has(&self, dir: &Path, pre: &str, p: &Path, want: (u64, u64), cap: usize) -> bool {
        let Ok(rd) = std::fs::read_dir(dir) else { return false };
        rd.flatten().take(cap).any(|e| {
            let path = e.path();
            let named = e.file_name().to_string_lossy().starts_with(pre);
            let meta = std::fs::symlink_metadata(&path);
            named && path != p && !self.exempt(&nstr(&path.to_string_lossy())) && meta.is_ok_and(|m| m.is_file() && id_of(&m) == want)
        })
    }

    fn root_has(&self, root: &Path, p: &Path, want: (u64, u64), cap: usize) -> bool {
        let mut queue: std::collections::VecDeque<(PathBuf, usize)> = std::collections::VecDeque::from([(root.to_path_buf(), 0)]);
        let mut seen = 0usize;
        while let Some((q, depth)) = queue.pop_front() {
            seen += 1;
            if seen > cap {
                elog!("硬連結比對：{} 底下項目太多，這次只比到前 {cap} 個", root.display());
                return false;
            }
            let Ok(meta) = std::fs::symlink_metadata(&q) else { continue };
            if id_of(&meta).0 != want.0 || self.exempt(&nstr(&q.to_string_lossy())) {
                continue;
            }
            if meta.is_file() && id_of(&meta) == want && q != p {
                return true;
            }
            if meta.is_dir() && depth < MAX_DEPTH {
                if let Ok(rd) = std::fs::read_dir(&q) {
                    queue.extend(rd.flatten().map(|e| (e.path(), depth + 1)));
                }
            }
        }
        false
    }
}

#[cfg(not(unix))]
impl SensitiveRoots {
    pub fn hardlink_hit(&self, _p: &Path) -> bool {
        false
    }
}
