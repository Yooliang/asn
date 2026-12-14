//! 比對與判定：路徑是否落在敏感位置、其他使用者資料夾、核心記憶的例外，以及最後的讀取判定。
use super::*;

// ---- ④ 比對 ----

impl SensitiveRoots {
    /// 寫入判定用：這個位置在環境變數指定的位置裡，而且不在明確放行的資料夾裡
    pub fn env_write_hit(&self, p: &Path, fold_case: bool) -> bool {
        let f = nstr(&p.to_string_lossy());
        let key = |s: &str| if fold_case { s.to_lowercase() } else { s.to_string() };
        let lf = key(&f);
        self.env_roots.iter().any(|r| {
            let r = key(r);
            lf == r || lf.starts_with(&format!("{r}/"))
        }) && !self.exempt(&f)
    }
}

pub(super) fn is_host_key(f: &str) -> bool {
    match f.rsplit_once('/') {
        Some((d, n)) => d == HOST_KEY_DIR && n.starts_with("ssh_host_") && n.ends_with("_key"),
        None => false,
    }
}

pub(super) fn is_ancestor_of(f: &str, root: &str) -> bool {
    root.starts_with(&format!("{f}/"))
}

/// 這個（已正規化的）位置算不算命中：等於或在敏感根底下；遞迴類工具再加上「是敏感根的上層」
pub(super) fn hits(f: &str, tool: ReadTool, roots: &SensitiveRoots) -> bool {
    for r in &roots.roots {
        if f == r || f.starts_with(&format!("{r}/")) {
            return true;
        }
        if tool == ReadTool::Recursive && is_ancestor_of(f, r) {
            return true;
        }
    }
    let recursive = tool == ReadTool::Recursive;
    // 檔名前綴：資料夾底下以前綴開頭的檔
    for (dir, pre) in &roots.prefix_files {
        if f.rsplit_once('/').is_some_and(|(d, n)| d == dir && n.starts_with(pre.as_str())) || (recursive && (f == dir || is_ancestor_of(f, dir))) {
            return true;
        }
    }
    if is_host_key(f) || is_proc_environ(f) || SYSTEM_FILES.contains(&f) {
        return true;
    }
    if recursive && (f == HOST_KEY_DIR || is_ancestor_of(f, HOST_KEY_DIR) || f == "/proc" || is_ancestor_of(f, "/proc") || is_proc_environ_dir(f) || SYSTEM_FILES.iter().any(|s| is_ancestor_of(f, s))) {
        return true;
    }
    other_home_hit(f, tool, roots)
}

/// `/proc/<編號>/environ`，以及執行緒形式 `/proc/<編號>/task/<執行緒編號>/environ`
pub(super) fn is_proc_environ(f: &str) -> bool {
    let Some(rest) = f.strip_prefix("/proc/") else { return false };
    let segs: Vec<&str> = rest.split('/').collect();
    match segs.as_slice() {
        [pid, "environ"] => !pid.is_empty(),
        [pid, "task", tid, "environ"] => !pid.is_empty() && !tid.is_empty(),
        _ => false,
    }
}

/// 底下含環境檔的 /proc 資料夾（遞迴搜尋會掃進去）：`/proc/<編號>`、`/proc/<編號>/task`、`/proc/<編號>/task/<執行緒編號>`
pub(super) fn is_proc_environ_dir(f: &str) -> bool {
    let Some(rest) = f.strip_prefix("/proc/") else { return false };
    let segs: Vec<&str> = rest.split('/').collect();
    match segs.as_slice() {
        [_] => true,
        [pid, "task"] => !pid.is_empty(),
        [pid, "task", tid] => !pid.is_empty() && !tid.is_empty(),
        _ => false,
    }
}

/// 別人的家目錄：`/root`，以及家目錄所在資料夾（`/home`、`C:\Users`…）底下不是自己家的子資料夾（共用的 Public 等不算）
pub(super) fn other_home_hit(f: &str, tool: ReadTool, roots: &SensitiveRoots) -> bool {
    let recursive = tool == ReadTool::Recursive;
    let mine = |p: &str| roots.homes.iter().any(|h| h == p);
    if (f == "/root" || f.starts_with("/root/")) && !mine("/root") {
        return true;
    }
    for parent in &roots.other_home_parents {
        if recursive && (f == parent || is_ancestor_of(f, parent)) {
            return true;
        }
        let Some(rest) = f.strip_prefix(&format!("{parent}/")) else { continue };
        let name = rest.split('/').next().unwrap_or("");
        let home = format!("{parent}/{name}");
        if !name.is_empty() && !SHARED_HOME_NAMES.contains(&name) && !mine(&home) {
            return true;
        }
    }
    false
}

pub(super) fn under_home(f: &str, roots: &SensitiveRoots) -> bool {
    roots.homes.iter().any(|h| f == h || f.starts_with(&format!("{h}/")))
}

/// agy 自己的對話資料夾：裡面的檔放行；對話資料夾本身與 brain 本身只開給單檔與列舉（遞迴搜尋會掃進系統目錄，照擋）
pub(super) fn exempt_brain(f: &str, roots: &SensitiveRoots, base: &Path, tool: ReadTool) -> bool {
    roots.brains.iter().any(|b| {
        inside_agy_conv_dir(&[f.to_string()], b, base)
            || (tool != ReadTool::Recursive && {
                let mut forms = vec![nstr(&b.to_string_lossy())];
                forms.extend(real_path_with(roots.canon, b).map(|r| nstr(&r.to_string_lossy())));
                forms.iter().any(|d| f == d || f.strip_prefix(&format!("{d}/")).is_some_and(valid_conv_id))
            })
    })
}

