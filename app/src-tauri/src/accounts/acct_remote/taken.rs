//! 已取走的指令、各家廠商與簽章標記、事件記錄、自動切換次數限制、取走清單的存檔與還原。
use super::*;

pub(super) fn with_taken<T>(f: impl FnOnce(&mut HashMap<String, (String, Instant)>) -> T) -> T {
    let mut g = TAKEN.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(HashMap::new);
    m.retain(|id, (_, t)| !left(id, *t).is_zero());
    let r = f(m);
    let mut mg = META.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(meta) = mg.as_mut() {
        meta.retain(|id, _| m.contains_key(id));
    }
    if let Some(v) = VENDORS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        v.retain(|id, _| m.contains_key(id));
    }
    if let Some(a) = ASK.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        a.retain(|id, _| m.contains_key(id));
    }
    r
}

pub(super) fn left(id: &str, at: Instant) -> Duration {
    let since = taken_at(id).map(|ms| Duration::from_millis(crate::heartbeat::now_ms().saturating_sub(ms))).unwrap_or_default();
    ENTRY_TTL.saturating_sub(at.elapsed().max(since))
}

pub(super) fn taken_at(id: &str) -> Option<u64> {
    SEEN.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id)).copied()
}

pub(super) fn new_here(id: &str, at_ms: u64) -> bool {
    let mut g = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let m = g.get_or_insert_with(HashMap::new);
    let now = crate::heartbeat::now_ms();
    m.retain(|_, at| now.saturating_sub(*at) < SEEN_KEEP_MS);
    m.insert(id.to_string(), m.get(id).copied().unwrap_or(at_ms)).is_none()
}

pub(super) fn set_vendor(id: &str, vendor: &str) {
    VENDORS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.to_string(), vendor.to_string());
}

pub(super) fn vendor_of(id: &str) -> String {
    VENDORS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id)).cloned().unwrap_or_else(|| "claude".into())
}

/// 後端回的 vendor 只認 claude 或 grok，其餘（包含缺欄位）一律當 claude 之前就被 parse_pending 擋掉了
pub(super) fn row_vendor(row: &Value) -> &'static str {
    if row.get("vendor").and_then(Value::as_str) == Some("grok") { "grok" } else { "claude" }
}

pub(super) fn set_meta(id: &str, by: &str, signed: bool) {
    META.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(id.to_string(), (by.to_string(), signed));
}

pub(super) fn is_signed(id: &str) -> bool {
    META.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(id)).is_some_and(|(_, signed)| *signed)
}

// ---------- 本機日誌、自動切換頻率上限、待辦存檔 ----------
/// 同一小時內，靠「本人簽章」免確認的切換最多這麼多次；超過的照舊要在本機按確認（設定「信任自己的設備」不受這個限制）
pub(super) const AUTO_MAX_PER_HOUR: usize = 3;

pub(super) const AUTO_WINDOW_MS: u64 = 60 * 60 * 1000;

pub(super) const LOG_MAX_BYTES: u64 = 200 * 1024;

pub(super) fn log_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-remote.log")
}

/// 本機日誌：一行一件事（時間毫秒、事件、編號、發起端、email…）。只放編號與 email，沒有任何權杖。
/// 超過 200 KB 就只留後半，寫不進去也不影響切換。
pub(super) fn log_event(data_dir: &Path, event: &str, id: &str, detail: &str) {
    use std::io::Write;
    let line = format!("{}\t{}\t{}\t{}\n", crate::heartbeat::now_ms(), event, id, detail.replace(['\n', '\r', '\t'], " "));
    let p = log_path(data_dir);
    if std::fs::metadata(&p).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
        if let Ok(t) = std::fs::read_to_string(&p) {
            // 從中間往後找第一個換行再切：用位元組找（換行一定在字元邊界上；以前切在中文字中間會把整個日誌清空）
            let mid = t.len() / 2;
            let keep = t.as_bytes()[mid..].iter().position(|&b| b == b'\n').map(|i| &t[mid + i + 1..]).unwrap_or("");
            // 日誌截半：純狀態
            let _ = crate::settings::atomic::write(&p, keep.as_bytes(), crate::settings::atomic::STATE);
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = f.write_all(line.as_bytes());
    }
}

