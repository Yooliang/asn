//! #2232 A：原始碼掃描類守門共用的切割工具（只在測試編譯）。
//!
//! 各處「掃原始碼找禁用字」的守門，過去各自用 `split("mod tests {")`、`find("#[cfg(test)]")`、
//! 「第 0 欄的 `}`」之類靠排版的切點去掉測試碼；排版一變就會靜默漏掃（切太早，後面的正式碼沒人看）。
//! 這裡改成真的詞法掃描：
//! - `prod_source`：把 `#[cfg(test)]` 標著的項目（mod 區塊、fn、impl、const、`mod x;` 宣告……）整段拿掉，
//!   其餘原樣保留（被拿掉的部分換成同樣數量的換行，行號不變）。數大括號時會跳過字串（含跳脫）、
//!   字元字面值、`'a` 生命週期、`//` 與 `/* */` 註解（可巢狀）、raw string（`r"…"`、`r#"…"#`、`br"…"`）。
//! - `external_test_files`：由 `#[cfg(test)] mod x;`（含 `#[path = "…"]`）的宣告反推出對應的檔，
//!   整個檔（以及它底下的子模組檔）都算測試碼，不靠 `tests.rs`／`*_tests.rs` 這種檔名慣例。
//! - `prod_files`：整個 src 的（相對路徑, 正式碼）清單，已排除外部測試檔。
//!
//! 限制：這是詞法層級的規則，不是完整的 Rust 解析。巨集展開出來的程式、`cfg_attr`、
//! `#[cfg(any(test, …))]` 這種「不只測試才編進來」的寫法一律當正式碼。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn is_ident(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

/// 在 `i` 這個位置若是註解、字串、字元字面值、raw string，回傳它結束後的位置；否則 None。
/// `'a` 這種生命週期（或標籤）不是字面值，回傳 None。
fn lex_skip(text: &str, i: usize) -> Option<usize> {
    let b = text.as_bytes();
    let n = b.len();
    match b[i] {
        b'/' if b.get(i + 1) == Some(&b'/') => Some(text[i..].find('\n').map_or(n, |e| i + e)),
        b'/' if b.get(i + 1) == Some(&b'*') => {
            let (mut depth, mut j) = (1usize, i + 2);
            while j < n && depth > 0 {
                if b[j] == b'/' && b.get(j + 1) == Some(&b'*') {
                    depth += 1;
                    j += 2;
                } else if b[j] == b'*' && b.get(j + 1) == Some(&b'/') {
                    depth -= 1;
                    j += 2;
                } else {
                    j += 1;
                }
            }
            Some(j)
        }
        b'"' => Some(skip_string(b, i + 1)),
        b'r' | b'b' | b'c' if i == 0 || !is_ident(b[i - 1]) => {
            // r"…"、r#"…"#、br"…"、cr"…"；以及 b"…"／c"…"（一般字串加前綴）；b'x'（位元組字元）
            let mut j = i;
            if b[j] != b'r' {
                j += 1;
                if b.get(j) == Some(&b'"') {
                    return Some(skip_string(b, j + 1));
                }
                if b[i] == b'b' && b.get(j) == Some(&b'\'') {
                    return lex_skip(text, j);
                }
            }
            if b.get(j) != Some(&b'r') {
                return None;
            }
            j += 1;
            let mut hashes = 0;
            while b.get(j) == Some(&b'#') {
                hashes += 1;
                j += 1;
            }
            if b.get(j) != Some(&b'"') {
                return None; // 只是 r 開頭的識別字（例如 `r#type` 的原始識別字或 `ref`）
            }
            j += 1;
            while j < n {
                if b[j] == b'"' && b[j + 1..].iter().take(hashes).filter(|&&c| c == b'#').count() == hashes && j + 1 + hashes <= n {
                    return Some(j + 1 + hashes);
                }
                j += 1;
            }
            Some(n)
        }
        b'\'' => {
            if b.get(i + 1) == Some(&b'\\') {
                // 跳脫的字元字面值：'\n'、'\''、'\u{1F600}'、'\\'
                let mut j = i + 3;
                while j < n && b[j] != b'\'' {
                    j += 1;
                }
                return Some((j + 1).min(n));
            }
            let c = text[i + 1..].chars().next()?;
            let after = i + 1 + c.len_utf8();
            if b.get(after) == Some(&b'\'') {
                Some(after + 1) // 'x'、'{'、'中'
            } else {
                None // 'a、'static 這類生命週期或標籤
            }
        }
        _ => None,
    }
}

/// 一般字串：`from` 是開頭引號之後的位置，回傳結尾引號之後的位置
fn skip_string(b: &[u8], from: usize) -> usize {
    let mut j = from;
    while j < b.len() {
        match b[j] {
            b'\\' => j += 2,
            b'"' => return j + 1,
            _ => j += 1,
        }
    }
    b.len()
}

