//! 遠端管理 ACP 工作者（Gemini、agy 等收發室自己跑的背景工作者）的入口：給 bridge/partner_ops.rs 用。
//! 管詳情、重開、換班接手、關閉（停止本次執行，不改設定檔）、切換模型、移除、改名七件事；喚醒不支援（由呼叫端回「這類夥伴不支援」）。
//! 移除（0.2 B3）：只移除「開新夥伴」與接手開出來的（名冊裡有的）；寫在 agents.json 的回說明、不改檔。工作資料夾的檔案留著。
//! 改名（B5，#266）：同樣只改名冊裡有的；用新名字重建工作者、帶原本的對話重開（停幾秒），名冊換成新名字
//! （對話帳本與記下的模型照固定編號鍵記，不用搬），舊名是哪一位（固定編號鍵）記 7 天（acp_renames.rs）。任何一步失敗就把改過的檔案改回去、用原名重開。
//! 切換模型：Grok（標準 ACP）用原生 session/set_model；agy 換模型後帶同一個對話重開。選好的照固定編號鍵記下（見 acp_models.rs）。
//! 只認收發室記在案的工作者（agents.json 讀進來、已啟動的），而且只結束驅動回報的那個 pid。
//! 管理入口照固定編號鍵認人（#2479，[`WorkerKey`]）；名字只拿來顯示、當收件地址與擋撞名。
use super::acp_config::{WorkerCfg, WorkerKey};
use super::acp_worker::admin::LoadState;
use super::acp_worker::{Store, WorkerHandle};
use super::{EngineEvent, EventTx, KeylessList};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// 接手載入對話最多等這麼久（毫秒）：子程序冷啟動加 session/load
pub const ADOPT_WAIT_MS: u64 = 60_000;

pub trait AcpAdmin: Send + Sync {
    /// 收發室管理的工作者裡有固定編號鍵是這一把的嗎（恰好一位才算）
    fn has_worker(&self, key: &WorkerKey) -> bool;
    /// 有沒有工作者正叫這個名字：只給擋撞名用，認人一律照固定編號鍵
    fn name_in_use(&self, name: &str) -> bool;
    /// 測試用：叫這個名字的那一位的固定編號鍵
    #[cfg(test)]
    fn key_of(&self, shown: &str) -> Option<WorkerKey>;
    /// 詳情（欄位名與 Claude 視窗的詳情一致，另加 permissions、process_running、has_session、load_session）
    fn info(&self, key: &WorkerKey) -> Option<Value>;
    /// 重開（保留對話）
    fn restart(&self, key: &WorkerKey) -> Result<Value, String>;
    /// 關閉（停止本次執行）：結束子行程、不再收信、名單上暫時看不到；不改 agents.json。重開或重啟 ASN 恢復
    fn stop(&self, key: &WorkerKey) -> Result<Value, String>;
    /// 切換模型（模型先比對可選清單；正在處理信件就拒絕，不排隊）
    fn set_model(&self, _key: &WorkerKey, _model: &str) -> Result<Value, String> {
        Err("這台電腦的 ASN 還不能切換這類工作者的模型".into())
    }
    /// 移除這個夥伴：結束程序，從名冊與記下的模型刪掉；中途失敗就回報做到哪一步
    fn remove(&self, _key: &WorkerKey) -> Result<Value, String> {
        Err("這台電腦的 ASN 還不能移除這類工作者".into())
    }
    /// 改名：對話與工作資料夾不變，用新名字重開；中途失敗就恢復原名
    fn rename(&self, _key: &WorkerKey, _new_name: &str) -> Result<Value, String> {
        Err("這台電腦的 ASN 還不能替這類工作者改名".into())
    }
    /// 換班接手（清掉對話後重開，第一則提示是接班說明）
    fn handover(&self, key: &WorkerKey, note: &str) -> Result<Value, String>;
    /// 接手：另開一個專屬的 Grok 工作者，載入指定的對話（session）。會等到載入成功或失敗才回；只動自己新開的工作者，不碰任何既有程序
    fn adopt(&self, _session_id: &str, _cwd: &str) -> Result<Value, String> {
        Err("沒有可以接手的 Grok 工作者設定".into())
    }
}

/// 工作者清單的一位：以固定編號鍵認人；`name` 是顯示名，也是寄信的收件地址（改名＝整筆換掉）
pub struct Slot {
    pub key: WorkerKey,
    pub name: String,
    pub handle: WorkerHandle,
}

impl Slot {
    /// 缺固定編號鍵的進不了清單
    pub fn of(handle: WorkerHandle) -> Option<Slot> {
        let (key, name) = (handle.cfg().key()?, handle.cfg().name.clone());
        Some(Slot { key, name, handle })
    }
}

/// 清單裡顯示名是這個的那一位：只給收件地址（寄信、舊名轉寄）與擋撞名用
pub fn holding<'a>(ws: &'a [Slot], name: &str) -> Option<&'a Slot> {
    ws.iter().find(|s| s.name == name)
}

/// 固定編號鍵是這一把的那一位在清單裡的位置。恰好一位才回：手寫設定裡兩位填了同一個值就不猜
fn position(ws: &[Slot], key: &WorkerKey) -> Option<usize> {
    let mut hits = ws.iter().enumerate().filter(|(_, s)| s.key == *key).map(|(i, _)| i);
    let first = hits.next()?;
    hits.next().is_none().then_some(first)
}

/// 固定編號鍵是這一把的那一位（恰好一位才回）
pub fn keyed<'a>(ws: &'a [Slot], key: &WorkerKey) -> Option<&'a Slot> {
    position(ws, key).map(|i| &ws[i])
}

/// 找不到這個工作者
pub const NOT_FOUND: &str = "找不到這個工作者";
/// 清單裡有兩位以上用了同一個固定編號鍵（多半是手抄設定）：不猜是哪一位，請本人處理
pub const KEY_SHARED: &str = "有兩位工作者用同一個固定編號，請在電腦上處理";
/// 名冊暫時讀不到（被占用、權限）：這次什麼都沒動（細節記 log）
pub const ROSTER_UNREADABLE: &str = "名冊暫時讀不到，什麼都沒動，請稍後再試";

