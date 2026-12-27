use super::*;

#[derive(Debug, Default, PartialEq)]
pub struct KeepOut {
    pub paths: Vec<String>,
    pub unlisted: usize,
}

fn shown(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let s = match s.strip_prefix("//?/UNC/") {
        Some(rest) => format!("//{rest}"),
        None => s.strip_prefix("//?/").map(str::to_string).unwrap_or(s),
    };
    if s.len() > 1 { s.trim_end_matches('/').to_string() } else { s }
}

fn children(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut out = std::fs::read_dir(dir)?.map(|e| e.map(|e| e.path())).collect::<io::Result<Vec<_>>>()?;
    out.sort();
    Ok(out)
}

impl SensitiveRoots {
    pub fn keep_out(&self) -> KeepOut {
        let mut open = self.exempt_dirs.clone();
        for b in &self.brains {
            push_forms(&mut open, b, self.canon);
        }
        let mut whole = vec![];
        let mut split = vec![];
        let mut unlisted = 0;
        for p in self.listed.iter().flat_map(|p| [Some(p.clone()), real_path_with(self.canon, p)]).flatten() {
            self.shut(&p, &open, &mut whole, &mut split, &mut unlisted);
        }
        for (dir, prefix) in self.home_paths.iter().flat_map(|h| PREFIX_HOME_FILES.map(|(d, p)| (h.join(d), p))) {
            whole.push(shown(&dir.join(prefix)));
            whole.push(shown(&dir.join(format!("{prefix}.toml"))));
            match children(&dir) {
                Ok(c) => split.extend(c.iter().filter(|p| p.file_name().is_some_and(|n| nstr(&n.to_string_lossy()).starts_with(prefix))).map(|p| shown(p))),
                Err(e) => unlisted += usize::from(e.kind() != io::ErrorKind::NotFound),
            }
        }
        if cfg!(unix) {
            whole.extend(SYSTEM_FILES.map(String::from));
        }
        let mut paths: Vec<String> = vec![];
        for p in whole.into_iter().chain(split) {
            if !paths.contains(&p) {
                paths.push(p);
            }
        }
        KeepOut { paths, unlisted }
    }

    fn shut(&self, p: &Path, open: &[String], whole: &mut Vec<String>, split: &mut Vec<String>, unlisted: &mut usize) {
        let (n, holds) = (nstr(&p.to_string_lossy()), |n: &str| open.iter().any(|o| o.starts_with(&format!("{n}/"))));
        if open.contains(&n) {
            return;
        }
        if !holds(&n) {
            whole.push(shown(p));
            return;
        }
        let mut todo = vec![p.to_path_buf()];
        while let Some(dir) = todo.pop() {
            let inside = match children(&dir) {
                Ok(c) => c,
                Err(e) => {
                    *unlisted += usize::from(e.kind() != io::ErrorKind::NotFound);
                    continue;
                }
            };
            for c in inside {
                let n = nstr(&c.to_string_lossy());
                if open.contains(&n) {
                    continue;
                }
                if holds(&n) {
                    todo.push(c);
                } else {
                    split.push(shown(&c));
                }
            }
        }
    }
}