/// `i` 是 `open` 字元的位置，回傳對應的結尾字元之後的位置（跳過字串與註解）；找不到回傳 None
fn match_close(text: &str, i: usize, open: u8, close: u8) -> Option<usize> {
    let b = text.as_bytes();
    let (mut depth, mut j) = (0usize, i);
    while j < b.len() {
        if let Some(e) = lex_skip(text, j) {
            j = e;
            continue;
        }
        if b[j] == open {
            depth += 1;
        } else if b[j] == close {
            depth -= 1;
            if depth == 0 {
                return Some(j + 1);
            }
        }
        j += 1;
    }
    None // 找不到結尾：由呼叫端 panic，不能悄悄當成到檔尾
}

/// 屬性內容（`#[` 與 `]` 之間）是不是「只有測試編譯才存在」：`cfg(test)`、`cfg(all(test, …))`。
/// `not(test)`、`any(test, …)`、`cfg_attr` 一律不算。
fn is_test_cfg(attr: &str) -> bool {
    let s: String = attr.chars().filter(|c| !c.is_whitespace()).collect();
    if !s.starts_with("cfg(") || s.contains("not(") || s.contains("any(") {
        return false;
    }
    s.match_indices("test").any(|(at, _)| {
        let before = s.as_bytes()[at - 1];
        let after = s.as_bytes().get(at + 4).copied().unwrap_or(b')');
        (before == b'(' || before == b',') && (after == b')' || after == b',')
    })
}

fn skip_blank(text: &str, mut i: usize) -> usize {
    let b = text.as_bytes();
    while i < b.len() {
        if b[i].is_ascii_whitespace() {
            i += 1;
        } else if matches!(lex_skip(text, i), Some(e) if text[i..].starts_with("//") || text[i..].starts_with("/*")) {
            i = lex_skip(text, i).unwrap();
        } else {
            break;
        }
    }
    i
}

fn first_word(s: &str) -> &str {
    let e = s.bytes().position(|c| !is_ident(c)).unwrap_or(s.len());
    &s[..e]
}

/// 項目結束位置：`from` 是（可能還有後續屬性的）項目開頭。回傳結束後的位置，以及中途讀到的 `#[path = "…"]`。
fn item_end(text: &str, from: usize) -> Result<(usize, Option<String>), usize> {
    let b = text.as_bytes();
    let mut i = skip_blank(text, from);
    let mut path_attr = None;
    while b.get(i) == Some(&b'#') && b.get(i + 1) == Some(&b'[') {
        let close = match_close(text, i + 1, b'[', b']').ok_or(i)?;
        let inner = &text[i + 2..close - 1];
        if let Some(rest) = inner.trim_start().strip_prefix("path") {
            if let Some(q) = rest.trim_start().strip_prefix('=') {
                let q = q.trim().trim_matches('"');
                path_attr = Some(q.to_string());
            }
        }
        i = skip_blank(text, close);
    }
    // 去掉可見度（pub、pub(crate)）後的第一個字決定項目種類
    let mut head = &text[i..];
    if first_word(head) == "pub" {
        head = head[3..].trim_start();
        if head.starts_with('(') {
            let e = match_close(head, 0, b'(', b')').ok_or(i)?;
            head = head[e..].trim_start();
        }
    }
    let kw = first_word(head);
    let second = first_word(head[kw.len()..].trim_start());
    let is_item = matches!(kw, "fn" | "const" | "static" | "struct" | "enum" | "trait" | "impl" | "mod" | "use" | "type" | "unsafe" | "extern" | "async" | "macro_rules" | "union");
    let only_semicolon = kw == "use" || kw == "static" || (kw == "const" && !matches!(second, "fn" | "unsafe" | "async" | "extern"));
    let (mut paren, mut brack) = (0usize, 0usize);
    let mut j = i;
    while j < b.len() {
        if let Some(e) = lex_skip(text, j) {
            j = e;
            continue;
        }
        match b[j] {
            b'(' => paren += 1,
            b'[' => brack += 1,
            b')' | b']' if paren == 0 && brack == 0 => return Ok((j, path_attr)), // 外層的結尾，項目在這之前就結束了
            b')' => paren -= 1,
            b']' => brack -= 1,
            b'}' if paren == 0 && brack == 0 => return Ok((j, path_attr)),
            b'{' if paren == 0 && brack == 0 => {
                let e = match_close(text, j, b'{', b'}').ok_or(j)?;
                if is_item && !only_semicolon {
                    return Ok((e, path_attr));
                }
                if !is_item {
                    // 區塊敘述、列舉變體、match 分支：後面緊跟 `;`、`,` 就一起收走
                    let k = skip_blank(text, e);
                    return Ok((if matches!(b.get(k), Some(b';') | Some(b',')) { k + 1 } else { e }, path_attr));
                }
                j = e;
                continue;
            }
            b';' if paren == 0 && brack == 0 => return Ok((j + 1, path_attr)),
            b',' if paren == 0 && brack == 0 && !is_item => return Ok((j + 1, path_attr)),
            _ => {}
        }
        j += 1;
    }
    Err(i) // 項目沒有結尾（沒有 `;`、也沒有對應的 `}`）：不能悄悄當成到檔尾
}

