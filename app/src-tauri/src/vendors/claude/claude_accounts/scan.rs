//! .claude.json 頂層欄位掃描：找出、換掉帳號資料那一段，與從那一段讀 email／編號。
use super::*;

// ---------- .claude.json：只動 oauthAccount 這一段文字 ----------
pub(super) use crate::claude_json::skip_ws;

pub(super) use crate::claude_json::skip_value;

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
    let (mut val, mut key_at) = (None, None);
    let top = crate::claude_json::scan_top_members(text, |ks, ke, vs, ve| {
        if &text[ks + 1..ke - 1] == KEY {
            val = Some((vs, ve));
            key_at = Some(ks);
        }
    })
    .ok_or_else(|| AccErr::Corrupt(".claude.json 不是合法的 JSON 物件，已停止（沒有改任何檔案）"))?;
    Ok(Top { val, key_at, first_key: top.first_key, close: top.close, members: top.members })
}

pub(super) use crate::claude_json::line_indent;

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

pub(super) fn current_fragment(home: &Path) -> R<Option<(String, String)>> {
    fragment_at(&cj_path(home))
}

pub(super) fn fragment_at(path: &Path) -> R<Option<(String, String)>> {
    let Ok(text) = std::fs::read_to_string(path) else { return Ok(None) };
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
