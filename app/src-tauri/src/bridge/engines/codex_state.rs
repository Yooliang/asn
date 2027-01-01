use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

pub fn read_name_index(home: &Path) -> (HashMap<String, String>, HashMap<String, Vec<String>>) {
    read_name_index_checked(home).unwrap_or_default()
}

fn index_text(home: &Path) -> std::io::Result<String> {
    match std::fs::read_to_string(home.join("session_index.jsonl")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        read => read,
    }
}

pub fn read_name_index_checked(home: &Path) -> std::io::Result<(HashMap<String, String>, HashMap<String, Vec<String>>)> {
    index_text(home).map(|text| index_from_text(&text))
}

pub(super) fn every_label_of(home: &Path, id: &str) -> Vec<String> {
    let text = index_text(home).unwrap_or_default();
    let rows = text.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()).filter(|j| j["id"] == id);
    rows.map(|j| j["thread_name"].as_str().unwrap_or_default().trim().to_string()).collect()
}

fn index_from_text(text: &str) -> (HashMap<String, String>, HashMap<String, Vec<String>>) {
    let mut by_id: Vec<(String, String)> = vec![]; // 保持寫入順序
    for line in text.lines() {
        let Ok(j) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        let Some(id) = j.get("id").and_then(|v| v.as_str()) else { continue };
        let name = j.get("thread_name").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
        by_id.retain(|(i, _)| i != id);
        if !name.is_empty() {
            by_id.push((id.to_string(), name.to_string()));
        }
    }
    let mut by_name: HashMap<String, Vec<String>> = HashMap::new();
    for (id, name) in &by_id {
        by_name.entry(name.clone()).or_default().push(id.clone());
    }
    (by_id.into_iter().collect(), by_name)
}

fn lock_id(file_name: &str) -> Option<String> {
    let stem = file_name.strip_suffix(".lock").or_else(|| file_name.strip_suffix(".LOCK"))?;
    let parts: Vec<&str> = stem.split('-').collect();
    let lens = [8, 4, 4, 4, 12];
    (parts.len() == 5 && parts.iter().zip(lens).all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()))).then(|| stem.to_lowercase())
}