/// 清單裡找不到「恰好一位」時要回的原因：是真的沒有，還是兩位以上共用同一個固定編號鍵
fn missing_in(ws: &[Slot], key: &WorkerKey) -> &'static str {
    if ws.iter().filter(|s| s.key == *key).count() > 1 { KEY_SHARED } else { NOT_FOUND }
}

pub struct AcpAdminImpl {
    pub workers: Arc<Mutex<Vec<Slot>>>,
    /// 接手用：做工作者的函式、存對話編號的帳本、接手名冊檔、通知名單有變的通道、等載入的上限
    pub adopt: Option<AdoptEnv>,
    /// 切換模型後記下來的檔案（acp-model-choices.json）
    pub models_file: PathBuf,
    /// 「開新夥伴」名冊（acp-partners.json）與接手名冊（acp-adopted.json）：移除時從這裡刪
    pub partners_file: PathBuf,
    pub adopted_file: PathBuf,
    /// 改名後「舊名 → 固定編號鍵」的對照（acp-former-names.json）
    pub renames_file: PathBuf,
    /// 名單有變時通知
    pub events: EventTx,
}

#[derive(Clone)]
pub struct AdoptEnv {
    pub make: Arc<dyn Fn(Arc<WorkerCfg>) -> WorkerHandle + Send + Sync>,
    pub store: Arc<Store>,
    pub file: PathBuf,
    pub events: EventTx,
    pub wait_ms: u64,
    /// 沒有現成的 Grok 工作者時，用「開新夥伴」的 grok 啟動設定（授權、白名單、執行檔檢查都照開新夥伴那條路）做接手的底；參數是要接手的資料夾
    pub base: Arc<dyn Fn(&str) -> Result<WorkerCfg, String> + Send + Sync>,
}

/// 接手名冊（重啟後把專屬工作者建回來）：[(name, session_id, cwd, worker_id)]。舊的那一筆沒有 worker_id 就是空字串，不補。
/// 沒有檔案＝空名冊；檔在但讀不到（被占用、權限）或讀不懂回錯，讓呼叫端記 log、不把「讀不到」當成「沒有人」
pub fn try_read_adopted(file: &Path) -> Result<Vec<(String, String, String, String)>, String> {
    super::partner_queue::try_read_roster(file, "接手名冊", "adopted", "session_id")
}

/// 同 [`try_read_adopted`]，讀不到就當空。只給沒有地方記 log 的呼叫端（每輪重算的提示清單、測試）用
pub fn read_adopted(file: &Path) -> Vec<(String, String, String, String)> {
    try_read_adopted(file).unwrap_or_default()
}

