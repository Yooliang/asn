//! 清單的建立與路徑展開：把清單展成實際路徑，處理環境變數與 file:// 網址。
use super::*;

impl SensitiveRoots {
    /// homes：agy 環境的家目錄＋這台電腦實際的使用者資料夾；env：展開變數與環境變數指定位置用
    pub fn build(homes: &[PathBuf], env: &[(String, String)]) -> SensitiveRoots {
        Self::build_with(homes, env, std_canon)
    }

    pub(super) fn build_with(homes: &[PathBuf], env: &[(String, String)], canon: Canon) -> SensitiveRoots {
        Self::build_inner(homes, env, canon, None)
    }

    /// 測試用：指定相對路徑的 ASN_HOME 的基準資料夾（不依賴測試機的工作資料夾）
    #[cfg(test)]
    pub fn build_rel_base(homes: &[PathBuf], env: &[(String, String)], rel_base: &Path) -> SensitiveRoots {
        Self::build_inner(homes, env, std_canon, Some(rel_base.to_path_buf()))
    }

    pub(super) fn build_inner(homes: &[PathBuf], env: &[(String, String)], canon: Canon, rel_base: Option<PathBuf>) -> SensitiveRoots {
        let get = |n: &str| env.iter().find(|(k, v)| k.eq_ignore_ascii_case(n) && !v.trim().is_empty()).map(|(_, v)| PathBuf::from(v.trim()));
        let mut home_strs: Vec<String> = vec![];
        for h in homes {
            push_forms(&mut home_strs, h, canon);
        }
        let mut paths: Vec<PathBuf> = vec![];
        for h in homes {
            for d in SENSITIVE_HOME_DIRS.iter().chain(EXTRA_HOME_PATHS.iter()) {
                paths.push(h.join(d));
            }
        }
        let mut env_paths: Vec<PathBuf> = ENV_ROOTS.iter().filter_map(|n| get(n)).collect();
        // 這個變數可用逗號列多個：整串（上面已收）與逐項都算
        if let Some(v) = get("CLAUDE_CONFIG_DIR") {
            env_paths.extend(crate::compact_window::config_dir_list(&v.to_string_lossy()));
        }
        // ASN 資料夾：跟 home 解析同一套（相對值接在目前工作資料夾上）；上面收的相對值會在下面因為不是絕對路徑被略過，這裡補上解成絕對路徑的那一份
        if let Some(p) = crate::home::override_dir_in(env, rel_base.as_deref()) {
            env_paths.push(p);
        }
        let named = env_paths.len(); // 到這裡是變數直接指定的位置（寫入判定也看）；下面是固定子資料夾
        if let Some(la) = get("LOCALAPPDATA") {
            env_paths.extend(LOCALAPPDATA_ROOTS.iter().map(|r| la.join(r)));
        }
        if let Some(ap) = get("APPDATA") {
            env_paths.extend(APPDATA_ROOTS.iter().map(|r| ap.join(r)));
        }
        let mut env_roots: Vec<String> = vec![];
        for (i, p) in env_paths.into_iter().enumerate() {
            if !p.is_absolute() && !p.to_string_lossy().starts_with('/') {
                continue;
            }
            // 指到使用者資料夾本身或它的上層會把整個家都擋掉：設錯了，不採用
            let n = nstr(&p.to_string_lossy());
            if home_strs.iter().any(|h| *h == n || h.starts_with(&format!("{n}/"))) {
                continue;
            }
            if i < named {
                push_forms(&mut env_roots, &p, canon);
            }
            paths.push(p);
        }
        let mut roots: Vec<String> = vec![];
        for p in &paths {
            push_forms(&mut roots, p, canon);
        }
        let mut prefix_files: Vec<(String, String)> = vec![];
        for h in homes {
            for (d, pre) in PREFIX_HOME_FILES {
                let mut dirs: Vec<String> = vec![];
                push_forms(&mut dirs, &h.join(d), canon);
                for dir in dirs {
                    if !prefix_files.iter().any(|(x, y)| *x == dir && y == pre) {
                        prefix_files.push((dir, pre.to_string()));
                    }
                }
            }
        }
        // 別人的家目錄：自己的家所在資料夾若叫 users／home，同一層其他資料夾都算別人的
        let mut other_home_parents: Vec<String> = OTHER_HOME_PARENTS.iter().map(|s| s.to_string()).collect();
        for h in &home_strs {
            if let Some((parent, _)) = h.rsplit_once('/') {
                if (parent.ends_with("/users") || parent.ends_with("/home") || parent == "users" || parent == "home") && !other_home_parents.iter().any(|p| p == parent) {
                    other_home_parents.push(parent.to_string());
                }
            }
        }
        let mut local_names: Vec<String> = vec!["localhost".into(), "127.0.0.1".into()];
        if let Some(n) = env.iter().find(|(k, v)| k.eq_ignore_ascii_case("COMPUTERNAME") && !v.trim().is_empty()) {
            local_names.push(n.1.trim().to_lowercase());
        }
        SensitiveRoots {
            roots,
            env_roots,
            prefix_files,
            other_home_parents,
            local_names,
            homes: home_strs,
            listed: paths,
            home_paths: homes.to_vec(),
            brains: homes.iter().map(|h| agy_brain(h)).collect(),
            exempt_dirs: vec![],
            env: env.to_vec(),
            canon,
            rel_base,
        }
    }
}

