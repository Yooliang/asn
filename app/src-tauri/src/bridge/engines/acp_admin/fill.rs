//! 使用者確認後替設定檔（agents.json）缺固定編號的夥伴補編號（#2702）。
//! 載入時設定檔一個字都不改（#2479 不變）；只有使用者在畫面按了確認才走這裡，而且是改設定檔的唯一出口。
//! 保留原檔格式的做法：不重寫整份 JSON（會洗掉縮排、單行陣列與換行），而是在原文裡只插入／替換那一筆的 worker_id，
//! 其餘位元組逐字不動（含 BOM、CRLF）。改完讀回驗證，不對就用「改前讀進記憶體的原始位元組」還原（備份檔只是給人手動救的後路）。
//! 已知限制：原子寫入是「寫暫存檔再改名」，改名會丟掉原檔的權限與 Windows 自訂的存取權限（ACL）；備份與重寫後的主檔一律走 `SECRET_SETTINGS`（Unix 0600）。
//! 0600 的後果：Unix 上主檔補完後由原本的 0644 變成 0600，別的帳號或容器裡不同 uid 的程序會讀不到這份設定（Windows 不受影響）。
//! 殘窗有兩個：①「再讀比對」到「改名完成」之間使用者存檔，是改名直接蓋掉對方（讀回仍符合預期，不還原）；
//! ②讀回不符時，還原才會蓋掉對方。這是單次由人按的操作，窗口很小，不再多做防護。
use serde_json::Value;
use std::path::{Path, PathBuf};

/// 改前備份最多留幾份
const FILL_BACKUPS_KEEP: usize = 3;
/// 備份檔名前綴（同資料夾）
const FILL_BACKUP_PREFIX: &str = "agents.json.bak-";
/// 補編號失敗給畫面看的白話（原因與檔案路徑寫進 log）
const FILL_FAILED: &str = "沒有補成功，原本的設定沒有被改動，請稍後再試。";
/// 補編號寫進去了但驗證不過、已還原
const FILL_RESTORED: &str = "補設定時出了問題，已恢復成原本的樣子，請稍後再試。";
/// 補編號後驗證不過又沒能還原
const FILL_HALF: &str = "補設定做到一半出了問題，而且沒能完全恢復。請先關閉再重新開啟 ASN；還是不對的話請告訴管理者。";
/// 設定本身壞了（不是 JSON、不是 UTF-8、含註解或尾逗號、缺少 workers 陣列）：重試不會好，要講使用者能做的事（不出現檔名與「設定檔」）
const FILL_BAD_FORMAT: &str = "ASN 的設定有格式問題，ASN 不會去動它，請告訴管理者處理。";
/// 備份之後、寫入之前，設定被別人改過：放棄這次，不蓋掉對方的修改（再按一次會好）
const FILL_CHANGED: &str = "ASN 的設定剛剛被改動過，這次沒有寫入，請再按一次。";
/// 備份檔名前綴後面接的時間戳位數（`{ms:016}`）；只有「前綴＋這麼多位數字」才算 ASN 自己的備份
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

/// 使用者確認後，替寫在設定檔（agents.json）、缺固定編號的內建通道夥伴補上固定編號；回補了哪幾位（名字, 新編號）（沒有缺的回空，不建備份、不動檔）。
/// 不收名字：補全部「載入器接受、而且缺編號」的；已有編號的、載入器不接受的一個字都不動。編號一律用 `new_worker_id`（亂數，不由名字推導）。
/// 流程：讀檔→產生新原文→改前備份→寫入前再讀一次比對（被別人改過就放棄）→原子寫入→讀回驗證（解析結果必須剛好等於由原解析結果補上編號的預期）→不對就用「改前讀進記憶體的位元組」還原（備份檔只是給人手動救的後路，程式不靠它還原）。
/// 給畫面的是白話；原因與檔案路徑一律交給 `log`
pub fn fill_keyless_config(agents_file: &Path, work_dir: &Path, taken: &dyn Fn(&str) -> bool, log: &dyn Fn(String)) -> Result<Vec<(String, String)>, String> {
    fill_with(agents_file, work_dir, taken, log, &|p, bytes| crate::settings::atomic::write(p, bytes, crate::settings::atomic::SECRET_SETTINGS), &backup_agents)
}

type WriteFn<'a> = &'a dyn Fn(&Path, &[u8]) -> std::io::Result<()>;
type BackupFn<'a> = &'a dyn Fn(&Path, &str) -> Result<PathBuf, String>;