/// 改接手名冊的唯一寫入點：只動 `edit` 指到的那幾筆，其他筆原樣保留（含沒有 worker_id 的舊筆、讀不出欄位的筆）。
/// 沒有檔案＝空名冊；檔在但讀不到或讀不懂時不寫，免得把舊內容整份洗掉
fn edit_adopted(file: &Path, edit: impl FnOnce(&mut Vec<Value>) -> Result<(), String>) -> Result<(), String> {
    let mut v = match std::fs::read_to_string(file) {
        Ok(t) => serde_json::from_str::<Value>(&t).map_err(|e| format!("接手名冊讀不懂：{e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({ "version": 1, "adopted": [] }),
        Err(e) => return Err(format!("接手名冊讀不到：{e}")),
    };
    let arr = v.get_mut("adopted").and_then(Value::as_array_mut).ok_or("接手名冊格式不對")?;
    edit(arr)?;
    crate::settings::atomic::write(file, v.to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("接手名冊寫不進去：{e}"))
}

/// 接手名冊裡 `key` 那一位改名（對話編號、資料夾、固定編號鍵不變）
fn rename_adopted(file: &Path, key: &WorkerKey, to: &str) -> Result<(), String> {
    edit_adopted(file, |arr| {
        let e = arr.iter_mut().find(|e| key.is_row(e)).ok_or("接手名冊裡沒有這一筆")?;
        e["name"] = json!(to);
        Ok(())
    })
}

/// 把一筆記進接手名冊。讓位的舊筆：同一個固定編號鍵的（同一位），以及同名而沒有固定編號鍵的（認不出是誰、不會載入）。
/// 有自己的鍵的別位就算同名也原樣留著
fn remember_adopted(file: &Path, row: Value) -> Result<(), String> {
    edit_adopted(file, |arr| {
        let key = WorkerKey::of_row(&row);
        arr.retain(|e| match WorkerKey::of_row(e) {
            Some(old) => key.as_ref() != Some(&old),
            None => e.get("name") != row.get("name"),
        });
        arr.push(row);
        Ok(())
    })
}

/// 從接手名冊的內容拿掉 `key` 那一位的各筆
fn drop_rows(rows: &mut Vec<Value>, key: &WorkerKey) {
    rows.retain(|e| !key.is_row(e));
}

/// 缺固定編號鍵、沒載入的內建通道舊筆（#2479）的名字，只讀不改：兩份名冊裡的可以整批移除，寫在手寫設定檔裡的要本人改檔
pub fn keyless_list(agents_file: &Path, partners_file: &Path, adopted_file: &Path) -> KeylessList {
    // 這裡只要名字；工作資料夾的預設位置只影響設定檔條目的完整路徑，用不到
    let work_dir = partners_file.parent().unwrap_or(Path::new(""));
    let config = super::acp_config::load_workers_config(agents_file, work_dir).workers.into_iter().filter(|c| c.worker_id.is_empty()).map(|c| c.name).collect();
    let partners = super::partner_queue::read_partners(partners_file).into_iter().filter(|p| p.3.is_empty()).map(|p| p.0);
    let adopted = read_adopted(adopted_file).into_iter().filter(|a| a.3.is_empty()).map(|a| a.0);
    KeylessList { removable: partners.chain(adopted).collect(), config }
}

/// 把兩份名冊裡缺固定編號鍵的舊筆整批移除（#2479）。只刪欄位齊、缺 `worker_id` 的筆（讀得出來、列在提示裡的那些）；
/// 手寫設定檔與記下的模型都不動。兩份各做各的：一份讀不懂或寫不進去就回錯、那一份原樣，另一份照做
pub fn remove_keyless(partners_file: &Path, adopted_file: &Path) -> Result<(), String> {
    let partners = super::partner_queue::forget_keyless(partners_file).map_err(|e| format!("「開新夥伴」名冊沒清掉（{e}）"));
    let adopted = if adopted_file.exists() {
        edit_adopted(adopted_file, |arr| {
            arr.retain(|e| {
                let filled = |k: &str| e.get(k).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
                !(filled("name") && filled("session_id") && filled("cwd") && !filled("worker_id"))
            });
            Ok(())
        })
    } else {
        Ok(())
    };
    let errors: Vec<String> = [partners.err(), adopted.err()].into_iter().flatten().collect();
    if errors.is_empty() { Ok(()) } else { Err(errors.join("；")) }
}

// ---- 使用者確認後替設定檔（agents.json）缺固定編號的夥伴補編號（#2702）-------------------------------
// 載入時設定檔一個字都不改（#2479 不變）；只有使用者在畫面按了確認才走這裡，而且是改設定檔的唯一出口。
// 保留原檔格式的做法：不重寫整份 JSON（會洗掉縮排、單行陣列與換行），而是在原文裡只插入／替換那一筆的 worker_id，
// 其餘位元組逐字不動（含 BOM、CRLF）。改完讀回驗證，不對就用備份還原。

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
    let (new_body, names) = match filled_text(body, &parsed, super::new_worker_id) {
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

/// 改名時新工作者的名字是從哪一份名冊來的（寫在 agents.json 的不能改名）
#[derive(Clone, Copy, PartialEq)]
enum Roster {
    Partners,
    Adopted,
}

/// 改名的一步做完後留下的「改回去」：(這一步叫什麼, 改回去的動作)。改回去失敗回原因，由 [`roll_back`] 記 log
type Undo = (&'static str, Box<dyn FnOnce() -> Result<(), String>>);

/// 改名的新名字不合格（20 字內；完整規則：英數、連字號、中文，長度上限 `names::PARTNER_NAME_MAX`，不能以連字號開頭，畫面送出前也會先擋）
pub const BAD_NAME: &str = "名字只能用英數、中文、連字號";
/// 改名失敗、檔案都改回去了（細節在 log）
pub const RENAME_FAILED: &str = "改名失敗，已恢復原名";
/// 改名失敗，而且有檔案沒能改回去（細節在 log）
pub const RENAME_HALF: &str = "改名失敗，有檔案沒改回";

/// 倒著執行「改回去」；任何一步改回去失敗都記一筆（不吞掉），回「全部改回去了沒」
fn roll_back(undo: Vec<Undo>, note: &dyn Fn(String), from: &str, to: &str) -> bool {
    let mut all = true;
    for (what, u) in undo.into_iter().rev() {
        if let Err(e) = u() {
            all = false;
            note(format!("acp: 改名 {from} → {to} 失敗後還原失敗：{what}沒能改回去（{e}）"));
        }
    }
    all
}

impl AcpAdminImpl {
    fn find(&self, key: &WorkerKey) -> Option<WorkerHandle> {
        let ws = self.workers.lock().unwrap();
        position(&ws, key).map(|i| ws[i].handle.clone())
    }

    /// `find` 找不到時回給畫面的原因
    fn missing(&self, key: &WorkerKey) -> &'static str {
        missing_in(&self.workers.lock().unwrap(), key)
    }

    /// 名冊暫時讀不到：細節記 log，回給畫面的是簡短原因
    fn unreadable(&self, doing: &str, e: String) -> String {
        if let Some(env) = &self.adopt {
            env.store.note(format!("acp: {doing}時名冊讀不到：{e}"));
        }
        ROSTER_UNREADABLE.to_string()
    }

    /// 這一位在不在「開新夥伴」名冊、接手名冊：(在開新夥伴名冊, 在接手名冊)。哪一份讀不到就回錯，呼叫端什麼都還沒動
    fn memberships(&self, key: &WorkerKey, doing: &str) -> Result<(bool, bool), String> {
        let partners = super::partner_queue::try_read_partners(&self.partners_file).map_err(|e| self.unreadable(doing, e))?;
        let adopted = try_read_adopted(&self.adopted_file).map_err(|e| self.unreadable(doing, e))?;
        Ok((partners.iter().any(|(_, _, _, id)| key.is(id)), adopted.iter().any(|(_, _, _, id)| key.is(id))))
    }

    /// 正叫這個名字的那一位（擋撞名用）
    fn holder_of(&self, name: &str) -> Option<WorkerHandle> {
        holding(&self.workers.lock().unwrap(), name).map(|s| s.handle.clone())
    }

    /// 改名前的檢查（握著工作者清單時呼叫，什麼都不動）：回 (在清單裡的位置, 從哪份名冊來)
    fn rename_check(&self, ws: &[Slot], key: &WorkerKey, new_name: &str) -> Result<(usize, Roster), String> {
        if !crate::bridge::name_gate::is_compliant(new_name) {
            return Err(BAD_NAME.into());
        }
        let i = position(ws, key).ok_or_else(|| missing_in(ws, key))?;
        let current = ws[i].name.as_str();
        if new_name.eq_ignore_ascii_case(current) {
            return Err("新名字和現在的一樣".into());
        }
        // 名冊讀不到就不能確認有沒有撞名、這位是不是名冊裡的：整個擋下，不當成「名冊是空的」
        let partners = super::partner_queue::try_read_partners(&self.partners_file).map_err(|e| self.unreadable("改名", e))?;
        let adopted = try_read_adopted(&self.adopted_file).map_err(|e| self.unreadable("改名", e))?;
        // 這台電腦上的內建通道工作者，含名冊裡有但這次沒開起來的，名字不分大小寫都不能撞
        let same = |n: &str| n.eq_ignore_ascii_case(new_name);
        if ws.iter().any(|s| same(&s.name)) || partners.iter().any(|(n, _, _, _)| same(n)) || adopted.iter().any(|(n, _, _, _)| same(n)) {
            return Err("已有同名的夥伴，換個名字".into());
        }
        let roster = if partners.iter().any(|(_, _, _, id)| key.is(id)) {
            Roster::Partners
        } else if adopted.iter().any(|(_, _, _, id)| key.is(id)) {
            Roster::Adopted
        } else {
            return Err("設定檔裡的名字，請改設定檔".into());
        };
        let w = &ws[i].handle;
        if w.admin_stopped() {
            return Err("已停止，請先重開".into());
        }
        // 沒有對話編號的改名，後台會當成新夥伴（夥伴身分接不上），所以先擋
        if !super::acp::roster_session_ok(&w.session_id()) {
            return Err("還沒有對話，請先寄一封信給它".into());
        }
        Ok((i, roster))
    }

    /// 改名的檔案搬移：名冊（或接手名冊）→ 舊名對照（對話帳本與記下的模型照固定編號鍵記，不用搬）。每一步成功就記一個「改回去」；
    /// 哪一步失敗就把前面做過的反向改回去，回簡短說明（20 字內，細節記 log）；改回去也失敗的記「還原失敗」，說明改成「有檔案沒改回」
    fn move_files(&self, store: &Arc<Store>, roster: Roster, key: &WorkerKey, name: &str, new_name: &str) -> Result<(), String> {
        let mut undo: Vec<Undo> = vec![];
        let (from, to) = (name.to_string(), new_name.to_string());
        let fail = |what: &str, e: String| {
            store.note(format!("acp: 改名 {from} → {to}：{what}（{e}）"));
            what.to_string()
        };
        let r = (|| -> Result<(), String> {
            let (label, file) = match roster {
                Roster::Partners => {
                    super::partner_queue::rename(&self.partners_file, key, &to).map_err(|e| fail("名冊寫不進去", e))?;
                    ("名冊", self.partners_file.clone())
                }
                Roster::Adopted => {
                    rename_adopted(&self.adopted_file, key, &to).map_err(|e| fail("接手名冊寫不進去", e))?;
                    ("接手名冊", self.adopted_file.clone())
                }
            };
            let (k, back) = (key.clone(), from.clone());
            undo.push((label, Box::new(move || if roster == Roster::Partners { super::partner_queue::rename(&file, &k, &back) } else { rename_adopted(&file, &k, &back) })));
            // 最後一步：寫不進去時檔案原樣（原子寫入），不用另外改回去
            let written = super::acp_renames::record(&self.renames_file, key, &from, &to, crate::heartbeat::now_ms()).map_err(|e| fail("舊名對照寫不進去", e))?;
            if !written {
                store.note(format!("acp: 改名 {from} → {to}：舊名對照是較新版本寫的，這次不記"));
            }
            Ok(())
        })();
        match r {
            Ok(()) => Ok(()),
            Err(_) if roll_back(undo, &|m| store.note(m), name, new_name) => Err(RENAME_FAILED.into()),
            Err(_) => Err(RENAME_HALF.into()),
        }
    }
}

impl AcpAdmin for AcpAdminImpl {
    fn has_worker(&self, key: &WorkerKey) -> bool {
        self.find(key).is_some()
    }

    fn name_in_use(&self, name: &str) -> bool {
        self.holder_of(name).is_some()
    }

    #[cfg(test)]
    fn key_of(&self, shown: &str) -> Option<WorkerKey> {
        self.holder_of(shown).and_then(|w| w.cfg().key())
    }

    fn info(&self, key: &WorkerKey) -> Option<Value> {
        let s = self.find(key)?.snapshot();
        let model = Some(s.model.trim()).filter(|m| !m.is_empty());
        let [r, w, e, n] = s.permissions;
        Some(json!({
            "pid": s.pid,
            "model": model,
            "engine": s.engine_label,
            "cwd": s.cwd,
            "status": s.status,
            "kind": "acp",
            "protocol": s.protocol,
            "permissions": { r.0: r.1, w.0: w.1, e.0: e.1, n.0: n.1 },
            "process_running": s.process_running,
            "has_session": s.has_session,
            "load_session": s.load_session,
        }))
    }

    fn restart(&self, key: &WorkerKey) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.admin_restart()?;
        Ok(json!({ "kind": "acp", "pid": pid, "kept_session": w.snapshot().has_session }))
    }

    fn stop(&self, key: &WorkerKey) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.admin_stop()?;
        Ok(json!({ "kind": "acp", "pid": pid, "stopped": true }))
    }

    fn set_model(&self, key: &WorkerKey, model: &str) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let (pid, restarted, saved) = w.admin_set_model(model, &self.models_file)?;
        Ok(json!({ "kind": "acp", "pid": pid, "model": model, "restarted": restarted, "saved": saved }))
    }

    fn remove(&self, key: &WorkerKey) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        // 名冊讀不到要和「不在名冊裡」分開講：讀不到時什麼都還沒動
        let (in_partners, in_adopted) = self.memberships(key, "移除")?;
        if !in_partners && !in_adopted {
            return Err("這位寫在這台電腦的 agents.json，不能從這裡移除；請在電腦上改設定檔".into());
        }
        // 1. 結束程序（正在處理信件就整個不做）
        let pid = w.admin_remove()?;
        self.workers.lock().unwrap().retain(|s| s.key != *key);
        let _ = self.events.send(EngineEvent::RosterChanged);
        // 2. 刪名冊；3. 刪記下的模型。哪一步失敗就照實說做到哪裡
        if in_partners {
            super::partner_queue::forget(&self.partners_file, key).map_err(|e| format!("已結束程序，但「開新夥伴」名冊刪不掉（{e}），重啟 ASN 後它會回來"))?;
        }
        if in_adopted {
            edit_adopted(&self.adopted_file, |arr| {
                drop_rows(arr, key);
                Ok(())
            })
            .map_err(|e| format!("已結束程序，但接手名冊刪不掉（{e}），重啟 ASN 後它會回來"))?;
        }
        super::acp_models::remove(&self.models_file, key).map_err(|e| format!("已結束程序、刪掉名冊，但記下的模型刪不掉（{e}）"))?;
        Ok(json!({ "kind": "acp", "pid": pid, "removed": true }))
    }

    /// 改名：鎖住工作者清單（改名途中進來的信等一下，不會被當成「已關閉」退掉）→ 檢查 → 停掉舊驅動（不清帳本）→ 搬檔案 →
    /// 用新名字建工作者（工作資料夾不變）、下一輪重送開頭說明並告知新名 → 換掉清單裡的那一個、啟動、通知名單有變。
    /// 搬檔案失敗：已改的都改回去，用原名重開
    fn rename(&self, key: &WorkerKey, new_name: &str) -> Result<Value, String> {
        let env = self.adopt.as_ref().ok_or("工作者管理還沒啟動")?;
        let mut ws = self.workers.lock().unwrap();
        let current = position(&ws, key).map(|i| ws[i].name.clone()).unwrap_or_default();
        let (i, roster) = self.rename_check(&ws, key, new_name).inspect_err(|e| env.store.note(format!("acp: 工作者 {current} 改名為 {new_name} 擋下：{e}")))?;
        let old = ws[i].handle.clone();
        let pid = old.admin_detach()?;
        if let Err(e) = self.move_files(&env.store, roster, key, &current, new_name) {
            old.start();
            return Err(e);
        }
        let w = (env.make)(Arc::new(old.renamed_cfg(new_name)));
        w.mark_renamed(&crate::partner::id::DisplayName::new(&current), old.pending_intro());
        ws[i] = Slot { key: key.clone(), name: new_name.to_string(), handle: w.clone() };
        drop(ws);
        w.start();
        env.store.note(format!("acp: 工作者 {current} 改名為 {new_name}（結束程序 pid={pid}，帶原本的對話重開）"));
        let _ = self.events.send(EngineEvent::RosterChanged);
        Ok(json!({ "kind": "acp", "pid": pid, "old_name": current, "new_name": new_name }))
    }

    fn handover(&self, key: &WorkerKey, note: &str) -> Result<Value, String> {
        let w = self.find(key).ok_or_else(|| self.missing(key))?;
        let pid = w.admin_handover(note)?;
        Ok(json!({ "kind": "acp", "pid": pid, "handoff_done": false }))
    }

    fn adopt(&self, session_id: &str, cwd: &str) -> Result<Value, String> {
        let env = self.adopt.as_ref().ok_or("沒有可以接手的 Grok 工作者設定")?;
        // 已經有工作者在用這一段對話（含接手後改過名的）：不重複開
        let using = self.workers.lock().unwrap().iter().find(|s| !session_id.is_empty() && env.store.get(s.handle.cfg()) == session_id).map(|s| s.name.clone());
        if let Some(name) = using {
            return Ok(json!({ "kind": "adopt", "name": name, "already": true }));
        }
        // 以現有的 Grok 工作者（名單引擎 grok、標準 ACP）的設定為底；沒有就不做，不猜指令
        let existing = self
            .workers
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.handle.cfg().clone())
            .find(|c| c.roster_engine == "grok" && c.protocol == "acp" && !c.adopted);
        let base = match existing {
            Some(c) => c,
            None => (env.base)(cwd)?,
        };
        let mut name = super::grok_adopt::worker_name(cwd, "");
        if let Some(w) = self.holder_of(&name) {
            if env.store.get(w.cfg()) == session_id {
                return Ok(json!({ "kind": "adopt", "name": name, "already": true }));
            }
            name = super::grok_adopt::worker_name(cwd, session_id);
            if let Some(w) = self.holder_of(&name) {
                if env.store.get(w.cfg()) == session_id {
                    return Ok(json!({ "kind": "adopt", "name": name, "already": true }));
                }
                return Err("已經有同名的專屬工作者在用別的對話，沒辦法再開".into());
            }
        }
        let cfg = Arc::new(super::grok_adopt::adopted_cfg(&base, &name, cwd));
        env.store.set(&cfg, session_id);
        let w = (env.make)(cfg.clone());
        let slot = Slot::of(w.clone()).ok_or("這個工作者沒有固定編號鍵")?;
        let key = slot.key.clone();
        w.mark_adopted();
        self.workers.lock().unwrap().push(slot);
        w.start();
        let t0 = std::time::Instant::now();
        let outcome = loop {
            match w.load_state(session_id) {
                LoadState::Ready => break Ok(()),
                LoadState::Failed(e) => break Err(e),
                LoadState::Loading => {}
            }
            if t0.elapsed().as_millis() as u64 > env.wait_ms {
                break Err("等了太久，對話還沒載入完".to_string());
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        if let Err(e) = outcome {
            w.stop();
            self.workers.lock().unwrap().retain(|s| s.key != key);
            env.store.clear(&cfg);
            return Err(format!("專屬工作者沒能載入那段對話，已撤掉：{e}"));
        }
        // 成功才寫進接手名冊。寫不進去時工作者照跑，只是重啟後不會回來：記一行
        if let Err(e) = remember_adopted(&env.file, json!({ "name": name, "session_id": session_id, "cwd": cwd, "worker_id": cfg.worker_id })) {
            env.store.note(format!("acp: adopted roster not saved, this worker will not survive a restart: {e}"));
        }
        let _ = env.events.send(EngineEvent::RosterChanged);
        Ok(json!({ "kind": "adopt", "name": name, "already": false }))
    }
}