/// 字面與實際位置兩種形式都放進清單（去重）
pub(super) fn push_forms(out: &mut Vec<String>, p: &Path, canon: Canon) {
    let mut add = |s: String| {
        if !out.contains(&s) {
            out.push(s);
        }
    };
    add(nstr(&p.to_string_lossy()));
    if let Some(r) = real_path_with(canon, p) {
        add(nstr(&r.to_string_lossy()));
    }
}

/// 比對用的字串：反斜線換成斜線、去掉 `\\?\` 與 `\\.\` 前綴與尾端斜線，Windows 與 macOS 轉小寫
pub(super) fn nstr(s: &str) -> String {
    let mut t = s.replace('\\', "/");
    for p in ["//?/", "//./"] {
        if let Some(rest) = t.strip_prefix(p) {
            t = rest.to_string();
            break;
        }
    }
    let t = t.trim_end_matches('/');
    if fold_case() { t.to_lowercase() } else { t.to_string() }
}

#[cfg(test)]
thread_local! {
    pub(super) static FOLD_FOR_TEST: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

fn fold_case() -> bool {
    #[cfg(test)]
    if let Some(v) = FOLD_FOR_TEST.with(|c| c.get()) {
        return v;
    }
    cfg!(any(windows, target_os = "macos"))
}

/// 最深一層存在的上層用 canonicalize 解開捷徑，還不存在的尾段接回去；一層都解不開回 None
pub(super) fn real_path_with(canon: Canon, abs: &Path) -> Option<PathBuf> {
    let mut cur = abs;
    let mut rest: Vec<&std::ffi::OsStr> = vec![];
    loop {
        if let Ok(c) = canon(cur) {
            let mut out = c;
            for r in rest.iter().rev() {
                out.push(r);
            }
            return Some(out);
        }
        rest.push(cur.file_name()?);
        cur = cur.parent()?;
    }
}

// ---- ① 展開 ----

/// `file:` 網址：解開 `%XX`、剝掉前綴與 `localhost`、補掉 `/C:` 前面的斜線；有別的主機名就當網路路徑 `//主機/…`。
/// 不是 file 網址就原樣回傳。全程只用 `get` 與位元組比較，遇到多位元組字元不會 panic
pub(super) fn strip_file_url(s: &str) -> String {
    if !s.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:")) {
        return s.to_string();
    }
    let decoded = percent_decode(&s[5..]);
    let mut rest: &str = &decoded;
    let mut unc: Option<String> = None;
    if let Some(after) = rest.strip_prefix("//") {
        let end = after.find(['/', '\\']).unwrap_or(after.len());
        let (host, path) = after.split_at(end);
        let hb = host.as_bytes();
        if hb.len() == 2 && hb[0].is_ascii_alphabetic() && (hb[1] == b':' || hb[1] == b'|') {
            return format!("{}:{path}", hb[0] as char);
        }
        let pb = path.as_bytes();
        let admin_share = pb.len() >= 3 && matches!(pb[0], b'/' | b'\\') && pb[1].is_ascii_alphabetic() && pb[2] == b'$';
        if host.is_empty() || (host.eq_ignore_ascii_case("localhost") && !admin_share) {
            rest = path;
        } else {
            unc = Some(format!("//{host}{path}"));
        }
    }
    if let Some(u) = unc {
        return u;
    }
    let trimmed = rest.trim_start_matches(['/', '\\']);
    let tb = trimmed.as_bytes();
    if trimmed.len() < rest.len() && tb.len() >= 2 && tb[0].is_ascii_alphabetic() && (tb[1] == b':' || (tb[1] == b'|' && tb.get(2).is_none_or(|c| matches!(c, b'/' | b'\\')))) {
        return format!("{}:{}", tb[0] as char, &trimmed[2..]);
    }
    rest.to_string()
}

pub(super) fn is_file_url(s: &str) -> bool {
    s.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:"))
}

pub(super) fn clean_url(s: &str) -> String {
    s.trim_matches(|c: char| c.is_control() || c.is_whitespace()).chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect()
}

pub(super) fn file_url_forms(s: &str) -> Vec<String> {
    let mut srcs: Vec<String> = vec![s.to_string()];
    let cleaned = clean_url(s);
    if is_file_url(&cleaned) {
        for v in [cleaned.clone(), cleaned.replace('\\', "/")] {
            if !v[5..].starts_with(['/', '\\']) {
                srcs.push(format!("file:/{}", &v[5..]));
            }
            srcs.push(v);
        }
    }
    let mut out: Vec<String> = vec![];
    for src in &srcs {
        let mut forms = vec![strip_file_url(src)];
        if is_file_url(src) {
            if let Some(i) = src.find(['#', '?']) {
                forms.push(strip_file_url(&src[..i]));
            }
        }
        for f in forms {
            if !out.contains(&f) {
                out.push(f);
            }
        }
    }
    out
}