/// 每個測試項目：(屬性開頭, 項目結束, `#[path]` 的值)
fn line_of(text: &str, pos: usize) -> usize {
    text.as_bytes()[..pos.min(text.len())].iter().filter(|&&c| c == LF).count() + 1
}

const LF: u8 = 10;

/// 找不到結尾（括號、屬性、項目沒收尾）時回傳 Err(出問題的位置)，絕不悄悄當成到檔尾：
/// 否則一個詞法判讀出錯的檔會被當成「整段都是測試碼」吞掉，那個檔就沒有任何守門保護
fn test_ranges(text: &str) -> Result<Vec<(usize, usize, Option<String>)>, usize> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if let Some(e) = lex_skip(text, i) {
            i = e;
            continue;
        }
        if b[i] == b'#' {
            let inner = b.get(i + 1) == Some(&b'!');
            let lb = i + 1 + inner as usize;
            if b.get(lb) == Some(&b'[') {
                let close = match_close(text, lb, b'[', b']').ok_or(i)?;
                if is_test_cfg(&text[lb + 1..close - 1]) {
                    if inner {
                        out.push((i, b.len(), None)); // #![cfg(test)]：整個檔都是測試
                        return Ok(out);
                    }
                    let (end, path) = item_end(text, close)?;
                    out.push((i, end, path));
                    i = end.max(close);
                    continue;
                }
                i = close;
                continue;
            }
        }
        i += 1;
    }
    Ok(out)
}

/// 去掉 `#[cfg(test)]` 標著的項目後的正式碼。被拿掉的部分換成同樣數量的換行（行號不變），其餘原樣保留。
#[track_caller]
pub(crate) fn prod_source(text: impl AsRef<str>) -> String {
    let text = text.as_ref();
    let who = std::panic::Location::caller();
    try_prod_source(text).unwrap_or_else(|line| {
        panic!("src_scan：{who} 餵進來的原始碼結構不完整（第 {line} 行附近找不到結尾）；若是檔案片段，請改餵完整的檔再自己切，不能餵片段")
    })
}

/// 同 `prod_source`，但呼叫端要給被掃描的檔名（相對路徑或任何看得懂的名字），結構不完整時的 panic 訊息會直接帶出它，
/// 不必再回頭找是哪一處呼叫（#2232 B）。新寫的守門一律用這個；舊守門的 `prod_source(…)` 呼叫端不強制改。
pub(crate) fn prod_source_of(rel: &str, text: impl AsRef<str>) -> String {
    let text = text.as_ref();
    try_prod_source(text).unwrap_or_else(|line| panic!("src_scan：{rel} 第 {line} 行附近找不到結尾，守門無法判斷哪裡是測試碼（若是檔案片段，請改餵完整的檔）"))
}

/// 同 `prod_source`，但結構不完整時回傳 Err(第幾行)，讓呼叫端補上檔名再 panic
pub(crate) fn try_prod_source(text: &str) -> Result<String, usize> {
    let normalized;
    let text = if text.contains("\r\n") {
        normalized = text.replace("\r\n", "\n");
        &normalized
    } else {
        text
    };
    let mut out = String::with_capacity(text.len());
    let mut keep = 0;
    for (start, end, _) in test_ranges(text).map_err(|p| line_of(text, p))? {
        out.push_str(&text[keep..start]);
        out.extend(text[start..end].chars().filter(|&c| c == '\n'));
        keep = end;
    }
    out.push_str(&text[keep..]);
    Ok(out)
}

/// 把 `//`、`/* */` 註解拿掉（換行保留，行號不變）；字串與字元字面值原樣保留。
/// 給「數字樣出現幾次」的守門用，免得註解裡寫到禁用字也被算進去。
pub(crate) fn strip_comments(text: &str) -> String {
    let normalized;
    let text = if text.contains("\r\n") {
        normalized = text.replace("\r\n", "\n");
        &normalized
    } else {
        text
    };
    let b = text.as_bytes();
    let (mut out, mut keep, mut i) = (String::with_capacity(text.len()), 0, 0);
    while i < b.len() {
        if let Some(e) = lex_skip(text, i) {
            if text[i..].starts_with("//") || text[i..].starts_with("/*") {
                out.push_str(&text[keep..i]);
                out.extend(text[i..e].chars().filter(|&c| c == '\n'));
                keep = e;
            }
            i = e;
        } else {
            i += 1;
        }
    }
    out.push_str(&text[keep..]);
    out
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            walk(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/")
}

/// 一個 `#[cfg(test)] mod name;` 宣告（寫在 `file`）對應的檔
fn declared_file(file: &Path, module: &str, path_attr: Option<&str>) -> Vec<PathBuf> {
    let dir = file.parent().unwrap();
    if let Some(p) = path_attr {
        return vec![dir.join(p)];
    }
    let stem = file.file_stem().unwrap().to_string_lossy().to_string();
    let base = if matches!(stem.as_str(), "mod" | "lib" | "main") { dir.to_path_buf() } else { dir.join(&stem) };
    vec![base.join(format!("{module}.rs")), base.join(module).join("mod.rs")]
}

fn normalized(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => { out.pop(); }
            std::path::Component::CurDir => {}
            c => out.push(c.as_os_str()),
        }
    }
    out
}

