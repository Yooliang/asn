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
