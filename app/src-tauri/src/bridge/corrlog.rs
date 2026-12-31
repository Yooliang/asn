use crate::partner::id::PartnerId;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const MAX_BODY_BYTES: usize = 4096;
pub const MAX_ENTRIES: usize = 200;
pub const MAX_FILE_BYTES: usize = 1024 * 1024;
const KEEP_ENTRIES: usize = MAX_ENTRIES * 3 / 4;
const KEEP_FILE_BYTES: usize = MAX_FILE_BYTES * 3 / 4;
pub const TRUNC_MARK: &str = "（以下省略）";
const MARK: char = '▌';
pub const HEADER_PREFIX: &str = "# 夥伴 ID：";
const NAME_MARK: &str = "｜目前名字：";

pub fn one_line(s: &str) -> String {
    s.chars().map(|c| if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') { ' ' } else { c }).collect::<String>().trim().to_string()
}

pub fn header_line(partner_id: &str, name: &str) -> String {
    format!("{HEADER_PREFIX}{}{NAME_MARK}{}", one_line(partner_id), one_line(name))
}

fn split_header(text: &str) -> (Option<&str>, &str) {
    if !text.starts_with(HEADER_PREFIX) {
        return (None, text);
    }
    match text.find('\n') {
        Some(i) => (Some(text[..i].trim_end_matches('\r')), &text[i + 1..]),
        None => (Some(text.trim_end_matches('\r')), ""),
    }
}

pub fn safe_name(name: &str) -> String {
    name.chars().map(|c| if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || (c as u32) < 0x20 { '_' } else { c }).collect()
}

pub fn file_of(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{}.md", safe_name(name)))
}

/// 以夥伴 ID 為鍵的檔案（#153）：檔名規則同 [`file_of`]，只是鍵換成夥伴 ID
pub fn pid_file_of(dir: &Path, partner_id: &str) -> PathBuf {
    file_of(dir, partner_id)
}

pub fn history_tail(dir: &Path, partner: &PartnerId, max_chars: usize, skip_id: Option<&str>) -> Result<String, String> {
    let text = read_existing(&pid_file_of(dir, &partner.to_string()))?;
    let (_, body) = split_header(&text);
    let kept;
    let body = match skip_id {
        Some(id) => {
            let tag = format!("｜id={id}");
            kept = split_entries(body).into_iter().filter(|e| !e.lines().next().is_some_and(|l| l.trim_end().ends_with(&tag))).collect::<String>();
            kept.as_str()
        }
        None => body,
    };
    let body = body.trim();
    let total = body.chars().count();
    if total <= max_chars {
        return Ok(body.to_string());
    }
    let cut: String = body.chars().skip(total - max_chars).collect();
    let tail = match cut.find(&format!("\n{MARK}")) {
        Some(i) => &cut[i + 1..],
        None => cut.as_str(),
    };
    Ok(format!("（更早的記錄省略）\n{tail}"))
}

pub fn path_line_of(file: &Path) -> String {
    format!("你與收發室的往來記錄在：{}（接手前請先讀）", file.display())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Dir {
    /// 收發室轉交給這個視窗
    Received,
    /// 這個視窗的回覆／代寄（經橋轉出）
    Replied,
    /// 視窗自己用命令列回信或寄信，橋只看得到記號（沒有內文）
    Direct,
    /// 手機下令的視窗管理操作（詳情、改名、切換模型、關閉、轉交）：誰下的令、做了什麼、結果
    Op,
}

pub struct Entry<'a> {
    pub ts_ms: u64,
    pub dir: Dir,
    pub from: &'a str,
    pub to: &'a str,
    pub id: &'a str,
    pub body: &'a str,
    pub attachments: &'a [String],
}

pub struct CorrLog {
    dir: PathBuf,
}

static FILES: Mutex<()> = Mutex::new(());

fn files_lock() -> std::sync::MutexGuard<'static, ()> {
    FILES.lock().unwrap_or_else(|p| p.into_inner())
}