fn include_targets(text: &str) -> Vec<(usize, String)> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if let Some(e) = lex_skip(text, i) { i = e; continue; }
        if b[i] == b'i' && text[i..].starts_with("include") && (i == 0 || !is_ident(b[i - 1])) && !b.get(i + 7).is_some_and(|&c| is_ident(c)) {
            let mut j = skip_blank(text, i + 7);
            if b.get(j) == Some(&b'!') { j = skip_blank(text, j + 1); }
            if b.get(j) == Some(&b'(') {
                j = skip_blank(text, j + 1);
                if b.get(j) == Some(&b'"') {
                    let e = skip_string(b, j + 1);
                    out.push((i, text[j + 1..e.saturating_sub(1)].replace("\\\\", "/")));
                    i = e;
                    continue;
                }
            }
        }
        i += 1;
    }
    out
}

pub(crate) fn external_test_files(root: &Path) -> BTreeSet<String> {
    let root = normalized(root);
    let mut files = Vec::new();
    walk(if root.as_os_str().is_empty() { Path::new(".") } else { &root }, &mut files);
    let parsed: Vec<_> = files.iter().map(|f| {
        let text = std::fs::read_to_string(f).unwrap().replace("\r\n", "\n");
        let ranges = test_ranges(&text).unwrap_or_else(|at| panic!("{}：第 {} 行附近找不到結尾，守門無法判斷哪裡是測試碼", rel_of(&root, f), line_of(&text, at)));
        let includes = include_targets(&text);
        (normalized(f), text, ranges, includes)
    }).collect();
    let mut out: BTreeSet<PathBuf> = BTreeSet::new();
    for (f, text, ranges, _) in &parsed {
        for (start, end, path_attr) in ranges {
            let mut body = text[*start..*end].trim();
            while body.starts_with("#[") {
                body = body[match_close(body, 1, b'[', b']').expect("屬性沒有結尾")..].trim_start();
            }
            if body.starts_with("pub") {
                body = body[3..].trim_start();
                if body.starts_with('(') {
                    body = body[match_close(body, 0, b'(', b')').expect("括號沒有結尾")..].trim_start();
                }
            }
            if let Some(name) = body.strip_prefix("mod ").and_then(|r| r.trim().strip_suffix(';')) {
                if let Some(found) = declared_file(f, name.trim(), path_attr.as_deref()).into_iter().find(|p| p.is_file()) {
                    out.insert(normalized(&found));
                }
            }
        }
    }
    loop {
        let mut changed = false;
        for t in out.clone() {
            let stem = t.file_stem().unwrap().to_string_lossy().to_string();
            let sub = if stem == "mod" { t.parent().unwrap().to_path_buf() } else { t.parent().unwrap().join(&stem) };
            if sub.is_dir() {
                let mut inner = Vec::new();
                walk(&sub, &mut inner);
                for p in inner { changed |= out.insert(normalized(&p)); }
            }
        }
        for (f, _, ranges, includes) in &parsed {
            let whole = out.contains(f);
            for (at, rel) in includes {
                if whole || ranges.iter().any(|(start, end, _)| *start <= *at && *at < *end) {
                    let target = normalized(&f.parent().unwrap().join(rel));
                    if target.starts_with(&root) && target.extension().is_some_and(|x| x == "rs") && target.is_file() {
                        changed |= out.insert(target);
                    }
                }
            }
        }
        if !changed { break; }
    }
    out.iter().filter(|t| t.starts_with(&root)).map(|t| rel_of(&root, t)).collect()
}

pub(crate) fn prod_files(root: &Path) -> Vec<(String, String)> {
    let skip = external_test_files(root);
    let mut files = Vec::new();
    walk(root, &mut files);
    assert!(files.len() >= 300, "掃到的 .rs 太少（{}），路徑不對？", files.len());
    assert!(skip.len() >= 50, "反推出的外部測試檔只有 {} 個，反推失效？", skip.len());
    let mut out = Vec::new();
    for f in files {
        let rel = rel_of(root, &f);
        if skip.contains(&rel) {
            continue;
        }
        let text = std::fs::read_to_string(&f).unwrap().replace("\r\n", "\n");
        let prod = prod_source_of(&rel, &text);
        out.push((rel, prod));
    }
    out
}

