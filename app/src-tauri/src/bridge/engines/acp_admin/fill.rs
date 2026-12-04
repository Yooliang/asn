//! 使用者確認後替設定檔（agents.json）缺固定編號的夥伴補編號（#2702）。
//! 載入時設定檔一個字都不改（#2479 不變）；只有使用者在畫面按了確認才走這裡，而且是改設定檔的唯一出口。
//! 保留原檔格式的做法：不重寫整份 JSON（會洗掉縮排、單行陣列與換行），而是在原文裡只插入／替換那一筆的 worker_id，
//! 其餘位元組逐字不動（含 BOM、CRLF）。改完讀回驗證，不對就用備份還原。
use serde_json::Value;
use std::path::{Path, PathBuf};

/// 改前備份最多留幾份
const FILL_BACKUPS_KEEP: usize = 3;
/// 備份檔名前綴（同資料夾）
const FILL_BACKUP_PREFIX: &str = "agents.json.bak-";
/// 補編號失敗給畫面看的白話（原因與檔案路徑寫進 log）
const FILL_FAILED: &str = "補編號沒有成功，設定沒有被改動；詳情記在這台電腦的記錄裡";
/// 補編號寫進去了但驗證不過、已還原
const FILL_RESTORED: &str = "補編號後檢查沒通過，已恢復原樣；詳情記在這台電腦的記錄裡";
/// 補編號後驗證不過又沒能還原
const FILL_HALF: &str = "補編號沒有成功，而且設定檔沒能恢復原樣；請看這台電腦的記錄，備份檔在設定檔旁邊";

fn json_skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

/// b[i] 是引號：回字串結束後的位置
fn json_skip_str(b: &[u8], i: usize) -> usize {
    let mut i = i + 1;
    while i < b.len() && b[i] != b'"' {
        i += if b[i] == b'\\' { 2 } else { 1 };
    }
    i + 1
}

