//! .claude.json 頂層欄位掃描：找出、換掉帳號資料那一段，與從那一段讀 email／編號。
use super::*;

// ---------- .claude.json：只動 oauthAccount 這一段文字 ----------
pub(super) fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && (b[i] as char).is_ascii_whitespace() {
        i += 1;
    }
    i
}

pub(super) fn skip_string(b: &[u8], mut i: usize) -> Option<usize> {
    // b[i] == '"'；回傳結尾引號之後
    i += 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return Some(i + 1),
            _ => i += 1,
        }
    }
    None
}

pub(super) fn skip_value(b: &[u8], i: usize) -> Option<usize> {
    match *b.get(i)? {
        b'"' => skip_string(b, i),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut j = i;
            while j < b.len() {
                match b[j] {
                    b'"' => {
                        j = skip_string(b, j)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth = depth.checked_sub(1)?;
                        if depth == 0 {
                            return Some(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            None
        }
        _ => {
            let mut j = i;
            while j < b.len() && !matches!(b[j], b',' | b'}' | b']') && !(b[j] as char).is_ascii_whitespace() {
                j += 1;
            }
            Some(j)
        }
    }
}

pub(super) struct Top {
    /// oauthAccount 值的文字範圍
    pub(super) val: Option<(usize, usize)>,
    /// oauthAccount 鍵（含引號）起點
    pub(super) key_at: Option<usize>,
    /// 第一個鍵的起點（偵測縮排用）
    pub(super) first_key: Option<usize>,
    /// 最後一個 `}` 的位置
    pub(super) close: usize,
    pub(super) members: usize,
}

pub(super) fn scan_top(text: &str) -> R<Top> {
    let b = text.as_bytes();
    let bad = || AccErr::Corrupt(".claude.json 不是合法的 JSON 物件，已停止（沒有改任何檔案）");
    let mut i = skip_ws(b, if text.starts_with('\u{feff}') { 3 } else { 0 });
    if b.get(i) != Some(&b'{') {
        return Err(bad());
    }
    i += 1;
    let mut t = Top { val: None, key_at: None, first_key: None, close: 0, members: 0 };
    loop {
        i = skip_ws(b, i);
        match b.get(i) {
            Some(b'}') => {
                t.close = i;
                return Ok(t);
            }
            Some(b'"') => {
                let ks = i;
                let ke = skip_string(b, i).ok_or_else(bad)?;
                i = skip_ws(b, ke);
                if b.get(i) != Some(&b':') {
                    return Err(bad());
                }
                i = skip_ws(b, i + 1);
                let ve = skip_value(b, i).ok_or_else(bad)?;
                t.first_key.get_or_insert(ks);
                t.members += 1;
                if &text[ks + 1..ke - 1] == KEY {
                    t.val = Some((i, ve));
                    t.key_at = Some(ks);
                }
                i = skip_ws(b, ve);
                if b.get(i) == Some(&b',') {
                    i += 1;
                }
            }
            _ => return Err(bad()),
        }
    }
}

pub(super) fn line_indent(text: &str, at: usize) -> String {
    let ls = text[..at].rfind('\n').map(|p| p + 1).unwrap_or(0);
    let pre = &text[ls..at];
    if pre.chars().all(|c| c == ' ' || c == '\t') {
        pre.to_string()
    } else {
        String::new()
    }
}

/// 取出 oauthAccount 的原文（連同換行與欄位順序），縮排拿掉鍵所在行的縮排
pub fn extract_fragment(cj: &str) -> R<Option<String>> {
    let t = scan_top(cj)?;
    let Some((s, e)) = t.val else { return Ok(None) };
    let ind = line_indent(cj, t.key_at.unwrap_or(s));
    let raw = &cj[s..e];
    let ded: Vec<String> = raw.split('\n').enumerate().map(|(n, l)| if n > 0 { l.strip_prefix(ind.as_str()).unwrap_or(l).to_string() } else { l.to_string() }).collect();
    Ok(Some(ded.join("\n")))
}

/// 只替換（或補上）oauthAccount；其餘文字一個字都不動
pub fn replace_fragment(cj: &str, frag: &str) -> R<String> {
    serde_json::from_str::<serde_json::Value>(frag).map_err(|_| AccErr::Corrupt("帳號庫裡的帳號資訊壞了"))?;
    let t = scan_top(cj)?;
    let reindent = |ind: &str| frag.split('\n').enumerate().map(|(n, l)| if n > 0 { format!("{ind}{l}") } else { l.to_string() }).collect::<Vec<_>>().join("\n");
    let out = if let Some((s, e)) = t.val {
        let ind = line_indent(cj, t.key_at.unwrap_or(s));
        format!("{}{}{}", &cj[..s], reindent(&ind), &cj[e..])
    } else {
        let before = cj[..t.close].trim_end().len();
        let multiline = t.first_key.map(|k| cj[..k].contains('\n')).unwrap_or(false);
        let ind = t.first_key.map(|k| line_indent(cj, k)).unwrap_or_else(|| "  ".into());
        let sep = if t.members > 0 { "," } else { "" };
        if multiline || t.members == 0 {
            format!("{}{}\n{}\"{}\": {}{}", &cj[..before], sep, ind, KEY, reindent(&ind), &cj[before..])
        } else {
            format!("{}{}\"{}\":{}{}", &cj[..before], sep, KEY, frag, &cj[before..])
        }
    };
    serde_json::from_str::<serde_json::Value>(out.trim_start_matches('\u{feff}')).map_err(|_| AccErr::Corrupt("替換後的 .claude.json 不合法，已停止"))?;
    Ok(out)
}

pub(super) fn field(v: &serde_json::Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

pub(super) fn uuid_of_fragment(frag: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(frag).ok()?;
    v.get("accountUuid")?.as_str().filter(|s| !s.is_empty()).map(String::from)
}

/// 目前登入的 oauthAccount 原文與 accountUuid（檔案不存在、沒有這欄就是 None；檔案壞掉是錯誤）
pub(super) fn current_fragment(home: &Path) -> R<Option<(String, String)>> {
    let Ok(text) = std::fs::read_to_string(cj_path(home)) else { return Ok(None) };
    Ok(extract_fragment(&text)?.and_then(|f| uuid_of_fragment(&f).map(|u| (f, u))))
}

// ---------- 帳號庫 ----------
pub(super) struct Saved {
    /// 正規化後的 email（帳號的識別）
    pub(super) email: String,
    pub(super) dir: PathBuf,
    pub(super) uuid: String,
    pub(super) frag: String,
}

pub(super) fn email_of_fragment(frag: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(frag).ok()?;
    normalize_email(v.get("emailAddress")?.as_str()?)
}