/// 一支檔拆成「本檔＋同名資料夾裡的子模組檔」之後，掃原始碼找字的守門改讀這個：
/// 回那個檔與它資料夾底下所有子模組檔（不含外部測試檔）接起來的原文，子檔照路徑排在前、本檔在最後
/// （舊測試常「切到測試模組為止」，本檔的測試模組宣告在尾巴，這樣子檔不會被切掉）。
/// 同一個 `rel`（相對 src，例如 "launch/term.rs"）只讀一次。
pub(crate) fn module_source(rel: &str) -> &'static str {
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<std::collections::BTreeMap<String, &'static str>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(s) = cache.lock().unwrap().get(rel) {
        return s;
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let skip = external_test_files(&root);
    let main = root.join(rel);
    let mut files = Vec::new();
    let dir = main.with_extension("");
    if dir.is_dir() {
        let mut kids = Vec::new();
        walk(&dir, &mut kids);
        kids.sort();
        files.extend(kids.into_iter().filter(|k| !skip.contains(&rel_of(&root, k))));
    }
    files.push(main.clone());
    // 切檔腳本替沒寫 pub 的項目加了 pub(super)；掃原始碼找字的測試看的是切之前的寫法，子模組檔讀進來時把它拿掉（本檔最後一個、原樣）
    let un_split = |t: String| -> String {
        let mut out = String::with_capacity(t.len());
        let mut rest = t.as_str();
        while let Some(i) = rest.find("pub(super) ") {
            let after = &rest[i + "pub(super) ".len()..];
            let is_item = ["fn ", "async fn ", "unsafe fn ", "struct ", "enum ", "const ", "static ", "type ", "trait "].iter().any(|k| after.starts_with(k));
            out.push_str(&rest[..i]);
            if !is_item {
                out.push_str("pub(super) ");
            }
            rest = after;
        }
        out.push_str(rest);
        out
    };
    let last = files.len().saturating_sub(1);
    // lib.rs 的 generate_handler! 清單裡，命令名前面的「子模組::」是切檔加的；看原文的測試要的是切之前的清單，讀進來時拿掉
    let kid_names: Vec<String> = files.iter().take(last).filter_map(|f| f.file_stem().map(|s| s.to_string_lossy().to_string())).collect();
    // 本檔裡切檔腳本加的重新匯出（`use self::子模組::{…};`，連同它上面的屬性行）也拿掉，免得名字在文字裡多出現一次
    let drop_reexports = |t: String| -> String {
        let is_reexport = |l: &str| {
            let l = l.trim_start_matches("pub(crate) ").trim_start_matches("pub ");
            l.starts_with("use self::") && l.ends_with("};") && kid_names.iter().any(|n| l.starts_with(&format!("use self::{n}::{{")))
        };
        let lines: Vec<&str> = t.lines().collect();
        let mut keep = vec![true; lines.len()];
        for (i, l) in lines.iter().enumerate() {
            if is_reexport(l) {
                keep[i] = false;
                let mut j = i;
                while j > 0 && (lines[j - 1].starts_with("#[allow(unused_imports)]") || lines[j - 1].starts_with("#[cfg")) {
                    j -= 1;
                    keep[j] = false;
                }
            }
        }
        lines.iter().zip(keep).filter(|(_, k)| *k).map(|(l, _)| *l).collect::<Vec<_>>().join("\n")
    };
    let strip_paths = |t: String| -> String {
        let t = drop_reexports(t);
        if rel != "lib.rs" {
            return t;
        }
        let mut out = t;
        for n in &kid_names {
            let pat = format!("{n}::");
            let mut res = String::with_capacity(out.len());
            let mut rest = out.as_str();
            while let Some(i) = rest.find(&pat) {
                let before_ok = !rest[..i].ends_with(|c: char| c.is_alphanumeric() || c == '_' || c == ':');
                let after_ok = rest[i + pat.len()..].starts_with(|c: char| c.is_alphanumeric() || c == '_');
                res.push_str(&rest[..i]);
                if !(before_ok && after_ok) {
                    res.push_str(&pat);
                }
                rest = &rest[i + pat.len()..];
            }
            res.push_str(rest);
            out = res;
        }
        out
    };
    let text = files
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let t = std::fs::read_to_string(f).unwrap().replace("\r\n", "\n");
            if i == last {
                strip_paths(t)
            } else {
                un_split(t)
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let leaked: &'static str = Box::leak(text.into_boxed_str());
    cache.lock().unwrap().insert(rel.to_string(), leaked);
    leaked
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 字串裡的大括號不算() {
        let s = "fn a() {}\n#[cfg(test)]\nmod tests {\n    fn b() { let s = \"}\"; let t = \"{ \\\" }\"; }\n}\nfn after() {}\n";
        let p = prod_source(s);
        assert!(p.contains("fn a()") && p.contains("fn after()") && !p.contains("fn b()"), "{p}");
        // 正式碼的字串裡有 }：後面的程式照常保留（不會被當成區塊結尾）
        let s2 = "fn a() { let s = \"}\"; }\n#[cfg(test)]\nfn t() { x(); }\nfn after() { std::fs::write(\"x.json\", \"\"); }\n";
        let p2 = prod_source(s2);
        assert!(p2.contains("let s = \"}\"") && p2.contains("fn after()") && !p2.contains("fn t()"), "{p2}");
    }

    #[test]
    fn 註解裡的大括號不算() {
        let s = "#[cfg(test)]\nmod tests {\n    // }\n    /* } /* } */ } */\n    fn b() {}\n}\nfn after() {}\n";
        let p = prod_source(s);
        assert!(p.contains("fn after()") && !p.contains("fn b()"), "{p}");
        // 測試區之外的註解原樣保留
        assert!(prod_source("// { 註解\nfn a() {}\n").contains("// { 註解"));
    }

    #[test]
    fn raw_string內的括號與引號不算() {
        let s = "#[cfg(test)]\nmod tests {\n    const A: &str = r\"}\";\n    const B: &str = r#\"} \" } \"#;\n    const C: &[u8] = br##\"}\"# }\"##;\n    fn b() {}\n}\nfn after() {}\n";
        let p = prod_source(s);
        assert!(p.contains("fn after()") && !p.contains("fn b()") && !p.contains("const C"), "{p}");
    }

    #[test]
    fn 字元字面值與生命週期() {
        let s = "#[cfg(test)]\nmod tests {\n    fn b<'a>(x: &'a str) -> &'a str { let c = '}'; let d = '{'; let e = '\\''; let f = '\\u{7d}'; x }\n}\nfn after<'a>(x: &'a str) -> &'a str { x }\n";
        let p = prod_source(s);
        assert!(p.contains("fn after<'a>") && !p.contains("fn b<"), "{p}");
        // 生命週期之後的 { 要照常數：'static 不能被當成字元字面值吞掉後面的括號
        let s2 = "#[cfg(test)]\nfn t() -> &'static str { \"x\" }\nfn after() {}\n";
        let p2 = prod_source(s2);
        assert!(p2.contains("fn after()") && !p2.contains("fn t()"), "{p2}");
        // 中文字元字面值
        let s3 = "#[cfg(test)]\nfn t() { let c = '中'; }\nfn after() {}\n";
        assert!(prod_source(s3).contains("fn after()"));
    }

    #[test]
    fn 測試模組後面還有正式碼_比照account_rs的結構() {
        let s = "fn head() {}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n    fn t() {}\n}\n\nfn tail_prod() { std::fs::write(\"x.json\", \"\"); }\n";
        let p = prod_source(s);
        assert!(p.contains("fn head()") && p.contains("tail_prod") && !p.contains("fn t()"), "{p}");
        // 真實檔案：bridge/core/fail_notice.rs 的行內測試模組（notice_tests）後面還有 `note_if_notice` 這些正式碼，要掃得到
        // （account.rs 的測試搬出去之後，換用這支檔當真實樣本）
        let real = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge/core/fail_notice.rs")).unwrap().replace("\r\n", "\n");
        let prod = prod_source(&real);
        let test_start = real.find("#[cfg(test)]\nmod notice_tests {").expect("fail_notice.rs 的行內測試模組");
        assert!(real[test_start..].contains("fn note_if_notice("), "fail_notice.rs 的結構變了，這個前提要重新確認");
        assert!(prod.contains("fn note_if_notice("), "測試模組後面的正式碼被切掉了");
        assert!(!prod.contains("fn 廠商名稱的寫法"), "測試碼沒切乾淨");
        assert!(prod.lines().count() == real.lines().count(), "行號要保持不變");
    }

    #[test]
    fn 右大括號後面緊接下一行就是正式碼() {
        let s = "#[cfg(test)]\nmod tests {\n    fn b() {}\n}\nfn after() {}\n";
        assert!(prod_source(s).contains("fn after()"));
        let s2 = "#[cfg(test)]\nmod tests {\n    fn b() {}\n}\nstruct S;\nimpl S { fn z(&self) {} }\n";
        let p = prod_source(s2);
        assert!(p.contains("struct S;") && p.contains("fn z"), "{p}");
        // 沒有結尾空行、檔尾沒換行
        assert_eq!(prod_source("fn a() {}\n#[cfg(test)]\nmod tests {\n}").trim_end_matches('\n'), "fn a() {}");
    }

    #[test]
    fn 巢狀的cfg_test() {
        let s = "fn a() {}\n#[cfg(test)]\nmod outer {\n    #[cfg(test)]\n    mod inner {\n        fn deep() { let s = \"}\"; }\n    }\n    fn mid() {}\n}\nfn after() {}\n";
        let p = prod_source(s);
        assert!(p.contains("fn a()") && p.contains("fn after()") && !p.contains("deep") && !p.contains("mid"), "{p}");
        // 正式碼 mod 裡面的 #[cfg(test)] 項目：只拿掉那一個，同層其他項目保留
        let s2 = "mod m {\n    fn keep1() {}\n    #[cfg(test)]\n    fn only_test() {}\n    #[cfg(test)]\n    mod tests { fn t() {} }\n    fn keep2() {}\n}\n";
        let p2 = prod_source(s2);
        assert!(p2.contains("keep1") && p2.contains("keep2") && !p2.contains("only_test") && !p2.contains("fn t()"), "{p2}");
    }

    #[test]
    fn 其他項目種類與屬性寫法() {
        let s = "#[cfg(test)]\n#[allow(dead_code)]\nconst T: [u8; 2] = [1; 2];\n#[cfg(test)]\nuse a::{b, c};\n#[cfg(test)]\nstruct S(i32);\n#[cfg(test)]\nimpl S { fn x() {} }\n#[cfg(all(test, windows))]\nmod w;\n#[cfg(not(test))]\nfn prod_only() {}\n#[cfg(any(test, feature = \"x\"))]\nfn both() {}\nfn end() {}\n";
        let p = prod_source(s);
        assert!(p.contains("prod_only") && p.contains("both") && p.contains("fn end()"), "{p}");
        for gone in ["const T", "use a::", "struct S", "impl S", "mod w"] {
            assert!(!p.contains(gone), "{gone} 沒被拿掉：{p}");
        }
        // 屬性字串裡剛好有 test 字樣、註解與字串裡的 #[cfg(test)] 都不算
        let s2 = "// #[cfg(test)]\nlet a = \"#[cfg(test)] fn x() {}\";\nfn keep() {}\n";
        assert_eq!(prod_source(s2), s2);
        // 整個檔都是測試：#![cfg(test)]
        assert!(prod_source("#![cfg(test)]\nfn a() {}\n").trim().is_empty());
    }

    #[test]
    fn 由宣告反推外部測試檔() {
        let tmp = std::env::temp_dir().join(format!("asn_src_scan_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("sub/suite")).unwrap();
                let w = |p: &str, t: &str| std::fs::write(tmp.join(p), t).unwrap();
        w("lib.rs", "#[cfg(test)]\nmod boottime;\nmod real;\n#[cfg(test)]\n#[path = \"odd/name.rs\"]\nmod renamed;\n#[cfg(not(test))]\nmod notest;\n");
        std::fs::create_dir_all(tmp.join("odd")).unwrap();
        w("odd/name.rs", "fn x() {}\n");
        w("boottime.rs", "fn t() {}\n");
        w("real.rs", "#[cfg(test)]\nmod checks;\npub(crate) fn r() {}\n");
        std::fs::create_dir_all(tmp.join("real")).unwrap();
        w("real/checks.rs", "mod nested;\n");
        std::fs::create_dir_all(tmp.join("real/checks")).unwrap();
        w("real/checks/nested.rs", "fn n() {}\n");
        w("notest.rs", "fn p() {}\n");
        w("sub/mod.rs", "#[cfg(test)]\nmod suite;\n");
        w("sub/suite/mod.rs", "fn s() {}\n");
        w("sub/suite/more.rs", "fn m() {}\n");
        let got = external_test_files(&tmp);
        let want: BTreeSet<String> = ["boottime.rs", "odd/name.rs", "real/checks.rs", "real/checks/nested.rs", "sub/suite/mod.rs", "sub/suite/more.rs"].iter().map(|s| s.to_string()).collect();
        assert_eq!(got, want);
        // 檔名叫 tests.rs 但沒有任何 #[cfg(test)] 宣告它：不靠檔名慣例，所以不排除
        assert!(!got.contains("real.rs") && !got.contains("notest.rs"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn 結構不完整的原始碼會panic() {
        // 測試模組沒有收尾、屬性沒有收尾、項目沒有收尾：都不能悄悄當成到檔尾
        for bad in ["fn a() {}\n#[cfg(test)]\nmod tests {\n    fn b() {\n", "#[cfg(test)\nfn a() {}\n", "#[cfg(test)]\nfn a()\n", "#[cfg(test)]\nconst X: [u8; 2] = [1, 2\n"] {
            assert!(try_prod_source(bad).is_err(), "應該判成結構不完整：{bad}");
            assert!(std::panic::catch_unwind(|| prod_source(bad)).is_err(), "prod_source 應該 panic：{bad}");
        }
        // 訊息要講第幾行
        assert_eq!(try_prod_source("fn a() {}\n\n#[cfg(test)]\nmod tests {\n"), Err(4));
        // 完整的不受影響
        assert!(try_prod_source("#[cfg(test)]\nmod tests {}\n").is_ok());
    }

    #[test]
    fn prod_source_of的panic訊息帶出被掃的檔名() {
        let bad = "fn a() {}\n#[cfg(test)]\nmod tests {\n    fn b() {\n";
        let err = std::panic::catch_unwind(|| prod_source_of("some/dir/foo.rs", bad)).unwrap_err();
        let msg = err.downcast_ref::<String>().cloned().or_else(|| err.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
        assert!(msg.contains("some/dir/foo.rs") && msg.contains("第 3 行"), "訊息要帶檔名與行號：{msg}");
        // 完整的原始碼行為與 prod_source 相同
        let ok = "fn a() {}\n#[cfg(test)]\nmod tests {}\nfn z() {}\n";
        assert_eq!(prod_source_of("x.rs", ok), prod_source(ok));
    }

    #[test]
    fn crlf原始碼行數與行號不變() {
        let s = "fn a() {}\r\n#[cfg(test)]\r\nmod tests {\r\n    fn b() { let s = \"}\"; }\r\n}\r\nfn after() {}\r\n";
        let p = prod_source(s);
        assert_eq!(p.lines().count(), s.lines().count(), "{p:?}");
        assert_eq!(p.lines().position(|l| l.contains("fn after()")), s.lines().position(|l| l.contains("fn after()")), "行號要一樣");
        assert!(p.contains("fn a()") && !p.contains("fn b()"));
        let s2 = "fn run() {\r\n        connect();\r\n}\r\n#[cfg(test)]\r\nmod tests {\r\n    fn t() {}\r\n}\r\n";
        let p2 = prod_source(s2);
        assert!(p2.contains("fn run() {\n        connect();"), "{p2:?}");
        assert!(!p2.contains('\r') && !p2.contains("fn t()"), "{p2:?}");
        assert!(!strip_comments(s2).contains('\r'));
    }

    #[test]
    fn 去註解但保留字串() {
        let s = "let a = \"// 不是註解\"; // 行尾 .json
/* 多行
.json */ let b = 1;
";
        let p = strip_comments(s);
        assert!(p.contains("\"// 不是註解\"") && !p.contains(".json") && p.contains("let b = 1;"), "{p}");
        assert_eq!(p.lines().count(), s.lines().count());
    }

    #[test]
    fn 真實的src_掃得到外部測試檔() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let ext = external_test_files(&root);
        // 檔名不符慣例（不叫 tests.rs、也不是 *_tests.rs）、只靠宣告反推的測試檔也要在
        for f in ["util/golden_util.rs", "util/test_guard.rs", "bridge/engines/golden.rs", "launch/term_live_mux.rs", "settings/guard_tests.rs", "settings/src_scan.rs", "view/term_remote/tests.rs"] {
            assert!(ext.contains(f), "{f} 沒被反推成測試檔");
        }
        // 沒有 #[cfg(test)] 宣告的檔（只是 cfg_attr 加 allow 的正式模組）不能被當成測試檔
        assert!(!ext.contains("settings/raw.rs") && !ext.contains("accounts/account.rs") && !ext.contains("shell/boottime.rs") && !ext.contains("device/known_pick.rs"));
        eprintln!("外部測試檔共 {} 個", ext.len());
        let all = prod_files(&root);
        assert!(all.iter().any(|(r, p)| r == "settings/raw.rs" && !p.is_empty()));
        assert!(all.iter().all(|(r, _)| !ext.contains(r)));
    }

    #[test]
    fn include進測試模組的檔不算正式碼_正式碼的include照算() {
        let tmp = std::env::temp_dir().join(format!("asn_src_scan_include_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("term")).unwrap();
        let w = |p: &str, t: &str| std::fs::write(tmp.join(p), t).unwrap();
        w("lib.rs", "mod prod;\nmod term;\n#[cfg(test)]\nmod checks;\n#[cfg(test)]\nmod tests { include!(\"inline_tests.rs\"); }\n");
        w("checks.rs", "mod inner { include!(\"shared_tests.rs\"); }\n");
        w("shared_tests.rs", "mod deep { include!(\"deep_tests.rs\"); }\n");
        w("term.rs", "#[cfg(test)]\nmod tests;\n");
        w("term/tests.rs", "mod other { include!(\"../term_other_tests.rs\"); }\n");
        for f in ["deep_tests.rs", "inline_tests.rs", "term_other_tests.rs", "prod_part.rs", "notest_part.rs", "fake.rs", "str_part.rs"] { w(f, "fn x() {}\n"); }
        w("prod.rs", "include!(\"prod_part.rs\");\n#[cfg(not(test))]\nmod notest { include!(\"notest_part.rs\"); }\nconst S: &str = \"include!(\\\"fake.rs\\\")\";\nconst T: &str = include_str!(\"str_part.rs\");\n");
        let want: BTreeSet<String> = ["checks.rs", "deep_tests.rs", "inline_tests.rs", "shared_tests.rs", "term/tests.rs", "term_other_tests.rs"].iter().map(|s| s.to_string()).collect();
        assert_eq!(external_test_files(&tmp), want);
        let _ = std::fs::remove_dir_all(&tmp);
        let ext = external_test_files(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
        for f in ["launch/term_other_account_tests.rs", "launch/term_window_ask_tests.rs", "launch/mux_round_keyless_tests.rs", "launch/stuck_prompt_unkeyed_tests.rs", "launch/term_remote_trust_tests.rs"] {
            assert!(ext.contains(f), "{f} 沒被反推成測試檔");
        }
        assert!(!ext.contains("launch/mux_round.rs") && !ext.contains("launch/stuck_prompt.rs"));
    }
}