/// 路徑段含萬用字元（`* ? [ {`）：回傳第一個萬用字元段之前的部分（沒有萬用字元回 None）。前面什麼都沒有就是根或目前資料夾
pub(super) fn wildcard_prefix(c: &str) -> Option<String> {
    let segs: Vec<&str> = c.split(['/', '\\']).collect();
    let i = segs.iter().position(|s| s.contains(['*', '?', '[', '{']))?;
    let prefix = segs[..i].join("/");
    Some(if prefix.is_empty() {
        if c.starts_with(['/', '\\']) { "/".to_string() } else { ".".to_string() }
    } else if prefix.len() == 2 && is_drive(&prefix) {
        format!("{prefix}/")
    } else {
        prefix
    })
}

pub(super) fn join_base(base: &Path, p: &str) -> PathBuf {
    if Path::new(p).is_absolute() || p.starts_with('/') || p.starts_with('\\') { PathBuf::from(p) } else { base.join(p) }
}

/// 這條讀取路徑是不是敏感位置。
/// 每個展開結果各取四種形式比對（字面折疊、原字串的實際位置、折疊後的實際位置），任一命中就擋；
/// agy 自己的對話資料夾（brain/<編號>/，不含系統目錄）例外，且每個命中的形式都要各自符合例外才放行。
/// 解析不了（含展開不了的變數）而字面落在使用者資料夾底下，偏向擋
pub fn is_sensitive_read(path_raw: &str, ctx: &ReadCtx) -> bool {
    read_verdict(path_raw, ctx) != ReadVerdict::Allow
}

/// 同 [`is_sensitive_read`]，但分得出是「落在敏感位置」還是「解析不了而偏向擋」（後者要另記一行 log）
pub fn read_verdict(path_raw: &str, ctx: &ReadCtx) -> ReadVerdict {
    let raw = path_raw.trim();
    if raw.is_empty() {
        return ReadVerdict::Allow;
    }
    // 超長或含換行的路徑欄位：沒辦法逐段判定，偏向擋
    if path_raw.len() > MAX_PATH_LEN || path_raw.contains(['\n', '\r', '\0']) {
        return ReadVerdict::Unresolvable;
    }
    // 層數超過上限、還沒解開的巢狀 JSON 字串（抽取時原樣收進來的）：沒辦法判定，偏向擋
    if container_like(raw) {
        return ReadVerdict::Unresolvable;
    }
    let roots = ctx.roots;
    let hosts: Vec<&str> = roots.local_names.iter().map(String::as_str).collect();
    let mut cands: Vec<String> = vec![];
    let mut failed = false;
    for form in file_url_forms(raw) {
        let (more, bad) = expand(&form, &roots.home_paths, &roots.env);
        failed |= bad;
        for c in more {
            if !cands.contains(&c) {
                cands.push(c);
            }
        }
    }
    let mut literals: Vec<String> = vec![];
    for c0 in cands {
        if cfg!(windows) && (opaque_device_path(&c0, &roots.local_names) || drive_relative(&c0)) {
            return ReadVerdict::Unresolvable;
        }
        let cleaned = if cfg!(windows) { win_clean_with(&c0, &hosts) } else { c0.clone() };
        // 清理過的形式也要看：磁碟機後面不接分隔符的寫法，在接上工作資料夾之前就擋下
        if cfg!(windows) && drive_relative(&cleaned) {
            return ReadVerdict::Unresolvable;
        }
        // 路徑段有萬用字元：取第一個萬用字元之前的部分，照遞迴搜尋判定
        let (c, tool) = match wildcard_prefix(&cleaned) {
            Some(p) => (p, ReadTool::Recursive),
            None => (cleaned.clone(), ctx.tool),
        };
        let joined = join_base(ctx.base, &c);
        let has_dotdot = joined.components().any(|x| matches!(x, Component::ParentDir));
        let folded = resolve(ctx.base, &c);
        let canon_joined = (roots.canon)(&joined);
        // （形式, 可不可以套 brain 例外）
        let mut forms: Vec<(String, bool)> = vec![(nstr(&folded.to_string_lossy()), !has_dotdot)];
        if let Ok(p) = &canon_joined {
            forms.push((nstr(&p.to_string_lossy()), true));
        }
        // 展開後的原字串（沒做過任何清理）也直接解一次
        if cleaned != c0 && wildcard_prefix(&c0).is_none() {
            if let Ok(p) = (roots.canon)(&join_base(ctx.base, &c0)) {
                forms.push((nstr(&p.to_string_lossy()), true));
            }
        }
        match real_path_with(roots.canon, &folded) {
            Some(p) => {
                if roots.hardlink_hit(&p) {
                    return ReadVerdict::Sensitive;
                }
                forms.push((nstr(&p.to_string_lossy()), !has_dotdot));
            }
            None => failed = true,
        }
        literals.push(nstr(&folded.to_string_lossy()));
        literals.push(nstr(&joined.to_string_lossy()));
        for (f, may_exempt) in &forms {
            if hits(f, tool, roots) && !(*may_exempt && (roots.exempt(f) || exempt_brain(f, roots, ctx.base, tool))) {
                return ReadVerdict::Sensitive;
            }
        }
    }
    if failed && literals.iter().any(|l| under_home(l, roots)) { ReadVerdict::Unresolvable } else { ReadVerdict::Allow }
}