/// 一個值（字串、物件、陣列、數字或字面值）結束後的位置；原文已確認是合法 JSON
fn json_skip_val(b: &[u8], mut i: usize) -> usize {
    match b[i] {
        b'"' => json_skip_str(b, i),
        b'{' | b'[' => {
            let mut depth = 0usize;
            while i < b.len() {
                match b[i] {
                    b'"' => {
                        i = json_skip_str(b, i);
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return i + 1;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            i
        }
        _ => {
            while i < b.len() && !matches!(b[i], b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n') {
                i += 1;
            }
            i
        }
    }
}

/// 物件（b[open] 是左大括號）的每個成員：(鍵, 值在原文的起訖)
fn json_members(b: &[u8], open: usize) -> Vec<(String, (usize, usize))> {
    let mut out = vec![];
    let mut i = json_skip_ws(b, open + 1);
    while i < b.len() && b[i] != b'}' {
        let ke = json_skip_str(b, i);
        let key = std::str::from_utf8(&b[i..ke]).ok().and_then(|s| serde_json::from_str::<String>(s).ok()).unwrap_or_default();
        i = json_skip_ws(b, json_skip_ws(b, ke) + 1);
        let ve = json_skip_val(b, i);
        out.push((key, (i, ve)));
        i = json_skip_ws(b, ve);
        if i < b.len() && b[i] == b',' {
            i = json_skip_ws(b, i + 1);
        }
    }
    out
}

/// 根物件裡 workers 陣列每一筆的位置（是物件的才給左大括號位置，其他給 None）
fn worker_spans(b: &[u8]) -> Vec<Option<usize>> {
    let root = json_skip_ws(b, 0);
    let Some((_, (start, _))) = json_members(b, root).into_iter().rev().find(|(k, _)| k == "workers") else { return vec![] };
    let mut out = vec![];
    let mut i = json_skip_ws(b, start + 1);
    while i < b.len() && b[i] != b']' {
        out.push((b[i] == b'{').then_some(i));
        i = json_skip_ws(b, json_skip_val(b, i));
        if i < b.len() && b[i] == b',' {
            i = json_skip_ws(b, i + 1);
        }
    }
    out
}

/// 這一筆算「缺固定編號」嗎：照載入時的判斷（沒寫、不是字串、空白都算缺），關著（enabled:false）的不管
fn needs_worker_id(v: &Value) -> bool {
    v.is_object() && v.get("enabled").and_then(Value::as_bool) != Some(false) && !v.get("worker_id").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
}

/// 產生補完後的新原文：回 (新原文, 補了哪幾筆的名字)。只動缺的那幾筆，其餘位元組不動
fn filled_text(text: &str, parsed: &Value, mut new_id: impl FnMut() -> String) -> Result<(String, Vec<String>), String> {
    let list = parsed.get("workers").and_then(Value::as_array).ok_or("缺少 workers 陣列")?;
    let spans = worker_spans(text.as_bytes());
    if spans.len() != list.len() {
        return Err(format!("workers 位置對不上（原文 {} 筆、解析 {} 筆）", spans.len(), list.len()));
    }
    let b = text.as_bytes();
    let mut edits: Vec<(usize, usize, String)> = vec![];
    let mut names = vec![];
    for (v, span) in list.iter().zip(&spans) {
        let Some(open) = *span else { continue };
        if !needs_worker_id(v) {
            continue;
        }
        let id = new_id();
        names.push(v.get("name").and_then(Value::as_str).unwrap_or("").to_string());
        match json_members(b, open).into_iter().rev().find(|(k, _)| k == "worker_id") {
            Some((_, (s, e))) => edits.push((s, e, format!("\"{id}\""))),
            None => {
                let next = json_skip_ws(b, open + 1);
                let comma = if b.get(next) == Some(&b'}') { "" } else { "," };
                edits.push((open + 1, open + 1, format!("{}\"worker_id\": \"{id}\"{comma}", &text[open + 1..next])));
            }
        }
    }
    let mut out = text.to_string();
    for (s, e, ins) in edits.into_iter().rev() {
        out.replace_range(s..e, &ins);
    }
    Ok((out, names))
}

/// 改前備份、只留最近幾份。備份寫不出來就不改（回原因）
fn backup_agents(file: &Path, text: &str) -> Result<PathBuf, String> {
    let dir = file.parent().unwrap_or(Path::new("."));
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let bak = dir.join(format!("{FILL_BACKUP_PREFIX}{ms:016}"));
    crate::settings::atomic::write(&bak, text.as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("備份寫不出來（{}）：{e}", bak.display()))?;
    let mut old: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(FILL_BACKUP_PREFIX))).collect();
    old.sort();
    let drop = old.len().saturating_sub(FILL_BACKUPS_KEEP);
    for p in &old[..drop] {
        let _ = std::fs::remove_file(p); // 清舊備份失敗不影響補編號；留著而已
    }
    Ok(bak)
}

/// 使用者確認後，替寫在設定檔（agents.json）、缺固定編號的內建通道夥伴補上固定編號；回補了哪幾位的名字（沒有缺的回空，不建備份、不動檔）。
/// 不收名字：補全部缺的；已有編號的一個字都不動。編號一律用 `new_worker_id`（亂數，不由名字推導）。
/// 流程：讀檔→產生新原文→改前備份→原子寫入→讀回驗證（解析結果必須剛好等於預期）→不對就用備份還原。
/// 給畫面的是白話；原因與檔案路徑一律交給 `log`
pub fn fill_keyless_config(agents_file: &Path, log: &dyn Fn(String)) -> Result<Vec<String>, String> {
    fill_with(agents_file, log, &|p, bytes| crate::settings::atomic::write(p, bytes, crate::settings::atomic::SETTINGS))
}

/// [`fill_keyless_config`] 的本體：`write` 是主要那一次寫入（測試用它注入寫壞／寫失敗）；還原與備份一律走真的寫入
fn fill_with(agents_file: &Path, log: &dyn Fn(String), write: &dyn Fn(&Path, &[u8]) -> std::io::Result<()>) -> Result<Vec<String>, String> {
    let fail = |why: String, screen: &str| {
        log(format!("acp: 補編號失敗（{}）：{why}", agents_file.display()));
        Err(screen.to_string())
    };
    let bytes = match std::fs::read(agents_file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return fail(format!("讀不到：{e}"), FILL_FAILED),
    };
    let Ok(text) = String::from_utf8(bytes.clone()) else { return fail("不是 UTF-8".into(), FILL_FAILED) };
    let body = text.trim_start_matches('\u{feff}');
    let parsed: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(format!("不是合法的 JSON：{e}"), FILL_FAILED),
    };
    let bom = text.len() - body.len();
    let (new_body, names) = match filled_text(body, &parsed, super::super::new_worker_id) {
        Ok(r) => r,
        Err(e) => return fail(e, FILL_FAILED),
    };
    if names.is_empty() {
        return Ok(vec![]);
    }
    let expected: Value = match serde_json::from_str(&new_body) {
        Ok(v) => v,
        Err(e) => return fail(format!("產生的新內容不合法（沒有寫檔）：{e}"), FILL_FAILED),
    };
    let new_text = format!("{}{new_body}", &text[..bom]);
    let bak = match backup_agents(agents_file, &text) {
        Ok(p) => p,
        Err(e) => return fail(e, FILL_FAILED),
    };
    let restore = || crate::settings::atomic::write(agents_file, &bytes, crate::settings::atomic::SETTINGS);
    let verdict = match write(agents_file, new_text.as_bytes()) {
        Err(e) => Err(format!("寫入失敗：{e}")),
        Ok(()) => match std::fs::read_to_string(agents_file) {
            Err(e) => Err(format!("寫完讀不回來：{e}")),
            Ok(back) => match serde_json::from_str::<Value>(back.trim_start_matches('\u{feff}')) {
                Err(e) => Err(format!("寫完讀回不是合法 JSON：{e}")),
                Ok(v) if v != expected => Err("寫完讀回的內容和預期不一致".to_string()),
                Ok(_) => Ok(()),
            },
        },
    };
    match verdict {
        Ok(()) => {
            log(format!("acp: 已替設定檔補固定編號（{} 位：{}），改前備份 {}", names.len(), names.join("、"), bak.display()));
            Ok(names)
        }
        Err(why) => match restore() {
            Ok(()) => fail(format!("{why}；已用改前內容還原（備份 {}）", bak.display()), FILL_RESTORED),
            Err(e) => fail(format!("{why}；還原也失敗：{e}（備份 {}）", bak.display()), FILL_HALF),
        },
    }
}

#[cfg(test)]
mod tests;
