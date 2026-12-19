use super::super::acp_config::WorkerKey;
use serde_json::Value;
use std::path::{Path, PathBuf};

const FILL_BACKUPS_KEEP: usize = 3;
const FILL_BACKUP_PREFIX: &str = "agents.json.bak-";
const FILL_FAILED: &str = "沒有補成功，原本的設定沒有被改動，請稍後再試。";
const FILL_RESTORED: &str = "補設定時出了問題，已恢復成原本的樣子，請稍後再試。";
const FILL_HALF: &str = "補設定做到一半出了問題，而且沒能完全恢復。請關閉再重新開啟 ASN。";
const FILL_BAD_FORMAT: &str = "ASN 的設定有格式問題，ASN 不會去動它，請到那台電腦把設定改對再試。";
const FILL_CHANGED: &str = "ASN 的設定剛剛被改動過，這次沒有寫入，請再按一次。";
const FILL_BACKUP_STAMP_LEN: usize = 16;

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
        // 鍵名解不出來（原文已先確認是合法 JSON，理論上不會發生）就當空鍵：找不到 workers／worker_id，後面的筆數比對與讀回驗證會擋下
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

/// 要補哪幾筆：(第幾筆, 名字, 新編號)。和載入器用同一個判斷（`normalize_worker`＋名稱重複）：
/// 關著的、載入器不接受的（engine 不是 acp、缺 command、名字不合規、同名重複）一律不補；已有編號的不動
fn plan_fills(parsed: &Value, work_dir: &Path, taken: &dyn Fn(&str) -> bool, mut new_id: impl FnMut() -> String) -> Result<Plan, String> {
    let list = parsed.get("workers").and_then(Value::as_array).ok_or("缺少 workers 陣列")?;
    let mut plan = Plan::default();
    for entry in super::super::acp_config::accepted_entries(list, work_dir) {
        let super::super::acp_config::Entry::Accepted { index, cfg, .. } = entry else { continue };
        if !cfg.worker_id.is_empty() {
            continue;
        }
        if taken(&cfg.name) {
            plan.same_name.push(cfg.name);
        } else {
            plan.fills.push((index, cfg.name, new_id()));
        }
    }
    Ok(plan)
}

#[derive(Default)]
struct Plan {
    fills: Vec<(usize, String, String)>,
    same_name: Vec<String>,
}

/// 補完後「應該長什麼樣」：由原本解析的結果在要補的幾筆設上 worker_id，和手寫掃描器產生的新文字互不相干
fn expected_after(parsed: &Value, plan: &[(usize, String, String)]) -> Value {
    let mut v = parsed.clone();
    for (i, _, id) in plan {
        v["workers"][*i]["worker_id"] = Value::String(id.clone());
    }
    v
}