fn held(path: &Path) -> bool {
    match std::fs::OpenOptions::new().read(true).write(true).open(path) {
        Ok(f) => taken(&f),
        #[cfg(windows)]
        Err(e) => matches!(e.raw_os_error(), Some(32) | Some(33) | Some(5)),
        #[cfg(not(windows))]
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}
fn taken(f: &std::fs::File) -> bool {
    match f.try_lock_shared() {
        Ok(()) => f.unlock().is_err(),
        Err(std::fs::TryLockError::WouldBlock) => true,
        Err(std::fs::TryLockError::Error(_)) => cfg!(not(windows)),
    }
}

pub fn held_since_ms(home: &Path, id: &str, exists_only: bool) -> Option<u64> {
    let path = home.join("thread-writer-locks").join(format!("{id}.lock"));
    let meta = std::fs::metadata(&path).ok()?;
    if !exists_only && !held(&path) {
        return None;
    }
    let at = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
    Some(at.map_or(0, |d| d.as_millis() as u64))
}

pub fn locked_thread_ids(home: &Path, exists_only: bool) -> crate::key_tables::ThreadIdSet {
    let dir = home.join("thread-writer-locks");
    let Ok(rd) = std::fs::read_dir(&dir) else { return HashSet::new() };
    rd.flatten()
        .filter_map(|e| {
            let id = lock_id(&e.file_name().to_string_lossy())?;
            (exists_only || held(&e.path())).then_some(id)
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct Policy {
    pub approval: String,
    pub sandbox: String,
}

pub fn read_policy(rollout: &Path, chunk: usize, max_bytes: u64) -> Option<Policy> {
    scan_tail(rollout, chunk, max_bytes, "\"type\":\"turn_context\"", |j| {
        let p = j.get("payload")?;
        let approval = match p.get("approval_policy") {
            Some(serde_json::Value::String(s)) => s.clone(),
            Some(v) if !v.is_null() && v != &serde_json::Value::Bool(false) => "granular".into(),
            _ => String::new(),
        };
        Some(Policy { approval, sandbox: p.pointer("/sandbox_policy/type").and_then(|v| v.as_str()).unwrap_or("").to_string() })
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TurnSettings {
    pub model: String,
    pub effort: Option<String>,
}

pub fn read_turn_settings(rollout: &Path, chunk: usize, max_bytes: u64) -> Option<TurnSettings> {
    scan_tail(rollout, chunk, max_bytes, "\"model\":", |j| {
        let (at, effort) = match (j.get("type")?.as_str()?, j.pointer("/payload/type").and_then(|v| v.as_str())) {
            ("turn_context", _) => (j.get("payload")?, "effort"),
            ("event_msg", Some("thread_settings_applied")) => (j.pointer("/payload/thread_settings")?, "reasoning_effort"),
            _ => return None,
        };
        let word = |k: &str| at.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        Some(TurnSettings { model: word("model")?, effort: word(effort) })
    })
}

pub fn read_context_usage(rollout: &Path, chunk: usize, max_bytes: u64) -> Option<(u8, u64, u64)> {
    scan_tail(rollout, chunk, max_bytes, "\"type\":\"token_count\"", |j| {
        let info = j.pointer("/payload/info")?;
        let used = info.pointer("/last_token_usage/total_tokens")?.as_u64()?;
        let limit = info.get("model_context_window")?.as_u64().filter(|n| *n > 0)?;
        Some((crate::bridge::roster::usage_pct(used, limit)?, used, limit))
    })
}

pub(crate) fn born_ms(id: &str) -> Option<u64> {
    let hex: String = id.chars().filter(|c| *c != '-').collect();
    (hex.len() == 32 && hex.is_ascii() && &hex[12..13] == "7").then(|| u64::from_str_radix(&hex[..12], 16).ok()).flatten()
}

const DAY_MS: u64 = 86_400_000;

pub fn rollout_of(home: &Path, id: &str) -> Option<std::path::PathBuf> {
    let born = born_ms(id)?;
    let end = format!("-{id}.jsonl");
    [born, born.saturating_sub(DAY_MS), born + DAY_MS].into_iter().find_map(|at| {
        let day = crate::quota_core::iso_secs(at as i64);
        let dir = home.join("sessions").join(&day[..4]).join(&day[5..7]).join(&day[8..10]);
        std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| p.file_name().is_some_and(|f| f.to_string_lossy().ends_with(&end)))
    })
}

pub fn first_row(rollout: &Path) -> Option<serde_json::Value> {
    let mut line = String::new();
    BufReader::new(std::fs::File::open(rollout).ok()?).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

pub(crate) fn is_no_rollout(message: &str) -> bool {
    message.contains("missing source rollout") || message.contains("no rollout found")
}

pub(crate) const NOT_LOADED: &str = "thread not loaded";

pub(crate) fn never_spoken(message: &str) -> bool {
    is_no_rollout(message) || message.contains(NOT_LOADED)
}

pub fn turn_going(rollout: &Path) -> bool {
    let last = scan_tail(rollout, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES, "\"type\":\"event_msg\"", |j| match j.pointer("/payload/type")?.as_str()? {
        "task_started" => Some(true),
        "task_complete" | "turn_aborted" => Some(false),
        _ => None,
    });
    last == Some(true)
}

pub fn last_count<T>(rollout: &Path, pick: impl Fn(&serde_json::Value) -> Option<T>) -> Option<T> {
    scan_tail(rollout, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES, "\"type\":\"token_count\"", pick)
}

pub const ROLLOUT_CHUNK: usize = 1 << 18;
pub const ROLLOUT_MAX_BYTES: u64 = 8 << 20;

fn usage_fields(t: &serde_json::Value) -> Option<(u64, u64, u64)> {
    let input = t.get("input_tokens")?.as_u64()?;
    let output = t.get("output_tokens")?.as_u64()?;
    let cached = match t.get("cached_input_tokens") {
        None | Some(serde_json::Value::Null) => 0,
        Some(v) => v.as_u64()?,
    }
    .min(input);
    Some((input, cached, output))
}

fn fork_parent_usage(rollout: &Path) -> Result<Option<(u64, u64, u64)>, String> {
    let file = std::fs::File::open(rollout).map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(file);
    let mut forked = false;
    let mut first_line = true;
    let mut buf: Vec<u8> = vec![];
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).map_err(|e| e.to_string())? == 0 {
            return if forked { Err("分支對話找不到第一筆累積用量，算不出父對話累積".to_string()) } else { Ok(None) };
        }
        let line = String::from_utf8_lossy(&buf);
        if line.trim().is_empty() {
            continue;
        }
        let is_first = first_line;
        first_line = false;
        if line.contains("forked_from_id") || (is_first && line.contains("session_meta")) {
            if let Ok(j) = serde_json::from_str::<serde_json::Value>(&line) {
                if j.get("type").and_then(|v| v.as_str()) == Some("session_meta") {
                    forked = [j.pointer("/payload/forked_from_id"), j.get("forked_from_id")].into_iter().flatten().any(|v| v.as_str().is_some_and(|s| !s.is_empty()));
                    if !forked {
                        return Ok(None);
                    }
                    continue;
                }
            }
        }
        if !line.contains("token_count") {
            continue;
        }
        let Ok(j) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if j.pointer("/payload/type").and_then(|v| v.as_str()) != Some("token_count") {
            continue;
        }
        let Some(info) = j.pointer("/payload/info").filter(|v| !v.is_null()) else { continue };
        if !forked {
            if info.get("total_token_usage").and_then(usage_fields).is_some() {
                return Ok(None);
            }
            continue;
        }
        let total = info.get("total_token_usage").and_then(usage_fields);
        let last = info.get("last_token_usage").and_then(usage_fields);
        let (Some(total), Some(last)) = (total, last) else {
            return Err("分支對話第一筆累積用量缺本輪或累積數字，算不出父對話累積".to_string());
        };
        let parent = (total.0.checked_sub(last.0), total.1.checked_sub(last.1), total.2.checked_sub(last.2));
        return match parent {
            (Some(input), Some(cached), Some(output)) => Ok(Some((input, cached, output))),
            _ => Err("分支對話第一筆累積用量比本輪少，算不出父對話累積".to_string()),
        };
    }
}

pub fn read_total_usage(rollout: &Path, chunk: usize, max_bytes: u64) -> Result<Option<(u64, u64, u64)>, String> {
    std::fs::metadata(rollout).map_err(|e| e.to_string())?;
    let Some(latest) = scan_tail(rollout, chunk, max_bytes, "\"type\":\"token_count\"", |j| usage_fields(j.pointer("/payload/info/total_token_usage")?)) else {
        return Ok(None);
    };
    let parent = fork_parent_usage(rollout)?.unwrap_or_default();
    let input = latest.0.saturating_sub(parent.0);
    let cached = latest.1.saturating_sub(parent.1).min(input);
    Ok(Some((input - cached, cached, latest.2.saturating_sub(parent.2))))
}

fn scan_tail<T>(rollout: &Path, chunk: usize, max_bytes: u64, needle: &str, parse: impl Fn(&serde_json::Value) -> Option<T>) -> Option<T> {
    let mut f = std::fs::File::open(rollout).ok()?;
    let size = f.metadata().ok()?.len();
    let mut pos = size;
    let mut carry: Vec<u8> = vec![];
    while pos > 0 && size - pos < max_bytes {
        let len = (chunk as u64).min(pos);
        pos -= len;
        let mut buf = vec![0u8; len as usize];
        f.seek(SeekFrom::Start(pos)).ok()?;
        f.read_exact(&mut buf).ok()?;
        buf.extend_from_slice(&carry);
        carry.clear();
        let data: Vec<u8> = if pos > 0 {
            match buf.iter().position(|b| *b == b'\n') {
                None => {
                    carry = buf;
                    continue;
                }
                Some(nl) => {
                    carry = buf[..nl].to_vec();
                    buf[nl + 1..].to_vec()
                }
            }
        } else {
            buf
        };
        let text = String::from_utf8_lossy(&data);
        for line in text.lines().rev() {
            if !line.contains(needle) {
                continue;
            }
            let Ok(j) = serde_json::from_str::<serde_json::Value>(line) else { continue };
            if let Some(v) = parse(&j) {
                return Some(v);
            }
        }
    }
    None
}

pub const ALLOW_FULL_ACCESS: &str = "ASN_CODEX_ALLOW_FULL_ACCESS";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoOutsideWords {
    Unread,
    FullAccess,
}

pub fn takes_outside_words(rollout: Option<&Path>, allow_full: bool) -> Result<(), NoOutsideWords> {
    if allow_full {
        return Ok(());
    }
    match rollout.and_then(|p| read_policy(p, 1 << 20, 64 << 20)) {
        None => Err(NoOutsideWords::Unread),
        Some(p) if is_full_access(&p) => Err(NoOutsideWords::FullAccess),
        Some(_) => Ok(()),
    }
}

pub fn is_full_access(p: &Policy) -> bool {
    matches!(p.sandbox.as_str(), "danger-full-access" | "external-sandbox" | "externalSandbox" | "dangerFullAccess")
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "00000000-0000-7000-8000-000000000001";
    const B: &str = "00000000-0000-7000-8000-000000000002";

    #[test]
    fn 名字索引_後面的行蓋過前面_空名字等於沒有名字() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join("session_index.jsonl"),
            format!("{{\"id\":\"{A}\",\"thread_name\":\"甲\"}}\n壞行\n{{\"id\":\"{B}\",\"thread_name\":\"乙\"}}\n{{\"id\":\"{A}\",\"thread_name\":\"甲2\"}}\n{{\"id\":\"{B}\",\"thread_name\":\"  \"}}\n"),
        )
        .unwrap();
        let (by_id, by_name) = read_name_index(d.path());
        assert_eq!(by_id.get(A).map(String::as_str), Some("甲2"));
        assert!(!by_id.contains_key(B));
        assert_eq!(by_name.get("甲2"), Some(&vec![A.to_string()]));
        assert!(read_name_index(&d.path().join("none")).0.is_empty());
    }

    #[test]
    fn 名字索引_檔案不存在是空_其他讀取錯誤要回錯誤() {
        let d = tempfile::tempdir().unwrap();
        let (by_id, by_name) = read_name_index_checked(d.path()).unwrap();
        assert!(by_id.is_empty() && by_name.is_empty(), "新機器沒有索引檔：正常，回空");
        // 索引的位置被資料夾佔著：讀不了，不能當成「沒有舊對話」
        std::fs::create_dir(d.path().join("session_index.jsonl")).unwrap();
        assert!(read_name_index_checked(d.path()).is_err());
        assert!(read_name_index(d.path()).0.is_empty(), "舊函式照舊：讀不到就是空");
    }

    #[test]
    fn 鎖檔_只認_uuid_格式_exists_模式只看檔案在不在() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("thread-writer-locks");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("{A}.lock")), "").unwrap();
        std::fs::write(dir.join("notes.txt"), "").unwrap();
        std::fs::write(dir.join("zz.lock"), "").unwrap();
        let ids = locked_thread_ids(d.path(), true);
        assert_eq!(ids.into_iter().collect::<Vec<_>>(), vec![A.to_string()]);
        assert!(locked_thread_ids(&d.path().join("none"), true).is_empty());
    }

    #[cfg(not(windows))]
    #[test]
    fn 視窗整個被關掉留下的鎖檔_沒人鎖著就不算開著_7689() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("thread-writer-locks");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(format!("{A}.lock"));
        std::fs::write(&f, "").unwrap();
        assert!(locked_thread_ids(d.path(), false).is_empty(), "殘檔：沒人鎖著");
        assert_eq!(held_since_ms(d.path(), A, false), None);
        let owner = std::fs::OpenOptions::new().read(true).write(true).open(&f).unwrap();
        owner.lock().unwrap();
        assert_eq!(locked_thread_ids(d.path(), false).len(), 1, "有人鎖著");
        assert!(held_since_ms(d.path(), A, false).is_some_and(|t| t > 0));
        owner.unlock().unwrap();
        assert!(locked_thread_ids(d.path(), false).is_empty(), "查的時候沒有把鎖留在自己手上，放掉就不算開著");
        assert_eq!(held_since_ms(d.path(), B, false), None, "沒有這個檔");
    }

    #[cfg(not(windows))]
    #[test]
    fn 查完就放開鎖_檔案還被剛開的程式帶著也不會誤判成開著() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join(format!("{A}.lock"));
        std::fs::write(&p, "").unwrap();
        let asked = std::fs::OpenOptions::new().read(true).write(true).open(&p).unwrap();
        let carried = asked.try_clone().unwrap();
        assert!(!taken(&asked));
        drop(asked);
        let codex = std::fs::File::open(&p).unwrap();
        assert!(codex.try_lock().is_ok(), "剛才查的那一次沒有把鎖留下來，Codex 拿得到獨占的鎖");
        codex.unlock().unwrap();
        assert!(!held(&p));
        carried.lock().unwrap();
        assert!(held(&p), "真的有人鎖著照樣認得");
    }

    #[test]
    fn _9459_兩處同時查同一段沒人開的對話_都答沒開著() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join(format!("{A}.lock"));
        let other = std::fs::File::create(&p).unwrap();
        other.try_lock_shared().unwrap();
        assert!(!held(&p), "另一處也正在查，不是有人開著");
        other.unlock().unwrap();
        other.try_lock().unwrap();
        assert!(held(&p), "Codex 開著時拿的是獨占的鎖");
    }

    #[cfg(windows)]
    #[test]
    fn windows_殘檔沒人持有不算開著_有人以不共用方式開著才算() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("thread-writer-locks");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(format!("{A}.lock"));
        std::fs::write(&f, "").unwrap();
        assert!(locked_thread_ids(d.path(), false).is_empty(), "殘檔：沒人持有");
        let _holder = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&f).unwrap();
        assert_eq!(locked_thread_ids(d.path(), false).len(), 1, "有人以不共用方式開著");
    }

    fn turn_context(sandbox: &str, approval: &str) -> String {
        format!("{{\"type\":\"turn_context\",\"payload\":{{\"approval_policy\":\"{approval}\",\"sandbox_policy\":{{\"type\":\"{sandbox}\"}}}}}}\n")
    }

    #[test]
    fn 權限設定_取最後一個_turn_context_完全存取被認出() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("r.jsonl");
        std::fs::write(&f, format!("{}{{\"type\":\"x\"}}\n{}{{\"type\":\"y\"}}\n", turn_context("read-only", "on-request"), turn_context("danger-full-access", "never"))).unwrap();
        let p = read_policy(&f, 1 << 20, 64 << 20).unwrap();
        assert_eq!(p, Policy { approval: "never".into(), sandbox: "danger-full-access".into() });
        assert!(is_full_access(&p));
        assert!(!is_full_access(&Policy { approval: String::new(), sandbox: "workspace-write".into() }));
        assert!(read_policy(&d.path().join("none"), 1 << 20, 64 << 20).is_none());
        std::fs::write(&f, "{\"type\":\"x\"}\n").unwrap();
        assert!(read_policy(&f, 1 << 20, 64 << 20).is_none(), "完全沒有 turn_context＝不知道");
    }

    #[test]
    fn 長對話_turn_context_離結尾很遠也讀得到_中文不會被段落切壞() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("long.jsonl");
        let mut text = turn_context("danger-full-access", "never");
        for i in 0..4000 {
            text.push_str(&format!("{{\"type\":\"item\",\"text\":\"填充內容{i}：中文字中文字中文字中文字\"}}\n"));
        }
        std::fs::write(&f, &text).unwrap();
        let p = read_policy(&f, 4096, 64 << 20).unwrap();
        assert_eq!(p.sandbox, "danger-full-access");
        assert!(read_policy(&f, 4096, 8192).is_none());
    }

    #[test]
    fn codex_內容用量_2760_取最後一筆_token_count_的_last_不用累積總量() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("r.jsonl");
        let line = |last: u64, total: u64| format!("{{\"timestamp\":\"2026-12-16T00:00:00Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":{{\"last_token_usage\":{{\"input_tokens\":18193,\"cached_input_tokens\":10624,\"output_tokens\":371,\"reasoning_output_tokens\":3,\"total_tokens\":{last}}},\"total_token_usage\":{{\"input_tokens\":90000,\"cached_input_tokens\":50000,\"output_tokens\":1000,\"reasoning_output_tokens\":10,\"total_tokens\":{total}}},\"model_context_window\":258400}},\"rate_limits\":null}}}}\n");
        std::fs::write(&f, format!("{}{}{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":null}}}}\n", line(18564, 18564), line(129200, 200000))).unwrap();
        assert_eq!(read_context_usage(&f, 4096, 64 << 20), Some((50, 129200, 258400)));
        std::fs::write(&f, "{\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":null}}\n").unwrap();
        assert_eq!(read_context_usage(&f, 4096, 64 << 20), None);
        assert_eq!(read_context_usage(&d.path().join("none"), 4096, 64 << 20), None);
    }

    fn total_line(input: u64, cached: &str, output: u64) -> String {
        format!("{{\"timestamp\":\"2026-12-16T00:00:00Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":{{\"last_token_usage\":{{\"input_tokens\":18193,\"cached_input_tokens\":10624,\"output_tokens\":371,\"reasoning_output_tokens\":3,\"total_tokens\":18564}},\"total_token_usage\":{{\"input_tokens\":{input}{cached},\"output_tokens\":{output},\"reasoning_output_tokens\":10,\"total_tokens\":{}}},\"model_context_window\":258400}},\"rate_limits\":null}}}}\n", input + output)
    }

    #[test]
    fn codex_累積用量_2760_取最後一筆讀得到的累積總量_新送出扣掉快取() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("r.jsonl");
        let read = |f: &Path| read_total_usage(f, 4096, 64 << 20);
        std::fs::write(&f, format!("{}{}{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":null}}}}\n", total_line(40000, ",\"cached_input_tokens\":10000", 500), total_line(90000, ",\"cached_input_tokens\":50000", 1000))).unwrap();
        assert_eq!(read(&f), Ok(Some((40000, 50000, 1000))), "OpenAI 的 input 含快取：新送出＝input−cached；最後一筆沒數字就往前找");
        std::fs::write(&f, total_line(300, ",\"cached_input_tokens\":null", 7)).unwrap();
        assert_eq!(read(&f), Ok(Some((300, 0, 7))), "沒有快取數字當 0");
        std::fs::write(&f, total_line(300, "", 7)).unwrap();
        assert_eq!(read(&f), Ok(Some((300, 0, 7))));
        std::fs::write(&f, total_line(300, ",\"cached_input_tokens\":900", 7)).unwrap();
        assert_eq!(read(&f), Ok(Some((0, 300, 7))), "快取比 input 大：不出現負數，快取最多到 input");
        std::fs::write(&f, total_line(300, ",\"cached_input_tokens\":-1", 7)).unwrap();
        assert_eq!(read(&f), Ok(None), "壞值整筆不收，不當 0");
        std::fs::write(&f, format!("{}{}", total_line(500, ",\"cached_input_tokens\":100", 9), total_line(900, ",\"cached_input_tokens\":1.5", 20))).unwrap();
        assert_eq!(read(&f), Ok(Some((400, 100, 9))), "最後一筆是壞值：取前面讀得到的那筆");
        std::fs::write(&f, total_line(300, ",\"cached_input_tokens\":1.0", 7)).unwrap();
        assert_eq!(read(&f), Ok(None), "小數不收");
        std::fs::write(&f, total_line(300, "", 7).replace("\"input_tokens\":300", "\"input\":300")).unwrap();
        assert_eq!(read(&f), Ok(None), "少了新送出不收");
        std::fs::write(&f, total_line(300, "", 7).replace("\"output_tokens\":7", "\"output\":7")).unwrap();
        assert_eq!(read(&f), Ok(None), "少了輸出不收");
        std::fs::write(&f, "{\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":null}}\n").unwrap();
        assert_eq!(read(&f), Ok(None));
        let missing = read(&d.path().join("none")).unwrap_err();
        assert!(missing.contains("No such file"), "檔打不開要帶原因：{missing}");
    }

    fn fork_line(last: (u64, u64, u64), total: (u64, u64, u64)) -> String {
        format!("{{\"timestamp\":\"2026-12-18T05:57:55Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":{{\"last_token_usage\":{{\"input_tokens\":{},\"cached_input_tokens\":{},\"output_tokens\":{},\"total_tokens\":{}}},\"total_token_usage\":{{\"input_tokens\":{},\"cached_input_tokens\":{},\"output_tokens\":{},\"total_tokens\":{}}},\"model_context_window\":258400}},\"rate_limits\":null}}}}\n", last.0, last.1, last.2, last.0 + last.2, total.0, total.1, total.2, total.0 + total.2)
    }

    #[test]
    fn codex_累積用量_5084_分支扣掉父對話累積_不是分支不扣() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("r.jsonl");
        let read = |f: &Path| read_total_usage(f, 4096, 64 << 20);
        let fork_meta = "{\"timestamp\":\"2026-12-18T05:57:55Z\",\"type\":\"session_meta\",\"payload\":{\"id\":\"01a287ba\",\"forked_from_id\":\"01a287b9\"}}\n";
        let first = fork_line((15991, 0, 5), (47884, 15929, 17));
        std::fs::write(&f, format!("{fork_meta}{first}")).unwrap();
        assert_eq!(read(&f), Ok(Some((15991, 0, 5))), "分支第一筆 total 帶父累積 31893／15929／12，只算分支自己這一輪");
        std::fs::write(&f, format!("{fork_meta}{first}{}", fork_line((12116, 4071, 13), (60000, 20000, 30)))).unwrap();
        assert_eq!(read(&f), Ok(Some((24036, 4071, 18))), "分支之後每一筆都扣同一份父累積：新送出 (60000−31893)−(20000−15929)、快取 20000−15929、輸出 30−12");
        std::fs::write(&f, format!("{fork_meta}{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":null}}}}\n{first}")).unwrap();
        assert_eq!(read(&f), Ok(Some((15991, 0, 5))), "第一筆 token_count 沒數字，往後第一筆讀得到的才是分支第一輪");
        let plain_meta = "{\"timestamp\":\"2026-12-18T05:57:55Z\",\"type\":\"session_meta\",\"payload\":{\"id\":\"01a287b9\",\"forked_from_id\":null}}\n";
        std::fs::write(&f, format!("{plain_meta}{}{}", fork_line((15932, 0, 6), (15932, 0, 6)), fork_line((15961, 15929, 6), (31893, 15929, 12)))).unwrap();
        assert_eq!(read(&f), Ok(Some((15964, 15929, 12))), "續接同一個檔往上累加、不是分支：全額照算，不扣");
        std::fs::write(&f, fork_meta).unwrap();
        assert_eq!(read(&f), Ok(None), "分支還沒送出第一句：沒有累積數字，不放 0");
        std::fs::write(&f, format!("{fork_meta}{}", first.replace("\"last_token_usage\":{\"input_tokens\":15991,\"cached_input_tokens\":0,\"output_tokens\":5,\"total_tokens\":15996}", "\"last_token_usage\":null"))).unwrap();
        let err = read(&f).unwrap_err();
        assert!(err.contains("父對話"), "分支第一筆缺本輪數字、算不出父累積：要講明原因，不全額重複算：{err}");
    }
}
