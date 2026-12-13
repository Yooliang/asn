//! 從工具參數裡抽出要讀的路徑。
use super::*;

// ---- 路徑抽取 ----

pub(super) const PATH_KEY_WORDS: [&str; 12] = ["path", "file", "dir", "target", "uri", "url", "source", "glob", "root", "folder", "location", "cwd"];

pub(super) fn key_is_path(k: &str) -> bool {
    let l = k.to_lowercase();
    PATH_KEY_WORDS.iter().any(|w| l.contains(w))
}

pub(super) fn looks_like_path(s: &str) -> bool {
    let b = s.as_bytes();
    s.contains('/')
        || s.contains('\\')
        || s.starts_with('~')
        || s.starts_with('$')
        || s.to_ascii_lowercase().starts_with("file:")
        || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':')
        || s.matches('%').count() >= 2
}

/// JSON 字串裡再包 JSON 字串，最多往下解幾層；再深的原樣收進來，判定那邊直接當解析不了
pub(super) const MAX_JSON_DEPTH: usize = 4;

pub(super) fn push_unique(out: &mut Vec<String>, s: &str) {
    if !s.trim().is_empty() && !out.iter().any(|x| x == s) {
        out.push(s.to_string());
    }
}

pub(super) fn walk(v: &Value, under_key: bool, out: &mut Vec<String>, depth: usize) {
    match v {
        Value::String(s) => {
            // 字串能解成物件或陣列：往裡面找（有層數上限，超過的原樣收進來由判定擋）
            if let Some(inner) = json_container(s) {
                if depth < MAX_JSON_DEPTH {
                    walk(&inner, under_key, out, depth + 1);
                } else {
                    push_unique(out, s);
                }
                return;
            }
            // 長得像 JSON 容器卻解不開（缺括號、多接文字、單引號、多重編碼…）：原樣收進來，判定那邊當解析不了
            if container_like(s) {
                push_unique(out, s);
                return;
            }
            if under_key {
                // 路徑類欄位的字串一律收（超長、含換行的由判定那邊直接擋）
                push_unique(out, s);
            } else if s.len() <= MAX_PATH_LEN && !s.contains('\n') {
                if looks_like_path(s) {
                    push_unique(out, s);
                }
            } else {
                // 其他欄位的超長或多行文字，逐行看：沒有空白又像路徑的收；有空白的，夾著敏感位置片段的才把那段路徑收進來（片段由清單自動產生）
                for line in s.lines().map(str::trim).filter(|l| !l.is_empty()) {
                    if !line.contains(char::is_whitespace) { if looks_like_path(line) { push_unique(out, line) } } else { fragments::prose_candidates(line).iter().for_each(|c| push_unique(out, c)) }
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| walk(x, under_key, out, depth)),
        Value::Object(m) => m.iter().for_each(|(k, x)| {
            // 指令與程式碼欄位是整段命令，不是路徑，路徑判定管不到（敏感清單不是邊界）
            let l = k.to_lowercase();
            if key_is_path(k) || !SKIP_KEYS.contains(&l.as_str()) {
                walk(x, under_key || key_is_path(k), out, depth)
            }
        }),
        _ => {}
    }
}

/// 讀取請求的參數 → 所有可能是路徑的字串：路徑類欄位名底下的字串（含陣列、巢狀），以及任何位置長得像路徑的字串
pub fn extract_read_paths(params: &Value) -> Vec<String> {
    let mut out = vec![];
    walk(params, false, &mut out, 0);
    out
}

/// 參數的最上層欄位名（只有名字、沒有值；寫 log 用）
pub fn param_keys(params: &Value) -> Vec<String> {
    match params {
        Value::Object(m) => m.keys().cloned().collect(),
        Value::String(s) => match serde_json::from_str::<Value>(s) {
            Ok(Value::Object(m)) => m.keys().cloned().collect(),
            _ => vec![],
        },
        _ => vec![],
    }
}

const WRITE_KEY_WORDS: [&str; 11] = ["dest", "dst", "destination", "output", "outfile", "rename", "from", "to", "out", "into", "outputs"];
const WRITE_KEY_PAIRS: [&str; 3] = ["save_as", "new_name", "newname"];
const CONTENT_WORDS: [&str; 10] = ["content", "contents", "text", "body", "patch", "diff", "data", "code", "snippet", "message"];
const CONTENT_NAMES: [&str; 8] = ["old_string", "new_string", "old_str", "new_str", "replacement", "instruction", "description", "comment"];
const MOVE_WORDS: [&str; 5] = ["rename", "renames", "move", "moves", "mv"];
const PATH_FIRST_WORDS: [&str; 7] = ["path", "dest", "dst", "destination", "uri", "url", "dir"];
const CONTENT_KEYS: [&str; 3] = ["new_source", "old_source", "cell_source"];

fn key_words(k: &str) -> Vec<String> {
    let mut words: Vec<String> = vec![];
    let mut cur = String::new();
    let mut prev_lower = false;
    for c in k.chars() {
        if !c.is_alphanumeric() {
            if !cur.is_empty() {
                words.push(std::mem::take(&mut cur));
            }
            prev_lower = false;
            continue;
        }
        if c.is_uppercase() && prev_lower && !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
        prev_lower = c.is_lowercase() || c.is_ascii_digit();
        cur.extend(c.to_lowercase());
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    words
}

fn content_key(k: &str) -> bool {
    let words = key_words(k);
    if words.iter().any(|w| PATH_FIRST_WORDS.contains(&w.as_str())) {
        return false;
    }
    let joined = words.join("_");
    words.last().is_some_and(|w| CONTENT_WORDS.contains(&w.as_str())) || CONTENT_NAMES.contains(&joined.as_str()) || CONTENT_KEYS.contains(&joined.as_str())
}

fn write_key(k: &str) -> bool {
    let words = key_words(k);
    let joined = words.join("_");
    (key_is_path(k) && !CONTENT_KEYS.contains(&joined.as_str()))
        || words.iter().any(|w| WRITE_KEY_WORDS.contains(&w.as_str()))
        || WRITE_KEY_PAIRS.iter().any(|p| joined == *p || joined.starts_with(&format!("{p}_")) || joined.ends_with(&format!("_{p}")) || joined.contains(&format!("_{p}_")))
}

pub fn json_unparsed(s: &str) -> bool {
    container_like(s) && (s.contains('"') || s.trim_end().ends_with(['}', ']']))
}

pub fn path_unresolvable(raw: &str) -> bool {
    raw.len() > MAX_PATH_LEN || raw.contains(['\n', '\r', '\0']) || json_unparsed(raw)
}

pub fn path_like_key(k: &str) -> bool {
    let b = k.as_bytes();
    k.contains('/')
        || k.contains('\\')
        || k == "~"
        || k.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:"))
        || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && b.get(2).is_none_or(|c| *c == b'/' || *c == b'\\'))
}

fn move_key(k: &str) -> bool {
    key_words(k).iter().any(|w| MOVE_WORDS.contains(&w.as_str()))
}

pub fn write_input_hint(keys: &[String]) -> bool {
    keys.iter().any(|k| key_is_path(k) || key_words(k).iter().any(|w| matches!(w.as_str(), "patch" | "diff")))
}

fn abs_like(s: &str) -> Option<String> {
    let t = s.trim_matches(|c: char| c.is_control() || c.is_whitespace());
    if t.is_empty() || s.len() > MAX_PATH_LEN {
        return None;
    }
    let cleaned = clean_url(t);
    if is_file_url(&cleaned) {
        return Some(cleaned);
    }
    if t.contains(['\n', '\r', '\0']) {
        return None;
    }
    if s.starts_with('/') && !s.starts_with("//") {
        return (!s.contains(char::is_whitespace)).then(|| s.to_string());
    }
    let b = t.as_bytes();
    let sep = |i: usize| b.get(i).is_none_or(|c| *c == b'/' || *c == b'\\');
    let var_end = |from: usize, close: u8| b[from..].iter().position(|c| *c == close).map(|p| from + p + 1);
    let unc = |p: &str| t.strip_prefix(p).is_some_and(|r| r.chars().next().is_some_and(|c| !c.is_whitespace()));
    let hit = unc("//")
        || unc("\\\\")
        || (b[0] == b'~' && sep(1))
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && sep(2))
        || (b[0] == b'$' && b.get(1).is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_' || *c == b'{') && {
            let end = if b[1] == b'{' { var_end(2, b'}') } else { Some(1 + b[1..].iter().take_while(|c| c.is_ascii_alphanumeric() || **c == b'_').count()) };
            end.is_some_and(sep)
        })
        || (b[0] == b'%' && var_end(1, b'%').is_some_and(sep));
    hit.then(|| t.to_string())
}

fn walk_write(v: &Value, under_key: bool, drop_strings: bool, in_move: bool, loose: bool, out: &mut Vec<String>, depth: usize) {
    match v {
        Value::String(s) => {
            if drop_strings {
                return;
            }
            if let Some(inner) = json_container(s) {
                if depth < MAX_JSON_DEPTH {
                    walk_write(&inner, under_key, false, in_move, loose, out, depth + 1);
                } else {
                    push_unique(out, s);
                }
            } else if under_key || json_unparsed(s) {
                push_unique(out, s);
            } else if let Some(found) = loose.then(|| abs_like(s)).flatten() {
                push_unique(out, &found);
            }
        }
        Value::Array(a) => a.iter().for_each(|x| walk_write(x, under_key, drop_strings, in_move, loose, out, depth)),
        Value::Object(m) => m.iter().for_each(|(k, x)| {
            if path_like_key(k) {
                push_unique(out, k);
                walk_write(x, under_key || in_move, !in_move, false, loose && in_move, out, depth);
            } else {
                walk_write(x, under_key || in_move || write_key(k), !in_move && content_key(k), in_move || move_key(k), loose && !content_key(k), out, depth);
            }
        }),
        _ => {}
    }
}

pub fn extract_write_paths(params: &Value) -> Vec<String> {
    let mut out = vec![];
    walk_write(params, false, false, false, true, &mut out, 0);
    out
}