/// 產生補完後的新原文。只動要補的那幾筆，其餘位元組不動
fn filled_text(text: &str, list_len: usize, plan: &[(usize, String, String)]) -> Result<String, String> {
    let spans = worker_spans(text.as_bytes());
    if spans.len() != list_len {
        return Err(format!("workers 位置對不上（原文 {} 筆、解析 {} 筆）", spans.len(), list_len));
    }
    let b = text.as_bytes();
    let mut edits: Vec<(usize, usize, String)> = vec![];
    for (i, _, id) in plan {
        let Some(open) = spans[*i] else { return Err(format!("workers[{i}] 在原文裡不是物件")) };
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
    Ok(out)
}

/// 改前備份、只留最近幾份。備份寫不出來就不改（回原因）。
/// 不共用 `settings::migrate::backup_old`：它是「每個檔案版本只備份一次、檔名固定、已存在就不動、不清舊的」，
/// 這裡每次補編號都要新留一份帶時間的改前原文、並只留最近 3 份，語意不同
fn backup_agents(file: &Path, text: &str) -> Result<PathBuf, String> {
    let dir = file.parent().unwrap_or(Path::new("."));
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let bak = dir.join(format!("{FILL_BACKUP_PREFIX}{ms:016}"));
    crate::settings::atomic::write(&bak, text.as_bytes(), crate::settings::atomic::SECRET_SETTINGS).map_err(|e| format!("備份寫不出來（{}）：{e}", bak.display()))?;
    Ok(bak)
}

/// 是不是 ASN 自己留的備份檔名：前綴＋剛好 16 位數字。使用者自己取名的（例如 `agents.json.bak-我的備份`）一律不碰
fn is_own_backup_name(candidate: &str) -> bool {
    candidate.strip_prefix(FILL_BACKUP_PREFIX).is_some_and(|s| s.len() == FILL_BACKUP_STAMP_LEN && s.bytes().all(|c| c.is_ascii_digit()))
}

/// 只留最近幾份 ASN 自己的備份。讀不了資料夾、刪不掉都不影響補編號（只影響整理），但原因寫進 log
fn prune_old_backups(dir: &Path, log: &dyn Fn(String)) {
    let entries = match std::fs::read_dir(dir) {
        Ok(it) => it,
        Err(e) => return log(format!("acp: 清舊備份讀不了資料夾（{}）：{e}", dir.display())),
    };
    let mut old: Vec<PathBuf> = vec![];
    for ent in entries {
        match ent {
            Ok(e) if e.file_name().to_str().is_some_and(is_own_backup_name) => old.push(e.path()),
            Ok(_) => {}
            Err(e) => log(format!("acp: 清舊備份時有一項讀不到（{}）：{e}", dir.display())),
        }
    }
    old.sort();
    let drop = old.len().saturating_sub(FILL_BACKUPS_KEEP);
    for p in &old[..drop] {
        if let Err(e) = std::fs::remove_file(p) {
            log(format!("acp: 清舊備份失敗（{}）：{e}", p.display()));
        }
    }
}

pub fn fill_keyless_config(agents_file: &Path, work_dir: &Path, taken: &dyn Fn(&str) -> bool, log: &dyn Fn(String)) -> Result<Vec<(String, String)>, String> {
    fill_with(agents_file, work_dir, taken, log, &|p, bytes| crate::settings::atomic::write(p, bytes, crate::settings::atomic::SECRET_SETTINGS), &backup_agents)
}

fn fill_with(agents_file: &Path, work_dir: &Path, taken: &dyn Fn(&str) -> bool, log: &dyn Fn(String), write: WriteFn, backup: BackupFn) -> Result<Vec<(String, String)>, String> {
    let words = EditWords { action: "補編號", failed: FILL_FAILED, restored: FILL_RESTORED, half: FILL_HALF, bad_format: FILL_BAD_FORMAT, changed: FILL_CHANGED };
    let done = edit_config_with(agents_file, log, write, backup, &words, false, |parsed, body| {
        let Plan { fills: plan, same_name } = plan_fills(parsed, work_dir, taken, super::super::new_worker_id).map_err(|e| EditFail { why: e, screen: FILL_BAD_FORMAT })?;
        if !same_name.is_empty() {
            log(format!("acp: 補編號略過 {} 位和現有夥伴同名的設定（沒有補、不動它們）：{}", same_name.len(), same_name.join("、")));
        }
        if plan.is_empty() {
            return Ok(None);
        }
        let list_len = parsed.get("workers").and_then(Value::as_array).map_or(0, Vec::len);
        let new_body = filled_text(body, list_len, &plan).map_err(|e| EditFail { why: e, screen: FILL_FAILED })?;
        let names: Vec<&str> = plan.iter().map(|(_, n, _)| n.as_str()).collect();
        let edit = ConfigEdit { new_body, expected: expected_after(parsed, &plan), done: format!("acp: 已替設定檔補固定編號（{} 位：{}）", plan.len(), names.join("、")) };
        Ok(Some((edit, plan.into_iter().map(|(_, n, id)| (n, id)).collect::<Vec<_>>())))
    });
    match done {
        Ok(v) => Ok(v.unwrap_or_default()),
        Err(f) => {
            log(format!("acp: 補編號失敗（{}）：{}", agents_file.display(), f.why));
            Err(f.screen.to_string())
        }
    }
}

pub fn read_config_rows(agents_file: &Path) -> Result<Vec<(String, String)>, String> {
    let bytes = match std::fs::read(agents_file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(format!("設定檔讀不到：{e}")),
    };
    let text = String::from_utf8(bytes).map_err(|_| "設定檔不是 UTF-8".to_string())?;
    let parsed: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| format!("設定檔不是合法的 JSON：{e}"))?;
    let list = parsed.get("workers").and_then(Value::as_array).ok_or("設定檔缺少 workers 陣列")?;
    Ok(list.iter().map(|row| (row.get("name").and_then(Value::as_str).unwrap_or_default().to_string(), row.get("worker_id").and_then(Value::as_str).unwrap_or_default().to_string())).collect())
}