fn local_fields(ms: u64) -> (u64, u64, u64, u64, u64, u64) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows_sys::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
        let ticks = (ms as u128 + 11_644_473_600_000) * 10_000;
        let ft = FILETIME { dwLowDateTime: (ticks & 0xffff_ffff) as u32, dwHighDateTime: (ticks >> 32) as u32 };
        let mut utc: SYSTEMTIME = unsafe { std::mem::zeroed() };
        let mut loc: SYSTEMTIME = unsafe { std::mem::zeroed() };
        unsafe {
            if FileTimeToSystemTime(&ft, &mut utc) != 0 && SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut loc) != 0 {
                return (loc.wYear as u64, loc.wMonth as u64, loc.wDay as u64, loc.wHour as u64, loc.wMinute as u64, loc.wSecond as u64);
            }
        }
    }
    utc_fields(ms)
}

fn utc_fields(ms: u64) -> (u64, u64, u64, u64, u64, u64) {
    let secs = ms / 1000;
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    // civil_from_days（Howard Hinnant）
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y as u64, m as u64, d as u64, rem / 3600, rem % 3600 / 60, rem % 60)
}

pub fn stamp(ms: u64) -> String {
    let (y, mo, d, h, mi, s) = local_fields(ms);
    format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}")
}
/// 讀既有檔再寫回用：檔案不存在＝空字串；其他讀取錯誤（Windows 上剛換名的檔可能被防毒、索引暫時鎖住）
/// 短暫重試，仍失敗就回錯。**不能把「讀不到」當成「沒有」**：那樣會用只有新一筆的內容蓋掉整份，舊的記錄就丟了（#994）。
/// 用位元組讀再寬鬆轉字串：檔裡有一個壞字元也照樣讀得到，不會因此整份讀不進來
fn read_existing(path: &Path) -> Result<String, String> {
    let mut last = String::new();
    for i in 0..READ_RETRIES {
        match std::fs::read(path) {
            Ok(b) => return Ok(String::from_utf8_lossy(&b).into_owned()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
            Err(e) => last = e.to_string(),
        }
        if i + 1 < READ_RETRIES {
            std::thread::sleep(std::time::Duration::from_millis(READ_RETRY_MS));
        }
    }
    Err(format!("讀不到 {}：{last}", path.display()))
}
/// 讀不到時重試幾次、每次隔多久（只在出錯時才等）
const READ_RETRIES: u32 = 5;
const READ_RETRY_MS: u64 = 50;

pub(crate) fn stamp_compact(ms: u64) -> String {
    let (y, mo, d, h, mi, s) = local_fields(ms);
    format!("{y:04}{mo:02}{d:02}-{h:02}{mi:02}{s:02}")
}

/// 內文截到 4 KB（不切斷字元），並把「▌」開頭的行縮排一格
fn clip_body(body: &str) -> String {
    let body = body.replace("\r\n", "\n");
    let body = body.trim_end();
    let (cut, over) = if body.len() > MAX_BODY_BYTES {
        let mut n = MAX_BODY_BYTES;
        while !body.is_char_boundary(n) {
            n -= 1;
        }
        (&body[..n], true)
    } else {
        (body, false)
    };
    let mut out: Vec<String> = cut.lines().map(|l| if l.starts_with(MARK) { format!(" {l}") } else { l.to_string() }).collect();
    if over {
        out.push(TRUNC_MARK.to_string());
    }
    out.join("\n")
}

fn render(e: &Entry) -> String {
    let label = match e.dir {
        Dir::Received => "收到",
        Dir::Replied => "回覆",
        Dir::Direct => "自行回信",
        Dir::Op => "視窗管理",
    };
    let mut s = format!("{MARK} {} {label}｜{} → {}｜id={}\n", stamp(e.ts_ms), one_line(e.from), one_line(e.to), one_line(e.id));
    if !e.attachments.is_empty() {
        s.push_str(&format!("附件：{}\n", e.attachments.join("、")));
    }
    let b = clip_body(e.body);
    if !b.is_empty() {
        s.push_str(&b);
        s.push('\n');
    }
    s.push('\n');
    s
}

fn entry_stamp(entry: &str) -> &str {
    entry.strip_prefix(MARK).map(str::trim_start).and_then(|t| t.get(..19)).unwrap_or("")
}

fn split_entries(text: &str) -> Vec<&str> {
    let mut starts: Vec<usize> = vec![];
    let mut pos = 0;
    for line in text.split_inclusive('\n') {
        if line.starts_with(MARK) {
            starts.push(pos);
        }
        pos += line.len();
    }
    let mut out = vec![];
    for (i, s) in starts.iter().enumerate() {
        let end = starts.get(i + 1).copied().unwrap_or(text.len());
        out.push(&text[*s..end]);
    }
    out
}

impl CorrLog {
    pub fn new(dir: PathBuf) -> CorrLog {
        CorrLog { dir }
    }
    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    /// 附在轉交信最後的路徑行：指向這位夥伴的記錄檔
    pub fn path_line(&self, partner: &PartnerId) -> String {
        path_line_of(&pid_file_of(&self.dir, &partner.to_string()))
    }

    pub fn append(&self, partner: &PartnerId, shown: &str, e: &Entry) -> Result<(), String> {
        self.append_to(|| partner.clone(), shown, e)
    }

    pub fn append_to(&self, who: impl FnOnce() -> PartnerId, shown: &str, e: &Entry) -> Result<(), String> {
        let _g = files_lock();
        let id = who().to_string();
        let file = pid_file_of(&self.dir, &id);
        let existing = read_existing(&file)?;
        let (_, rest) = split_header(&existing);
        let mut text = rest.trim_start_matches(['\r', '\n']).to_string();
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&render(e));
        let text = self.rotate(&id, text, e.ts_ms)?;
        // 檔頭每次照目前名字重寫（視窗改名後續寫同一份，檔頭名字跟著更新）
        let text = format!("{}\n\n{text}", header_line(&id, shown));
        crate::settings::atomic::write(&file, text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| format!("存不了往來記錄 {}：{e}", file.display()))
    }

    pub fn rekey(&self, from: &PartnerId, to: &PartnerId, shown: &str, now_ms: u64) -> Result<bool, String> {
        if from == to {
            return Ok(false);
        }
        let _g = files_lock();
        let (old_id, new_id) = (from.to_string(), to.to_string());
        let (old_file, new_file) = (pid_file_of(&self.dir, &old_id), pid_file_of(&self.dir, &new_id));
        let taken = old_file.with_extension("md.moving");
        let mut moved = false;
        loop {
            let new = read_existing(&new_file)?;
            let mut old = read_existing(&taken)?;
            if old.is_empty() {
                old = read_existing(&old_file)?;
                if old.is_empty() {
                    return Ok(moved);
                }
                std::fs::rename(&old_file, &taken).map_err(|e| format!("old correspondence log {} is in use: {e}", old_file.display()))?;
            }
            let in_new = split_entries(split_header(&new).1);
            let not_yet = split_entries(split_header(&old).1).into_iter().filter(|e| !in_new.contains(e));
            let mut entries: Vec<String> = not_yet.chain(in_new.iter().copied()).map(|e| if e.ends_with('\n') { e.to_string() } else { format!("{e}\n") }).collect();
            entries.sort_by(|a, b| entry_stamp(a).cmp(entry_stamp(b)));
            let all = entries.concat();
            let save = |body: &str| {
                let text = format!("{}\n\n{body}", header_line(&new_id, shown));
                crate::settings::atomic::write(&new_file, text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| format!("correspondence log {} not saved: {e}", new_file.display()))
            };
            save(&all)?;
            std::fs::remove_file(&taken).or_else(|_| std::fs::write(&taken, "")).map_err(|e| format!("old correspondence log {} not removed: {e}", taken.display()))?;
            moved = true;
            let live = self.rotate(&new_id, all.clone(), now_ms)?;
            if live != all {
                save(&live)?;
            }
        }
    }

    fn rotate(&self, stem: &str, text: String, now_ms: u64) -> Result<String, String> {
        let entries = split_entries(&text);
        if text.len() <= MAX_FILE_BYTES && entries.len() <= MAX_ENTRIES {
            return Ok(text);
        }
        let mut keep_from = if entries.len() > MAX_ENTRIES { entries.len() - KEEP_ENTRIES } else { 0 };
        let mut size: usize = entries[keep_from..].iter().map(|s| s.len()).sum();
        while size > KEEP_FILE_BYTES && keep_from + 1 < entries.len() {
            size -= entries[keep_from].len();
            keep_from += 1;
        }
        if keep_from == 0 {
            return Ok(text);
        }
        let old: String = entries[..keep_from].concat();
        let live: String = entries[keep_from..].concat();
        let arch = self.dir.join("archive").join(format!("{}-{}.md", safe_name(stem), stamp_compact(now_ms)));
        let old = format!("{}{old}", read_existing(&arch)?);
        crate::settings::atomic::write(&arch, old.as_bytes(), crate::settings::atomic::STATE).map_err(|e| format!("存不了往來記錄封存 {}：{e}", arch.display()))?;
        Ok(live)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e<'a>(ts: u64, dir: Dir, id: &'a str, body: &'a str) -> Entry<'a> {
        Entry { ts_ms: ts, dir, from: "H/甲", to: "乙", id, body, attachments: &[] }
    }

    fn pid(n: u8) -> String {
        format!("p_{}", format!("{n:02x}").repeat(10))
    }

    fn who(n: u8) -> PartnerId {
        pid(n).parse().unwrap()
    }

    #[test]
    fn 前情_取往來記錄最後面一段_從完整一筆開始_沒記錄是空() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("handoff");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(history_tail(&dir, &who(2), 1000, None).unwrap(), "", "沒有檔");
        let c = CorrLog::new(dir.clone());
        for i in 0..30 {
            c.append(&who(2), "甲", &Entry { ts_ms: 1_000 * (i + 1), dir: Dir::Received, from: "乙", to: "甲", id: &format!("m{i}"), body: &format!("第{i}封的內容"), attachments: &[] }).unwrap();
        }
        let all = history_tail(&dir, &who(2), 1_000_000, None).unwrap();
        assert!(all.contains("第0封的內容") && all.contains("第29封的內容") && !all.contains("夥伴 ID"), "全部都在、檔頭不帶：{all}");
        let part = history_tail(&dir, &who(2), 300, None).unwrap();
        assert!(part.starts_with("（更早的記錄省略）\n▌"), "從完整一筆開始：{part}");
        assert!(part.contains("第29封的內容") && !part.contains("第0封的內容"));
        assert_eq!(history_tail(&dir, &who(3), 1000, None).unwrap(), "");
        let skipped = history_tail(&dir, &who(2), 1_000_000, Some("m29")).unwrap();
        assert!(!skipped.contains("第29封的內容") && skipped.contains("第28封的內容") && skipped.contains("第2封的內容"), "{skipped}");
        assert!(history_tail(&dir, &who(2), 1_000_000, Some("m2")).unwrap().contains("第29封的內容"));
    }

    #[test]
    fn 前情_照夥伴編號找_同名的舊檔和檔頭同名的別人都不拿() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().to_path_buf();
        let c = CorrLog::new(dir.clone());
        c.append(&who(1), "乙", &e(1, Dir::Received, "m1", "自己的信")).unwrap();
        c.append(&who(2), "甲", &e(2, Dir::Received, "m2", "別人的信")).unwrap();
        std::fs::write(file_of(&dir, "甲"), "▌ 舊\n舊版同名檔的信\n").unwrap();
        assert!(history_tail(&dir, &who(1), 1000, None).unwrap().contains("自己的信"));
        assert_eq!(history_tail(&dir, &who(3), 1000, None).unwrap(), "");
    }

    #[test]
    fn 檔名替換非法字元_和心跳檔一致() {
        assert_eq!(safe_name("a/b\\c:d*e?f\"g<h>i|j\u{1}k"), "a_b_c_d_e_f_g_h_i_j_k");
        assert_eq!(safe_name("x/y"), crate::heartbeat::heartbeat_file(Path::new("w"), "x/y").file_stem().unwrap().to_string_lossy());
        let t = tempfile::tempdir().unwrap();
        assert_eq!(file_of(t.path(), "家用/ASN").file_name().unwrap().to_string_lossy(), "家用_ASN.md");
    }

    #[test]
    fn 路徑行格式固定() {
        let l = path_line_of(&file_of(Path::new("/h"), "乙"));
        assert!(l.starts_with("你與收發室的往來記錄在："));
        assert!(l.ends_with("乙.md（接手前請先讀）"));
    }

    #[test]
    fn 追加一筆_含方向_時間_編號_附件_內文() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        let att = vec!["a.png".to_string(), "b.pdf".to_string()];
        c.append(&who(1), "乙", &Entry { ts_ms: 1_700_000_000_000, dir: Dir::Received, from: "H/甲", to: "乙", id: "id-1", body: "你好\n第二行", attachments: &att }).unwrap();
        c.append(&who(1), "乙", &e(1_700_000_060_000, Dir::Replied, "id-1", "好的")).unwrap();
        let s = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert!(s.contains("收到｜H/甲 → 乙｜id=id-1"));
        assert!(s.contains("附件：a.png、b.pdf"));
        assert!(s.contains("你好\n第二行"));
        assert!(s.contains("回覆｜H/甲 → 乙｜id=id-1"));
        assert_eq!(split_entries(&s).len(), 2);
        assert!(!std::fs::read_dir(c.dir()).unwrap().flatten().any(|f| f.file_name().to_string_lossy().ends_with(".tmp")));
    }

    #[test]
    fn 內文過長截斷並標示_不切斷中文() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().to_path_buf());
        c.append(&who(1), "乙", &e(1, Dir::Received, "i", &"字".repeat(5000))).unwrap();
        let s = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert!(s.contains(TRUNC_MARK));
        assert!(s.len() < MAX_BODY_BYTES + 400);
        let c2 = CorrLog::new(t.path().join("b"));
        c2.append(&who(1), "乙", &e(1, Dir::Received, "i", "短")).unwrap();
        assert!(!std::fs::read_to_string(pid_file_of(c2.dir(), &pid(1))).unwrap().contains(TRUNC_MARK));
    }

    #[test]
    fn 內文裡的標頭符號不會被當成新的一筆() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().to_path_buf());
        c.append(&who(1), "乙", &e(1, Dir::Received, "i", "▌ 假的標頭\n正文")).unwrap();
        let s = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert_eq!(split_entries(&s).len(), 1);
    }

    #[test]
    fn 讀既有檔_不存在是空的_其他讀不到回錯_不當成沒有_壞字元照樣讀得到() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(read_existing(&t.path().join("沒有這個.md")), Ok(String::new()));
        // 讀資料夾一定失敗、而且不是「不存在」：要回錯，呼叫端才不會拿空字串去蓋掉整份（#994）
        let err = read_existing(t.path()).unwrap_err();
        assert!(err.contains("讀不到"), "{err}");
        let bad = t.path().join("壞字元.md");
        std::fs::write(&bad, [b'a', 0xff, b'b']).unwrap();
        assert_eq!(read_existing(&bad).unwrap(), "a\u{fffd}b");
    }

    #[test]
    fn 守門_讀了再寫回的地方都走_read_existing_讀不到不能當成沒有() {
        let src = include_str!("corrlog.rs");
        let prod = &crate::settings::src_scan::prod_source(&src);
        assert_eq!(prod.matches("std::fs::read_to_string(").count(), 0);
        let calls = prod.matches("read_existing(").count() - prod.matches("fn read_existing(").count();
        assert!(calls >= 3, "read_existing 只被呼叫 {calls} 次");
    }

    #[test]
    fn 超過兩百筆輪替_舊的進_archive_活檔一次退到一百五十筆() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        for i in 0..205u32 {
            c.append(&who(1), "乙", &e(1_700_000_000_000, Dir::Received, &format!("id-{i:03}"), "x")).unwrap();
        }
        let live = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        let n = split_entries(&live).len();
        assert!(n <= MAX_ENTRIES && n >= KEEP_ENTRIES, "n={n}");
        assert!(live.contains("id=id-204") && !live.contains("id=id-000"));
        let arch: Vec<_> = std::fs::read_dir(c.dir().join("archive")).unwrap().flatten().collect();
        assert_eq!(arch.len(), 1);
        let name = arch[0].file_name().to_string_lossy().to_string();
        assert!(name.starts_with(&format!("{}-", pid(1))) && name.ends_with(".md"), "{name}");
        let a = std::fs::read_to_string(arch[0].path()).unwrap();
        assert!(a.contains("id=id-000"));
        // 封存＋活檔＝全部，沒有掉也沒有重複
        assert_eq!(split_entries(&a).len() + n, 205);
    }

    #[test]
    fn 輪替一次多搬一些_8734_滿兩百筆後不是每封一個封存檔() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        for i in 0..260u32 {
            c.append(&who(1), "乙", &e(1_700_000_000_000 + u64::from(i) * 1000, Dir::Received, &format!("id-{i:03}"), "x")).unwrap();
        }
        let arch: Vec<_> = std::fs::read_dir(c.dir().join("archive")).unwrap().flatten().collect();
        assert!(arch.len() <= 2, "封存檔 {} 個", arch.len());
        let live = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        let kept = split_entries(&live).len();
        assert!(kept <= MAX_ENTRIES, "活檔 {kept} 筆");
        let archived: usize = arch.iter().map(|f| split_entries(&std::fs::read_to_string(f.path()).unwrap()).len()).sum();
        assert_eq!(archived + kept, 260);
    }

    #[test]
    fn 超過_1mb_輪替() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().to_path_buf());
        let body = "字".repeat(1300);
        for i in 0..300u32 {
            c.append(&who(1), "乙", &e(1_700_000_000_000 + i as u64, Dir::Received, &format!("id-{i:03}"), &body)).unwrap();
        }
        let live = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert!(live.len() <= MAX_FILE_BYTES + 5000);
        assert!(live.contains("id=id-299"));
        assert!(c.dir().join("archive").exists());
    }

    #[test]
    fn 輪替一次多搬一些_8734_只超容量也退到四分之三() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        let text: String = (0..10u32).map(|i| format!("{MARK} id-{i}\n{}\n", "x".repeat(150_000))).collect();
        let live = c.rotate(&pid(1), text, 1_700_000_000_000).unwrap();
        assert_eq!(split_entries(&live).len(), 5);
        assert!(live.len() <= KEEP_FILE_BYTES, "活檔 {} bytes", live.len());
        let arch: Vec<_> = std::fs::read_dir(c.dir().join("archive")).unwrap().flatten().collect();
        assert_eq!(arch.len(), 1);
        assert_eq!(split_entries(&std::fs::read_to_string(arch[0].path()).unwrap()).len(), 5);
    }

    #[test]
    fn 夥伴_id_寫在檔頭行_檔名是夥伴_id_每次追加只留一行檔頭() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        c.append(&who(1), "乙", &e(1_700_000_000_000, Dir::Received, "id-1", "你好")).unwrap();
        c.append(&who(1), "乙", &e(1_700_000_001_000, Dir::Replied, "id-1", "好")).unwrap();
        let f = pid_file_of(c.dir(), &pid(1));
        assert_eq!(f.file_name().unwrap().to_string_lossy(), format!("{}.md", pid(1)));
        assert!(!file_of(c.dir(), "乙").exists(), "不寫視窗名檔");
        let s = std::fs::read_to_string(f).unwrap();
        assert!(s.starts_with(&format!("{HEADER_PREFIX}{}｜目前名字：乙\n\n{MARK} ", pid(1))), "{s}");
        assert_eq!(s.matches(HEADER_PREFIX).count(), 1);
        assert_eq!(split_entries(&s).len(), 2);
    }

    #[test]
    fn 視窗改名後續寫同一份_檔頭名字跟著更新_舊名檔不會冒出來() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        c.append(&who(1), "甲", &e(1, Dir::Received, "i1", "x")).unwrap();
        c.append(&who(1), "甲", &e(2, Dir::Replied, "i1", "y")).unwrap();
        assert_eq!(c.path_line(&who(1)), path_line_of(&pid_file_of(c.dir(), &pid(1))), "路徑行指向夥伴 ID 檔");
        c.append(&who(1), "乙", &e(3, Dir::Received, "i2", "z")).unwrap();
        let s = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert!(s.starts_with(&header_line(&pid(1), "乙")));
        assert_eq!(split_entries(&s).len(), 3);
        let md: Vec<_> = std::fs::read_dir(c.dir()).unwrap().flatten().filter(|f| f.path().extension().map_or(false, |x| x == "md")).collect();
        assert_eq!(md.len(), 1, "資料夾裡只有一份記錄");
    }

    #[test]
    fn 同名的兩位各有各的檔_以前的視窗名檔原封不動() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().to_path_buf());
        std::fs::write(file_of(c.dir(), "乙"), "舊內容").unwrap();
        c.append(&who(1), "乙", &e(1, Dir::Received, "i1", "x")).unwrap();
        c.append(&who(9), "乙", &e(2, Dir::Received, "i2", "y")).unwrap();
        let s1 = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        let s9 = std::fs::read_to_string(pid_file_of(c.dir(), &pid(9))).unwrap();
        assert!(s1.contains("id=i1") && !s1.contains("id=i2") && !s1.contains("舊內容"));
        assert!(s9.contains("id=i2") && !s9.contains("id=i1"));
        assert_eq!(std::fs::read_to_string(file_of(c.dir(), "乙")).unwrap(), "舊內容", "不併、不刪");
    }

    #[test]
    fn 輪替時檔頭不會被當雜訊丟掉_封存檔不帶檔頭() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        for i in 0..205u32 {
            c.append(&who(1), "乙", &e(1_700_000_000_000, Dir::Received, &format!("id-{i:03}"), "x")).unwrap();
        }
        let live = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert!(live.starts_with(&header_line(&pid(1), "乙")));
        assert_eq!(live.matches(HEADER_PREFIX).count(), 1);
        let arch: Vec<_> = std::fs::read_dir(c.dir().join("archive")).unwrap().flatten().collect();
        assert_eq!(arch.len(), 1);
        assert!(!std::fs::read_to_string(arch[0].path()).unwrap().contains(HEADER_PREFIX));
        assert_eq!(split_entries(&live).len() + split_entries(&std::fs::read_to_string(arch[0].path()).unwrap()).len(), 205);
    }

    #[test]
    fn 時間格式() {
        assert_eq!(utc_fields(1_700_000_000_000), (2023, 11, 14, 22, 13, 20));
        assert_eq!(stamp(1_700_000_000_000).len(), 19);
    }
}