pub(super) fn auto_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-auto.json")
}

pub(super) fn auto_times(data_dir: &Path, now_ms: u64) -> Vec<u64> {
    std::fs::read_to_string(auto_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Vec<u64>>(&t).ok()).unwrap_or_default().into_iter().filter(|t| now_ms.saturating_sub(*t) < AUTO_WINDOW_MS).collect()
}

/// 現在還能不能再靠簽章免確認切換
pub fn auto_allowed(data_dir: &Path, now_ms: u64) -> bool {
    auto_times(data_dir, now_ms).len() < AUTO_MAX_PER_HOUR
}

pub(super) fn auto_record(data_dir: &Path, now_ms: u64) {
    let mut t = auto_times(data_dir, now_ms);
    t.push(now_ms);
    let _ = crate::settings::atomic::write(&auto_path(data_dir), serde_json::to_string(&t).unwrap_or_default().as_bytes(), crate::settings::atomic::STATE);
}

pub(super) fn taken_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("acct-taken.json")
}

/// 把還沒處理的指令存檔：[{ id, email, by, signed, at（取走的時間，毫秒）}]。重啟後讀回來，才不會在「取走」與「按確定」之間重啟就找不到。
pub(super) fn taken_persist(data_dir: &Path) {
    let now = crate::heartbeat::now_ms();
    let rows: Vec<Value> = with_taken(|m| {
        let meta = META.lock().unwrap_or_else(|e| e.into_inner());
        m.iter()
            .map(|(id, (email, t))| {
                let (by, signed) = meta.as_ref().and_then(|x| x.get(id)).cloned().unwrap_or_default();
                json!({ "id": id, "email": email, "by": by, "signed": signed, "vendor": vendor_of(id), "at": taken_at(id).unwrap_or_else(|| now.saturating_sub(t.elapsed().as_millis() as u64)) })
            })
            .collect()
    });
    if rows.is_empty() {
        let _ = std::fs::remove_file(taken_path(data_dir));
    } else {
        let _ = crate::settings::atomic::write(&taken_path(data_dir), Value::Array(rows).to_string().as_bytes(), crate::settings::atomic::STATE);
    }
}

/// 把存檔讀回記憶體（只收格式對、沒過期的），回傳讀回來的（編號, email, 發起端, 是否簽章）。已經在記憶體裡的編號不動。
pub(super) fn taken_restore(data_dir: &Path) -> Vec<(String, String, String, bool)> {
    let now = crate::heartbeat::now_ms();
    let rows = std::fs::read_to_string(taken_path(data_dir)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let mut out = vec![];
    for r in rows {
        let (Some(id), Some(email), Some(by), at) = (r.get("id").and_then(Value::as_str), r.get("email").and_then(Value::as_str), r.get("by").and_then(Value::as_str), r.get("at").and_then(Value::as_u64)) else { continue };
        let age = Duration::from_millis(now.saturating_sub(at.unwrap_or(0)));
        let Some(email) = claude_accounts::normalize_email(email) else { continue };
        if !is_uuid(id) || !valid_node(by) || age >= ENTRY_TTL {
            continue;
        }
        let signed = r.get("signed").and_then(Value::as_bool) == Some(true);
        new_here(id, at.unwrap_or(0));
        let fresh = with_taken(|m| {
            if m.contains_key(id) {
                return false;
            }
            m.insert(id.to_string(), (email.clone(), Instant::now().checked_sub(age).unwrap_or_else(Instant::now)));
            true
        });
        if fresh {
            set_meta(id, by, signed);
            set_vendor(id, if r.get("vendor").and_then(Value::as_str) == Some("grok") { "grok" } else { "claude" });
            out.push((id.to_string(), email, by.to_string(), signed));
        }
    }
    out
}
