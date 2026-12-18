use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// → (id → 名字, 名字 → id 們（舊→新）)；名字被改成空字串就視為沒有名字
pub fn read_name_index(home: &Path) -> (HashMap<String, String>, HashMap<String, Vec<String>>) {
    read_name_index_checked(home).unwrap_or_default()
}

/// 同 [`read_name_index`]，但讀不到要讓呼叫端知道：檔案不存在＝新機器的正常狀態（回空），其他讀取錯誤（權限、被鎖、不是文字檔）回 Err。
/// 開新夥伴要靠它決定「接舊對話還是開新的」，讀不到時不能當成沒有（#2485）
pub fn read_name_index_checked(home: &Path) -> std::io::Result<(HashMap<String, String>, HashMap<String, Vec<String>>)> {
    let text = match std::fs::read_to_string(home.join("session_index.jsonl")) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    Ok(index_from_text(&text))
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

#[cfg(windows)]
fn held(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    match std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(path) {
        Ok(_) => false,
        // 2、3＝檔案或資料夾不存在；32、33、5＝被別的行程鎖住／拒絕存取（持有中）
        Err(e) => matches!(e.raw_os_error(), Some(32) | Some(33) | Some(5)),
    }
}
#[cfg(not(windows))]
fn held(_path: &Path) -> bool {
    true // 非 Windows 只看檔案在不在
}

/// 正被某個行程開著的 thread id 集合。exists_only＝只看鎖檔在不在（測試與不支援的平台用）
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

pub fn read_context_usage(rollout: &Path, chunk: usize, max_bytes: u64) -> Option<(u8, u64, u64)> {
    scan_tail(rollout, chunk, max_bytes, "\"type\":\"token_count\"", |j| {
        let info = j.pointer("/payload/info")?;
        let used = info.pointer("/last_token_usage/total_tokens")?.as_u64()?;
        let limit = info.get("model_context_window")?.as_u64().filter(|n| *n > 0)?;
        let pct = ((used as u128 * 100 + limit as u128 / 2) / limit as u128).min(100) as u8;
        Some((pct, used, limit))
    })
}

pub const ROLLOUT_CHUNK: usize = 1 << 18;
pub const ROLLOUT_MAX_BYTES: u64 = 8 << 20;

pub fn read_total_usage(rollout: &Path, chunk: usize, max_bytes: u64) -> Result<Option<(u64, u64, u64)>, String> {
    std::fs::metadata(rollout).map_err(|e| e.to_string())?;
    Ok(scan_tail(rollout, chunk, max_bytes, "\"type\":\"token_count\"", |j| {
        let t = j.pointer("/payload/info/total_token_usage")?;
        let input = t.get("input_tokens")?.as_u64()?;
        let output = t.get("output_tokens")?.as_u64()?;
        let cached = match t.get("cached_input_tokens") {
            None | Some(serde_json::Value::Null) => 0,
            Some(v) => v.as_u64()?,
        }
        .min(input);
        Some((input - cached, cached, output))
    }))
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
}