pub fn rename_config_worker(agents_file: &Path, key: &WorkerKey, to: &str, log: &dyn Fn(String)) -> Result<(), String> {
    rename_with(agents_file, key, to, log, &|p, bytes| crate::settings::atomic::write(p, bytes, crate::settings::atomic::SECRET_SETTINGS), &backup_agents)
}

fn rename_with(agents_file: &Path, key: &WorkerKey, to: &str, log: &dyn Fn(String), write: WriteFn, backup: BackupFn) -> Result<(), String> {
    let words = EditWords { action: "改名", failed: RENAME_CONFIG_FAILED, restored: RENAME_CONFIG_FAILED, half: RENAME_CONFIG_HALF, bad_format: RENAME_CONFIG_FAILED, changed: RENAME_CONFIG_CHANGED };
    edit_config_with(agents_file, log, write, backup, &words, true, |parsed, body| {
        let list = parsed.get("workers").and_then(Value::as_array).ok_or(EditFail { why: "設定檔缺少 workers 陣列".into(), screen: RENAME_CONFIG_FAILED })?;
        let hits: Vec<usize> = list.iter().enumerate().filter(|(_, row)| key.is_row(row)).map(|(i, _)| i).collect();
        let [i] = hits[..] else {
            return Err(EditFail { why: if hits.is_empty() { "設定檔裡沒有這一筆".into() } else { "設定檔裡有兩筆同一個固定編號".into() }, screen: RENAME_CONFIG_FAILED });
        };
        let from = list[i].get("name").and_then(Value::as_str).unwrap_or_default().to_string();
        let spans = worker_spans(body.as_bytes());
        if spans.len() != list.len() {
            return Err(EditFail { why: format!("workers 位置對不上（原文 {} 筆、解析 {} 筆）", spans.len(), list.len()), screen: RENAME_CONFIG_FAILED });
        }
        let Some(open) = spans[i] else { return Err(EditFail { why: format!("workers[{i}] 在原文裡不是物件"), screen: RENAME_CONFIG_FAILED }) };
        let members = json_members(body.as_bytes(), open);
        let Some((s, e)) = members.iter().rev().find(|(k, _)| k == "name").map(|(_, span)| *span) else {
            return Err(EditFail { why: format!("workers[{i}] 沒有 name"), screen: RENAME_CONFIG_FAILED });
        };
        let mut edits = vec![(s, e, serde_json::to_string(to).unwrap())];
        let mut expected = parsed.clone();
        expected["workers"][i]["name"] = Value::String(to.to_string());
        let cwd_written = list[i].get("cwd").and_then(Value::as_str).map(str::trim).is_some_and(|c| !c.is_empty());
        if !cwd_written {
            let pinned = format!("workers/{from}");
            match members.iter().rev().find(|(k, _)| k == "cwd") {
                Some((_, (cs, ce))) => edits.push((*cs, *ce, serde_json::to_string(&pinned).unwrap())),
                None => {
                    let next = json_skip_ws(body.as_bytes(), open + 1);
                    let comma = if body.as_bytes().get(next) == Some(&b'}') { "" } else { "," };
                    edits.push((open + 1, open + 1, format!("{}\"cwd\": {}{comma}", &body[open + 1..next], serde_json::to_string(&pinned).unwrap())));
                }
            }
            expected["workers"][i]["cwd"] = Value::String(pinned);
        }
        edits.sort_by_key(|(s, _, _)| std::cmp::Reverse(*s));
        let mut new_body = body.to_string();
        for (s, e, ins) in edits {
            new_body.replace_range(s..e, &ins);
        }
        Ok(Some((ConfigEdit { new_body, expected, done: format!("acp: 已改設定檔裡的名字（{from} → {to}）") }, ())))
    })
    .map(|_| ())
    .map_err(|f| {
        log(format!("acp: 改設定檔裡的名字失敗（{}）：{}", agents_file.display(), f.why));
        f.screen.to_string()
    })
}

const RENAME_CONFIG_FAILED: &str = "改名失敗，已恢復原名";
pub(super) const RENAME_CONFIG_HALF: &str = "改名失敗，有檔案沒改回";
pub(super) const RENAME_CONFIG_CHANGED: &str = "設定剛被改動，請再按一次";

type WriteFn<'a> = &'a dyn Fn(&Path, &[u8]) -> std::io::Result<()>;
type BackupFn<'a> = &'a dyn Fn(&Path, &str) -> Result<PathBuf, String>;