/// 測試用：照畫面上的名字找到那一位的固定編號鍵，再叫管理入口
#[cfg(test)]
pub mod by_shown {
    use super::{AcpAdmin, WorkerKey};
    use serde_json::Value;
    use std::sync::Arc;

    #[derive(Clone)]
    pub struct ByShown(pub Arc<dyn AcpAdmin>);

    impl ByShown {
        /// 沒有叫這個名字的就交一把不存在的鍵，回覆是管理入口自己的「找不到」
        fn key(&self, shown: &str) -> WorkerKey {
            self.0.key_of(shown).unwrap_or_else(|| WorkerKey::new("test-no-such-worker").unwrap())
        }
        pub fn has_worker(&self, shown: &str) -> bool {
            self.0.has_worker(&self.key(shown))
        }
        pub fn info(&self, shown: &str) -> Option<Value> {
            self.0.info(&self.key(shown))
        }
        pub fn restart(&self, shown: &str) -> Result<Value, String> {
            self.0.restart(&self.key(shown))
        }
        pub fn stop(&self, shown: &str) -> Result<Value, String> {
            self.0.stop(&self.key(shown))
        }
        pub fn set_model(&self, shown: &str, model: &str) -> Result<Value, String> {
            self.0.set_model(&self.key(shown), model)
        }
        pub fn remove(&self, shown: &str) -> Result<Value, String> {
            self.0.remove(&self.key(shown))
        }
        pub fn rename(&self, shown: &str, to: &str) -> Result<Value, String> {
            self.0.rename(&self.key(shown), to)
        }
        pub fn handover(&self, shown: &str, note: &str) -> Result<Value, String> {
            self.0.handover(&self.key(shown), note)
        }
        pub fn adopt(&self, session_id: &str, cwd: &str) -> Result<Value, String> {
            self.0.adopt(session_id, cwd)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 改名還原_倒著做_改回去失敗的每一步都記一筆_不吞掉() {
        let order = Arc::new(Mutex::new(Vec::<&str>::new()));
        let step = |what: &'static str, res: Result<(), String>| -> Undo {
            let o = order.clone();
            (what, Box::new(move || {
                o.lock().unwrap().push(what);
                res
            }))
        };
        let undo = vec![step("對話帳本", Ok(())), step("接手名冊", Err("磁碟滿了".into())), step("記下的模型", Err("檔案被鎖住".into()))];
        let logs = Mutex::new(Vec::<String>::new());
        assert!(!roll_back(undo, &|m| logs.lock().unwrap().push(m), "甲", "乙"), "有一步沒改回去");
        assert_eq!(*order.lock().unwrap(), vec!["記下的模型", "接手名冊", "對話帳本"], "倒著改回去，失敗了也繼續做完");
        let logs = logs.into_inner().unwrap();
        assert_eq!(logs.len(), 2, "{logs:?}");
        assert!(logs[0].contains("還原失敗") && logs[0].contains("記下的模型") && logs[0].contains("檔案被鎖住") && logs[0].contains("甲 → 乙"), "{logs:?}");
        assert!(logs[1].contains("還原失敗") && logs[1].contains("接手名冊") && logs[1].contains("磁碟滿了"), "{logs:?}");
        // 全部改回去：不記
        let logs = Mutex::new(Vec::<String>::new());
        assert!(roll_back(vec![step("對話帳本", Ok(()))], &|m| logs.lock().unwrap().push(m), "甲", "乙"));
        assert!(logs.into_inner().unwrap().is_empty());
    }