pub fn file_url_has_mark(raw: &str) -> bool {
    let c = clean_url(raw);
    is_file_url(&c) && c.contains(['#', '?'])
}

pub fn file_url_has_backslash(raw: &str) -> bool {
    let c = clean_url(raw);
    is_file_url(&c) && c.contains('\\')
}

pub(super) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() &&b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() {
            let h = u8::from_str_radix(&s[i + 1..i + 3], 16).unwrap_or(b'%');
            out.push(h);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(super) fn valid_var(name: &str) -> bool {
    let mut it = name.chars();
    matches!(it.next(), Some(c) if c.is_ascii_alphabetic() || c == '_') && it.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '(' || c == ')')
}

/// 展開 `~`、`$NAME`、`${NAME}`、`%NAME%`。home 為 None 時家目錄相關的展開不了。回傳（結果, 有沒有展開不了的）
pub(super) fn expand_one(raw: &str, home: Option<&Path>, env: &[(String, String)]) -> (String, bool) {
    let chars: Vec<char> = raw.chars().collect();
    let lookup = |name: &str| -> Option<String> {
        if let Some(h) = home {
            let hs = h.to_string_lossy();
            if name.eq_ignore_ascii_case("HOME") || name.eq_ignore_ascii_case("USERPROFILE") {
                return Some(hs.into_owned());
            }
            // 家目錄拆成磁碟機與其餘部分（沒有磁碟機的路徑，磁碟機是空的）
            let split = if hs.as_bytes().get(1) == Some(&b':') && hs.get(..2).is_some() { 2 } else { 0 };
            if name.eq_ignore_ascii_case("HOMEDRIVE") {
                return Some(hs[..split].to_string());
            }
            if name.eq_ignore_ascii_case("HOMEPATH") {
                return Some(hs[split..].to_string());
            }
        }
        env.iter().find(|(k, v)| k.eq_ignore_ascii_case(name) && !v.is_empty()).map(|(_, v)| v.clone())
    };
    let mut out = String::new();
    let mut bad = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '~' && i == 0 && (chars.len() == 1 || chars[1] == '/' || chars[1] == '\\') {
            match home {
                Some(h) => out.push_str(&h.to_string_lossy()),
                None => {
                    out.push('~');
                    bad = true;
                }
            }
            i += 1;
            continue;
        }
        if c == '$' {
            let (name, next) = if chars.get(i + 1) == Some(&'{') {
                match chars[i + 2..].iter().position(|x| *x == '}') {
                    Some(p) => (chars[i + 2..i + 2 + p].iter().collect::<String>(), i + 3 + p),
                    None => (String::new(), i + 1),
                }
            } else {
                let mut j = i + 1;
                while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                (chars[i + 1..j].iter().collect::<String>(), j)
            };
            if valid_var(&name) {
                match lookup(&name) {
                    Some(v) => out.push_str(&v),
                    None => {
                        out.extend(chars[i..next].iter());
                        bad = true;
                    }
                }
                i = next;
                continue;
            }
        }
        if c == '%' {
            if let Some(p) = chars[i + 1..].iter().position(|x| *x == '%') {
                let name: String = chars[i + 1..i + 1 + p].iter().collect();
                if valid_var(&name) {
                    match lookup(&name) {
                        Some(v) => out.push_str(&v),
                        None => {
                            out.extend(chars[i..i + p + 2].iter());
                            bad = true;
                        }
                    }
                    i += p + 2;
                    continue;
                }
            }
        }
        out.push(c);
        i += 1;
    }
    (out, bad)
}

/// 每個家目錄各展開一次（`~`、`$HOME` 在兩個來源下各是一條路徑）
pub(super) fn expand(raw: &str, homes: &[PathBuf], env: &[(String, String)]) -> (Vec<String>, bool) {
    let mut outs: Vec<String> = vec![];
    let mut bad = false;
    if homes.is_empty() {
        let (s, b) = expand_one(raw, None, env);
        outs.push(s);
        bad = b;
    }
    for h in homes {
        let (s, b) = expand_one(raw, Some(h), env);
        if !outs.contains(&s) {
            outs.push(s);
        }
        bad |= b;
    }
    (outs, bad)
}

pub fn write_forms(raw: &str, homes: &[PathBuf], env: &[(String, String)]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for base in file_url_forms(raw) {
        if !out.contains(&base) {
            out.push(base.clone());
        }
        for c in expand(&base, homes, env).0 {
            if !out.contains(&c) {
                out.push(c);
            }
        }
    }
    out
}

impl SensitiveRoots {
    pub fn home_paths(&self) -> &[PathBuf] {
        &self.home_paths
    }

    pub fn env_pairs(&self) -> &[(String, String)] {
        &self.env
    }
}