struct EditWords {
    action: &'static str,
    failed: &'static str,
    restored: &'static str,
    half: &'static str,
    bad_format: &'static str,
    changed: &'static str,
}

struct EditFail {
    why: String,
    screen: &'static str,
}

struct ConfigEdit {
    new_body: String,
    expected: Value,
    done: String,
}

fn edit_config_with<T>(agents_file: &Path, log: &dyn Fn(String), write: WriteFn, backup: BackupFn, words: &EditWords, missing_is_error: bool, make: impl FnOnce(&Value, &str) -> Result<Option<(ConfigEdit, T)>, EditFail>) -> Result<Option<T>, EditFail> {
    let fail = |why: String, screen: &'static str| EditFail { why, screen };
    let bytes = match std::fs::read(agents_file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !missing_is_error => return Ok(None),
        Err(e) => return Err(fail(format!("讀不到：{e}"), words.failed)),
    };
    let Ok(text) = String::from_utf8(bytes.clone()) else { return Err(fail("不是 UTF-8".into(), words.bad_format)) };
    let body = text.trim_start_matches('\u{feff}');
    let parsed: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return Err(fail(format!("不是合法的 JSON：{e}"), words.bad_format)),
    };
    let bom = text.len() - body.len();
    let Some((edit, out)) = make(&parsed, body)? else { return Ok(None) };
    match serde_json::from_str::<Value>(&edit.new_body) {
        Ok(v) if v == edit.expected => {}
        Ok(_) => return Err(fail("產生的新內容和預期不一致（沒有寫檔）".into(), words.failed)),
        Err(e) => return Err(fail(format!("產生的新內容不合法（沒有寫檔）：{e}"), words.failed)),
    }
    let new_text = format!("{}{}", &text[..bom], edit.new_body);
    let bak = match backup(agents_file, &text) {
        Ok(p) => p,
        Err(e) => return Err(fail(e, words.failed)),
    };
    let (why, screen) = match std::fs::read(agents_file) {
        Ok(now) if now == bytes => (None, words.failed),
        Ok(_) => (Some("備份之後、寫入之前設定檔被改過（沒有寫檔）".to_string()), words.changed),
        Err(e) => (Some(format!("備份之後、寫入之前讀不到設定檔（沒有寫檔）：{e}")), words.failed),
    };
    if let Some(why) = why {
        if matches!(std::fs::metadata(agents_file), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            log(format!("acp: 原檔不見了，留下剛做的備份當唯一一份原文：{}", bak.display()));
        } else if let Err(e) = std::fs::remove_file(&bak) {
            log(format!("acp: 放棄{}後刪不掉剛留的備份（{}）：{e}", words.action, bak.display()));
        }
        return Err(fail(why, screen));
    }
    prune_old_backups(agents_file.parent().unwrap_or(Path::new(".")), log);
    let restore = || crate::settings::atomic::write(agents_file, &bytes, crate::settings::atomic::SECRET_SETTINGS);
    let verdict = match write(agents_file, new_text.as_bytes()) {
        Err(e) => {
            if std::fs::read(agents_file).is_ok_and(|now| now == bytes) {
                return Err(fail(format!("寫入失敗，原檔沒有被動過：{e}（備份 {}）", bak.display()), words.failed));
            }
            Err(format!("寫入失敗：{e}"))
        }
        Ok(()) => match std::fs::read_to_string(agents_file) {
            Err(e) => Err(format!("寫完讀不回來：{e}")),
            Ok(back) => match serde_json::from_str::<Value>(back.trim_start_matches('\u{feff}')) {
                Err(e) => Err(format!("寫完讀回不是合法 JSON：{e}")),
                Ok(v) if v != edit.expected => Err("寫完讀回的內容和預期不一致".to_string()),
                Ok(_) => Ok(()),
            },
        },
    };
    match verdict {
        Ok(()) => {
            log(format!("{}，改前備份 {}", edit.done, bak.display()));
            Ok(Some(out))
        }
        Err(why) => match restore() {
            Ok(()) => Err(fail(format!("{why}；已用改前內容還原（備份 {}）", bak.display()), words.restored)),
            Err(e) => Err(fail(format!("{why}；還原也失敗：{e}（備份 {}）", bak.display()), words.half)),
        },
    }
}

#[cfg(test)]
mod tests;