    #[test]
    fn _2479_c2_接手名冊只動指到的那筆_固定編號保留_讀不懂不覆寫() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("acp-adopted.json");
        let old = json!({ "name": "舊的", "session_id": "sess-old", "cwd": "C:/old", "extra": 1 });
        let odd = json!({ "note": "讀不出名字的一筆" });
        std::fs::write(&f, json!({ "version": 1, "adopted": [old, odd] }).to_string()).unwrap();
        assert_eq!(read_adopted(&f), vec![("舊的".to_string(), "sess-old".to_string(), "C:/old".to_string(), String::new())], "舊筆沒有編號就是空的");
        let raw = || serde_json::from_str::<Value>(&std::fs::read_to_string(&f).unwrap()).unwrap()["adopted"].clone();
        let row = |n: &str, s: &str, c: &str, k: &str| json!({ "name": n, "session_id": s, "cwd": c, "worker_id": k });
        let key = |k: &str| WorkerKey::new(k).unwrap();
        remember_adopted(&f, row("甲", "sess-a", "C:/a", "k1")).unwrap();
        assert_eq!(raw(), json!([old, odd, row("甲", "sess-a", "C:/a", "k1")]));
        rename_adopted(&f, &key("k1"), "乙").unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1")]));
        assert!(rename_adopted(&f, &key("k9"), "丁").is_err(), "沒有這一把鍵");
        // 同名而鍵不同是兩位，都留著；同一把鍵才取代
        remember_adopted(&f, row("乙", "sess-b", "C:/b", "k2")).unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1"), row("乙", "sess-b", "C:/b", "k2")]));
        remember_adopted(&f, row("乙二", "sess-b2", "C:/b2", "k2")).unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1"), row("乙二", "sess-b2", "C:/b2", "k2")]), "同一把鍵＝新值");
        let gone = || edit_adopted(&f, |arr| {
            drop_rows(arr, &key("k2"));
            Ok(())
        });
        gone().unwrap();
        assert_eq!(raw(), json!([old, odd, row("乙", "sess-a", "C:/a", "k1")]), "只刪指到的那一位");
        // 同名而沒有固定編號鍵的舊筆清掉
        remember_adopted(&f, row("舊的", "sess-n", "C:/n", "k4")).unwrap();
        assert_eq!(raw(), json!([odd, row("乙", "sess-a", "C:/a", "k1"), row("舊的", "sess-n", "C:/n", "k4")]));
        std::fs::write(&f, "{壞").unwrap();
        assert!(remember_adopted(&f, row("丙", "sess-c", "C:/c", "k3")).is_err());
        assert!(rename_adopted(&f, &key("k1"), "丙").is_err());
        assert!(gone().is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{壞", "舊內容不能被洗掉");
    }

    #[test]
    fn _2479_c2_整批移除只刪名冊裡欄位齊缺固定編號的筆_按兩次無害() {
        let d = tempfile::tempdir().unwrap();
        let (p, a) = (d.path().join("acp-partners.json"), d.path().join("acp-adopted.json"));
        let partner = |n: &str, k: Option<&str>| {
            let mut v = json!({ "name": n, "profile": "grok", "cwd": "C:/p", "extra": 1 });
            if let Some(k) = k {
                v["worker_id"] = json!(k);
            }
            v
        };
        let adopted = |n: &str, k: Option<&str>| {
            let mut v = json!({ "name": n, "session_id": "sess-1", "cwd": "C:/a" });
            if let Some(k) = k {
                v["worker_id"] = json!(k);
            }
            v
        };
        let odd = json!({ "note": "讀不出欄位的一筆" });
        let half = json!({ "name": "缺欄的" });
        std::fs::write(&p, json!({ "version": 1, "partners": [partner("開的舊", None), partner("開的新", Some("k1")), odd, half, partner("空編號", Some(""))] }).to_string()).unwrap();
        std::fs::write(&a, json!({ "version": 1, "adopted": [adopted("接手舊", None), adopted("接手新", Some("k2")), odd, half] }).to_string()).unwrap();
        let none = d.path().join("agents.json");
        assert_eq!(keyless_list(&none, &p, &a).removable, vec!["開的舊".to_string(), "空編號".to_string(), "接手舊".to_string()], "前提：提示列的就是要刪的這幾筆");
        let rows = |f: &Path, k: &str| serde_json::from_str::<Value>(&std::fs::read_to_string(f).unwrap()).unwrap()[k].clone();
        remove_keyless(&p, &a).unwrap();
        assert_eq!(rows(&p, "partners"), json!([partner("開的新", Some("k1")), odd, half]));
        assert_eq!(rows(&a, "adopted"), json!([adopted("接手新", Some("k2")), odd, half]));
        assert_eq!(keyless_list(&none, &p, &a), KeylessList::default());
        let after = (std::fs::read_to_string(&p).unwrap(), std::fs::read_to_string(&a).unwrap());
        remove_keyless(&p, &a).unwrap();
        assert_eq!((std::fs::read_to_string(&p).unwrap(), std::fs::read_to_string(&a).unwrap()), after, "按兩次無害");
        // 沒有名冊檔：沒有舊筆可刪，也不憑空建檔
        let empty = tempfile::tempdir().unwrap();
        let (p2, a2) = (empty.path().join("acp-partners.json"), empty.path().join("acp-adopted.json"));
        remove_keyless(&p2, &a2).unwrap();
        assert!(!p2.exists() && !a2.exists());
    }

    #[test]
    fn _2479_c2_一份名冊讀不懂不覆寫_另一份照做_修好再按就清掉() {
        let d = tempfile::tempdir().unwrap();
        let (p, a) = (d.path().join("acp-partners.json"), d.path().join("acp-adopted.json"));
        let none = d.path().join("agents.json");
        let good_p = json!({ "version": 1, "partners": [{ "name": "開的舊", "profile": "grok", "cwd": "C:/p" }] }).to_string();
        let good_a = json!({ "version": 1, "adopted": [{ "name": "接手舊", "session_id": "sess-1", "cwd": "C:/a" }] }).to_string();
        for (bad, good, other, other_text, label) in [(&p, &good_p, &a, &good_a, "「開新夥伴」名冊"), (&a, &good_a, &p, &good_p, "接手名冊")] {
            std::fs::write(bad, "{壞").unwrap();
            std::fs::write(other, other_text).unwrap();
            assert_eq!(keyless_list(&none, &p, &a).removable.len(), 1, "前提：讀得懂的那一份有一筆舊筆");
            let e = remove_keyless(&p, &a).unwrap_err();
            assert!(e.contains(label) && e.contains("讀不懂"), "{e}");
            assert_eq!(std::fs::read_to_string(bad).unwrap(), "{壞", "舊內容不能被洗掉");
            assert!(keyless_list(&none, &p, &a).removable.is_empty(), "另一份照做");
            std::fs::write(bad, good).unwrap();
            remove_keyless(&p, &a).unwrap();
            assert!(keyless_list(&none, &p, &a).removable.is_empty());
        }
    }

    // ---- #2702 補編號 ----

    /// 假設定檔：BOM、兩格縮排、單行陣列、一筆有編號、一筆沒寫、一筆空字串、一筆關著沒編號、一筆單行物件沒編號；`nl` 是換行
    fn agents_text(nl: &str) -> String {
        let rows = [
            r#"    {
      "name": "有編號",
      "args": ["--a", "--b"],
      "worker_id": "0123456789abcdef0123"
    }"#,
            r#"    {
      "name": "沒寫",
      "args": ["--x"]
    }"#,
            r#"    {
      "name": "空的",
      "worker_id": "",
      "label": "中文 \"引號\""
    }"#,
            r#"    { "name": "關著", "enabled": false }"#,
            r#"    {"name":"單行"}"#,
        ];
        format!("\u{feff}{{{nl}  \"workers\": [{nl}{}{nl}  ],{nl}  \"note\": 1.50{nl}}}{nl}", rows.map(|r| r.replace("\r\n", "\n").replace('\n', nl)).join(&format!(",{nl}")))
    }

    fn quiet() -> impl Fn(String) {
        |_| {}
    }

    fn bak_files(d: &Path) -> Vec<PathBuf> {
        std::fs::read_dir(d).unwrap().flatten().map(|e| e.path()).filter(|p| p.file_name().unwrap().to_string_lossy().starts_with(FILL_BACKUP_PREFIX)).collect()
    }

    // 還原驗證：把 needs_worker_id 的「已有編號就不補」拿掉，有編號那筆的編號會被換掉而紅；把補的位置改成重寫整份 JSON，逐字比對會紅
    #[test]
    fn _2702_只補缺的_補前補後只多編號這個鍵_其餘逐字相同() {
        for nl in ["\n", "\r\n"] {
            let d = tempfile::tempdir().unwrap();
            let f = d.path().join("agents.json");
            let before = agents_text(nl);
            std::fs::write(&f, &before).unwrap();
            let names = fill_keyless_config(&f, &quiet()).unwrap();
            assert_eq!(names, vec!["沒寫".to_string(), "空的".to_string(), "單行".to_string()], "關著的與已有編號的不補");
            let after = std::fs::read_to_string(&f).unwrap();
            let v: Value = serde_json::from_str(after.trim_start_matches('\u{feff}')).unwrap();
            let w = v["workers"].as_array().unwrap();
            assert_eq!(w[0]["worker_id"], "0123456789abcdef0123", "有編號的不動");
            assert!(w[3].get("worker_id").is_none(), "關著的不動");
            let ids: Vec<String> = [1, 2, 4].iter().map(|i| w[*i]["worker_id"].as_str().unwrap().to_string()).collect();
            assert!(ids.iter().all(|i| i.len() == 20 && i.chars().all(|c| c.is_ascii_hexdigit())), "{ids:?}");
            assert!(ids[0] != ids[1] && ids[1] != ids[2], "各筆編號不同");
            // 把新加的那幾處倒回去，必須和補前逐字相同（BOM、縮排、換行、單行陣列、數字寫法都在）
            let back = after.replace(&format!("{nl}      \"worker_id\": \"{}\",", ids[0]), "").replace(&format!("\"worker_id\": \"{}\"", ids[1]), "\"worker_id\": \"\"").replace(&format!("\"worker_id\": \"{}\",", ids[2]), "");
            assert_eq!(back, before, "倒回新加的片段後逐字相同（{nl:?}）");
            assert_ne!(after, before);
            assert!(after.starts_with('\u{feff}') && after.contains("\"note\": 1.50"));
        }
    }

    // 還原驗證：沒有缺的時照樣備份，這支會紅
    #[test]
    fn _2702_備份是改前的內容_沒有缺的不建備份_重複按不再改檔() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        let full = r#"{"workers":[{"name":"甲","worker_id":"k1"}]}"#;
        std::fs::write(&f, full).unwrap();
        assert!(fill_keyless_config(&f, &quiet()).unwrap().is_empty());
        assert!(bak_files(d.path()).is_empty(), "沒有缺的不建備份");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), full);
        let before = agents_text("\n");
        std::fs::write(&f, &before).unwrap();
        assert_eq!(fill_keyless_config(&f, &quiet()).unwrap().len(), 3);
        let baks = bak_files(d.path());
        assert_eq!(baks.len(), 1);
        assert_eq!(std::fs::read_to_string(&baks[0]).unwrap(), before, "備份是改前的原文");
        let after = std::fs::read_to_string(&f).unwrap();
        assert!(fill_keyless_config(&f, &quiet()).unwrap().is_empty(), "第二次 0 筆");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), after, "檔案不再變");
        assert_eq!(bak_files(d.path()).len(), 1, "第二次不再備份");
        let none = d.path().join("acp-partners.json");
        assert!(keyless_list(&f, &none, &none).config.is_empty(), "補完後設定檔舊筆清單變空");
    }

    // 還原驗證：把失敗時的 restore 拿掉，檔案會留著壞內容而紅
    #[test]
    fn _2702_寫壞或寫失敗時還原_檔案與補前逐字相同_白話原因_log有原文() {
        let before = agents_text("\n");
        type W = Box<dyn Fn(&Path, &[u8]) -> std::io::Result<()>>;
        let bad: [(&str, W, &str); 3] = [
            ("寫出壞 JSON", Box::new(|p, _| std::fs::write(p, "{壞")), FILL_RESTORED),
            ("寫出合法但內容不對", Box::new(|p, _| std::fs::write(p, r#"{"workers":[]}"#)), FILL_RESTORED),
            ("寫到一半失敗", Box::new(|p, b| {
                std::fs::write(p, &b[..b.len() / 2])?;
                Err(std::io::Error::other("磁碟滿了"))
            }), FILL_RESTORED),
        ];
        for (label, w, screen) in bad {
            let d = tempfile::tempdir().unwrap();
            let f = d.path().join("agents.json");
            std::fs::write(&f, &before).unwrap();
            let logs = Mutex::new(vec![]);
            let e = fill_with(&f, &|m| logs.lock().unwrap().push(m), &*w).unwrap_err();
            assert_eq!(e, screen, "{label}");
            assert!(!e.contains("agents") && !e.contains(".json") && !e.contains(d.path().to_str().unwrap()), "畫面字串不含檔名：{e}");
            assert_eq!(std::fs::read_to_string(&f).unwrap(), before, "{label}：還原後與補前逐字相同");
            let logs = logs.lock().unwrap();
            assert!(logs.len() == 1 && logs[0].contains("agents.json") && logs[0].contains("已用改前內容還原"), "{label}：{logs:?}");
            assert_eq!(bak_files(d.path()).len(), 1, "備份留著");
        }
        // 檔案本身壞掉：不動、白話、log 有原文
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        std::fs::write(&f, "{壞").unwrap();
        let logs = Mutex::new(vec![]);
        assert_eq!(fill_keyless_config(&f, &|m| logs.lock().unwrap().push(m)).unwrap_err(), FILL_FAILED);
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "{壞");
        assert!(logs.lock().unwrap()[0].contains("不是合法的 JSON"));
        assert!(bak_files(d.path()).is_empty());
    }

    #[test]
    fn _2702_備份只留最近幾份() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("agents.json");
        for _ in 0..6 {
            std::fs::write(&f, r#"{"workers":[{"name":"甲"}]}"#).unwrap();
            fill_keyless_config(&f, &quiet()).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        assert_eq!(bak_files(d.path()).len(), FILL_BACKUPS_KEEP);
    }

    #[test]
    fn 改名的說明都在_20_字內() {
        for m in [BAD_NAME, RENAME_FAILED, RENAME_HALF] {
            assert!(m.chars().count() <= 20, "{m}");
        }
    }
}