/// [`fill_keyless_config`] 的本體：`write` 是主要那一次寫入、`backup` 是改前備份（測試用它們注入寫壞／寫失敗／備份失敗）；還原一律走真的寫入
fn fill_with(agents_file: &Path, work_dir: &Path, taken: &dyn Fn(&str) -> bool, log: &dyn Fn(String), write: WriteFn, backup: BackupFn) -> Result<Vec<(String, String)>, String> {
    let fail = |why: String, screen: &str| {
        log(format!("acp: 補編號失敗（{}）：{why}", agents_file.display()));
        Err(screen.to_string())
    };
    let bytes = match std::fs::read(agents_file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return fail(format!("讀不到：{e}"), FILL_FAILED),
    };
    let Ok(text) = String::from_utf8(bytes.clone()) else { return fail("不是 UTF-8".into(), FILL_BAD_FORMAT) };
    let body = text.trim_start_matches('\u{feff}');
    let parsed: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => return fail(format!("不是合法的 JSON：{e}"), FILL_BAD_FORMAT),
    };
    let bom = text.len() - body.len();
    let Plan { fills: plan, same_name } = match plan_fills(&parsed, work_dir, taken, super::super::new_worker_id) {
        Ok(p) => p,
        Err(e) => return fail(e, FILL_BAD_FORMAT),   // 目前 plan_fills 只會因缺 workers 陣列失敗：檔案本身的格式問題，重試不會好
    };
    if !same_name.is_empty() {
        log(format!("acp: 補編號略過 {} 位和現有夥伴同名的設定（沒有補、不動它們）：{}", same_name.len(), same_name.join("、")));
    }
    if plan.is_empty() {
        return Ok(vec![]);
    }
    let list_len = parsed.get("workers").and_then(Value::as_array).map_or(0, Vec::len);
    let new_body = match filled_text(body, list_len, &plan) {
        Ok(t) => t,
        Err(e) => return fail(e, FILL_FAILED),
    };
    // 預期結果由「原本解析的結果」產生，不是由手寫掃描器的輸出解析而來：編號插錯位置但仍是合法 JSON 時，這一關和讀回都會抓到
    let expected = expected_after(&parsed, &plan);
    match serde_json::from_str::<Value>(&new_body) {
        Ok(v) if v == expected => {}
        Ok(_) => return fail("產生的新內容和預期不一致（沒有寫檔）".into(), FILL_FAILED),
        Err(e) => return fail(format!("產生的新內容不合法（沒有寫檔）：{e}"), FILL_FAILED),
    }
    let new_text = format!("{}{new_body}", &text[..bom]);
    let bak = match backup(agents_file, &text) {
        Ok(p) => p,
        Err(e) => return fail(e, FILL_FAILED),
    };
    // 讀檔到這裡之間設定檔若被別人改過，寫下去就會蓋掉對方的修改：再讀一次比對，不同就放棄（備份也拿掉，免得留一份沒用的）
    // 讀不到（被占用、剛被刪）和內容被改過是兩回事：前者不知道有沒有被改，畫面講「沒有補成功」；後者才說被改動過
    let (why, screen) = match std::fs::read(agents_file) {
        Ok(now) if now == bytes => (None, FILL_FAILED),
        Ok(_) => (Some("備份之後、寫入之前設定檔被改過（沒有寫檔）".to_string()), FILL_CHANGED),
        Err(e) => (Some(format!("備份之後、寫入之前讀不到設定檔（沒有寫檔）：{e}")), FILL_FAILED),
    };
    if let Some(why) = why {
        // 原檔不見了（NotFound）時，剛留的備份就是唯一一份原文，留著給人救；其他情形（含讀不到但檔還在）才拿掉
        if matches!(std::fs::metadata(agents_file), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            log(format!("acp: 原檔不見了，留下剛做的備份當唯一一份原文：{}", bak.display()));
        } else if let Err(e) = std::fs::remove_file(&bak) {
            log(format!("acp: 放棄補編號後刪不掉剛留的備份（{}）：{e}", bak.display()));
        }
        return fail(why, screen);
    }
    prune_old_backups(agents_file.parent().unwrap_or(Path::new(".")), log);
    let restore = || crate::settings::atomic::write(agents_file, &bytes, crate::settings::atomic::SECRET_SETTINGS);
    let verdict = match write(agents_file, new_text.as_bytes()) {
        Err(e) => {
            // 原子寫入失敗時原檔通常沒被動過（Windows 檔被占用、改名重試用完）：內容還是原樣就不還原、不嚇使用者
            if std::fs::read(agents_file).is_ok_and(|now| now == bytes) {
                return fail(format!("寫入失敗，原檔沒有被動過：{e}（備份 {}）", bak.display()), FILL_FAILED);
            }
            Err(format!("寫入失敗：{e}"))
        }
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
            let names: Vec<&str> = plan.iter().map(|(_, n, _)| n.as_str()).collect();
            log(format!("acp: 已替設定檔補固定編號（{} 位：{}），改前備份 {}", plan.len(), names.join("、"), bak.display()));
            Ok(plan.into_iter().map(|(_, n, id)| (n, id)).collect())
        }
        Err(why) => match restore() {
            Ok(()) => fail(format!("{why}；已用改前內容還原（備份 {}）", bak.display()), FILL_RESTORED),
            Err(e) => fail(format!("{why}；還原也失敗：{e}（備份 {}）", bak.display()), FILL_HALF),
        },
    }
}

#[cfg(test)]
mod tests;
