//! 往來記錄（issue #107）：橋每轉交一封信、每收到視窗的一則回覆，就追加到
//! `%USERPROFILE%\.asn\handoff\<檔名>.md`，同名的新 session 接手時可以先讀。檔案只在本機。
//! - 檔名（#153、#2479）：一律 `<夥伴代號>.md`，視窗改名、換 session 都續寫同一份。以前用視窗名當檔名的舊檔留在原地，不併、不刪。
//! - 每筆記錄以「▌」開頭的標頭行起頭；內文裡以「▌」開頭的行會被縮排一格，所以數筆數不會被內文騙。
//! - 單筆內文超過 4 KB 截斷並加「（以下省略）」。
//! - 檔案超過 1 MB 或 200 筆：舊的搬到 `archive/<視窗名>-<yyyymmdd-HHMMSS>.md`，活檔只留最近的（最多 200 筆、不超過 1 MB）。
//! - 寫檔用 write_atomic；行程內用一把互斥鎖串起來（一台電腦只有一個橋）。
use crate::partner::id::PartnerId;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

pub const MAX_BODY_BYTES: usize = 4096;
pub const MAX_ENTRIES: usize = 200;
pub const MAX_FILE_BYTES: usize = 1024 * 1024;
pub const TRUNC_MARK: &str = "（以下省略）";
const MARK: char = '▌';
/// 檔頭行（#109）：記這份記錄是哪位夥伴、目前叫什麼
pub const HEADER_PREFIX: &str = "# 夥伴 ID：";

/// 寫進標頭的名字、代號整理成單行：換行與其他控制字元（含 U+2028／U+2029）換成空白，頭尾空白去掉。
/// 內文的行首記號靠縮排處理（見 `clip_body`），標頭沒有內文那一套，所以名字一律先走這裡
pub fn one_line(s: &str) -> String {
    s.chars().map(|c| if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') { ' ' } else { c }).collect::<String>().trim().to_string()
}

/// 檔頭行內容：`# 夥伴 ID：p_xxx｜目前名字：甲`
pub fn header_line(partner_id: &str, name: &str) -> String {
    format!("{HEADER_PREFIX}{}｜目前名字：{}", one_line(partner_id), one_line(name))
}

/// 切出檔頭行（有的話）與其餘內容
fn split_header(text: &str) -> (Option<&str>, &str) {
    if !text.starts_with(HEADER_PREFIX) {
        return (None, text);
    }
    match text.find('\n') {
        Some(i) => (Some(text[..i].trim_end_matches('\r')), &text[i + 1..]),
        None => (Some(text.trim_end_matches('\r')), ""),
    }
}

/// `%USERPROFILE%\.asn\handoff`（沿用身分模組的家目錄，測試用同一個覆蓋方式）
pub fn default_dir() -> PathBuf {
    crate::identity::home_dir().join(".asn").join("handoff")
}

/// 視窗名 → 檔名：和心跳檔同一套非法字元替換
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

/// 換班接手／換新對話時帶給新對話的前情：這個視窗名底下往來記錄最後面的 `max_chars` 字（從完整的一筆開始切）。
/// 先找視窗名的檔；沒有就找檔頭「目前名字」等於它的檔（改名後以夥伴 ID 為檔名的），取最近改過的。沒有記錄回空字串；不改任何檔。
/// `skip_id` 有值就濾掉標頭 id 等於它的那幾筆（自動換新對話時，觸發的那封信已記在檔裡，新對話還會再收到一次，不重複帶）
pub fn history_tail(dir: &Path, name: &str, max_chars: usize, skip_id: Option<&str>) -> String {
    let direct = file_of(dir, name);
    let file = if direct.is_file() {
        Some(direct)
    } else {
        let want = format!("目前名字：{}", one_line(name)); // 檔頭寫入時名字已整理成單行，比對也要走同一個整理
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "md"))
            .filter(|p| {
                use std::io::Read;
                let mut buf = [0u8; 512];
                let n = std::fs::File::open(p).and_then(|mut f| f.read(&mut buf)).unwrap_or(0);
                String::from_utf8_lossy(&buf[..n]).lines().next().is_some_and(|l| l.starts_with(HEADER_PREFIX) && l.trim_end().ends_with(&want))
            })
            .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
    };
    let Some(file) = file else { return String::new() };
    let text = std::fs::read_to_string(&file).unwrap_or_default();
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
        return body.to_string();
    }
    let cut: String = body.chars().skip(total - max_chars).collect();
    // 從下一筆的開頭接起，不從半筆開始
    let tail = match cut.find(&format!("\n{MARK}")) {
        Some(i) => &cut[i + 1..],
        None => cut.as_str(),
    };
    format!("（更早的記錄省略）\n{tail}")
}

/// 附在每封轉交信最後的那一行（格式固定）；`file` 是實際要寫的檔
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

#[derive(Default)]
struct Moves {
    to: HashMap<(PathBuf, PartnerId), PartnerId>,
    owed: Vec<(PathBuf, PartnerId)>,
}

impl Moves {
    fn now_at(&self, dir: &Path, id: &PartnerId) -> PartnerId {
        let mut at = id;
        while let Some(next) = self.to.get(&(dir.to_path_buf(), at.clone())) {
            at = next;
        }
        at.clone()
    }
}

static MOVES: LazyLock<Mutex<Moves>> = LazyLock::new(Default::default);

const MOVED: &str = "這份往來記錄搬到：";

fn write_live(file: &Path, text: &str) -> Result<(), String> {
    crate::settings::atomic::write(file, text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| format!("存不了往來記錄 {}：{e}", file.display()))
}

fn moves() -> std::sync::MutexGuard<'static, Moves> {
    MOVES.lock().unwrap_or_else(|p| p.into_inner())
}

/// 本地時間 (年,月,日,時,分,秒)。Windows 用系統時區；其他平台退回 UTC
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

/// 把整份文字切成一筆一筆（第一個標頭之前的雜訊丟掉）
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
    pub fn rekey(&self, from: &PartnerId, to: &PartnerId, now_ms: u64) -> Result<(), String> {
        if from == to {
            return Ok(());
        }
        let mut g = moves();
        g.to.remove(&(self.dir.clone(), to.clone()));
        g.to.insert((self.dir.clone(), from.clone()), to.clone());
        g.owed.push((self.dir.clone(), from.clone()));
        self.settle(&mut g, to, now_ms)
    }

    fn settle(&self, g: &mut Moves, id: &PartnerId, now_ms: u64) -> Result<(), String> {
        let mine: Vec<PartnerId> = g.owed.iter().filter(|(dir, from)| *dir == self.dir && g.now_at(dir, from) == *id).map(|(_, from)| from.clone()).collect();
        for from in mine {
            self.merge(&from, id, now_ms)?;
            g.owed.retain(|(dir, x)| *dir != self.dir || *x != from);
        }
        Ok(())
    }

    fn merge(&self, from: &PartnerId, to: &PartnerId, now_ms: u64) -> Result<(), String> {
        let (old, new) = (pid_file_of(&self.dir, &from.to_string()), pid_file_of(&self.dir, &to.to_string()));
        let (before, after) = (read_existing(&old)?, read_existing(&new)?);
        let ((old_head, a), (new_head, b)) = (split_header(&before), split_header(&after));
        let mut entries = split_entries(a);
        if entries.is_empty() {
            return Ok(());
        }
        entries.extend(split_entries(b));
        entries.sort_by_key(|e| e.chars().skip(1).take(20).collect::<String>());
        let shown = old_head.or(new_head).and_then(|h| h.split_once("｜目前名字：")).map_or("", |(_, name)| name);
        let text = self.rotate(&to.to_string(), entries.iter().map(|e| format!("{}\n\n", e.trim_end())).collect(), now_ms)?;
        write_live(&new, &format!("{}\n\n{text}", header_line(&to.to_string(), shown)))?;
        write_live(&old, &format!("{MOVED}{}（接手前請先讀）\n", new.display()))
    }

    pub fn path_line(&self, partner: &PartnerId) -> String {
        path_line_of(&pid_file_of(&self.dir, &partner.to_string()))
    }

    /// 追加一筆到這位夥伴的記錄；`shown` 是寫進檔頭的目前名字。失敗回錯誤字串（呼叫端只記 log，不擋轉交）
    pub fn append(&self, partner: &PartnerId, shown: &str, e: &Entry) -> Result<(), String> {
        let mut g = moves();
        let partner = g.now_at(&self.dir, partner);
        let owed = self.settle(&mut g, &partner, e.ts_ms);
        let id = partner.to_string();
        let file = pid_file_of(&self.dir, &id);
        let existing = read_existing(&file)?;
        // 檔頭行先拆開：輪替只認記錄，不能把檔頭當雜訊丟掉
        let (_, rest) = split_header(&existing);
        let mut text = if rest.starts_with(MOVED) { String::new() } else { rest.trim_start_matches(['\r', '\n']).to_string() };
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&render(e));
        let text = self.rotate(&id, text, e.ts_ms)?;
        // 檔頭每次照目前名字重寫（視窗改名後續寫同一份，檔頭名字跟著更新）
        let text = format!("{}\n\n{text}", header_line(&id, shown));
        write_live(&file, &text)?;
        owed
    }

    /// 超過 1 MB 或 200 筆：舊的整段先寫進 archive，活檔只留最近的
    fn rotate(&self, stem: &str, text: String, now_ms: u64) -> Result<String, String> {
        let entries = split_entries(&text);
        if text.len() <= MAX_FILE_BYTES && entries.len() <= MAX_ENTRIES {
            return Ok(text);
        }
        let mut keep_from = entries.len().saturating_sub(MAX_ENTRIES);
        let mut size: usize = entries[keep_from..].iter().map(|s| s.len()).sum();
        while size > MAX_FILE_BYTES && keep_from + 1 < entries.len() {
            size -= entries[keep_from].len();
            keep_from += 1;
        }
        if keep_from == 0 {
            return Ok(text);
        }
        let old: String = entries[..keep_from].concat();
        let live: String = entries[keep_from..].concat();
        // 同一秒內再次輪替就接在同一個封存檔後面（不另開檔）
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
    fn 前情_取往來記錄最後面一段_從完整一筆開始_沒記錄是空_找得到改名後的檔() {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path().join("handoff");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(history_tail(&dir, "甲", 1000, None), "", "沒有檔");
        let c = CorrLog::new(dir.clone());
        for i in 0..30 {
            c.append(&who(2), "甲", &Entry { ts_ms: 1_000 * (i + 1), dir: Dir::Received, from: "乙", to: "甲", id: &format!("m{i}"), body: &format!("第{i}封的內容"), attachments: &[] }).unwrap();
        }
        let all = history_tail(&dir, "甲", 1_000_000, None);
        assert!(all.contains("第0封的內容") && all.contains("第29封的內容") && !all.contains("夥伴 ID"), "全部都在、檔頭不帶：{all}");
        let part = history_tail(&dir, "甲", 300, None);
        assert!(part.starts_with("（更早的記錄省略）\n▌"), "從完整一筆開始：{part}");
        assert!(part.contains("第29封的內容") && !part.contains("第0封的內容"));
        // 檔名是夥伴 ID（改名後）：用檔頭的目前名字找
        std::fs::write(dir.join("p_0123456789abcdef012345.md"), format!("{}\n\n▌ x\n改名後的記錄\n", header_line("p_0123456789abcdef012345", "丙"))).unwrap();
        assert!(history_tail(&dir, "丙", 1000, None).contains("改名後的記錄"));
        assert_eq!(history_tail(&dir, "丁", 1000, None), "");
        // 濾掉觸發那封信（同 id）：只拿掉那一筆，其他都在；id 要整段相符（m2 不誤濾 m29）
        let skipped = history_tail(&dir, "甲", 1_000_000, Some("m29"));
        assert!(!skipped.contains("第29封的內容") && skipped.contains("第28封的內容") && skipped.contains("第2封的內容"), "{skipped}");
        assert!(history_tail(&dir, "甲", 1_000_000, Some("m2")).contains("第29封的內容"));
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
        // 只有唯讀的 history_tail 可以直接 read_to_string：讀不到頂多少一段前情，不會寫回去蓋掉檔案（#994）
        let src = include_str!("corrlog.rs");
        let prod = &crate::settings::src_scan::prod_source(&src);
        let direct: Vec<&str> = prod.lines().filter(|l| l.contains("std::fs::read_to_string(")).collect();
        assert_eq!(direct.len(), 1, "{direct:?}");
        assert!(direct[0].contains("let text = std::fs::read_to_string(&file).unwrap_or_default();"), "{direct:?}");
        let tail = prod.split("pub fn history_tail(").nth(1).unwrap();
        assert!(tail.find("std::fs::read_to_string(&file)") < tail.find("\npub fn "), "唯一那處要在 history_tail 裡");
        // 活檔與封存檔：兩處都經過 read_existing（不算定義那一行）
        let calls = prod.matches("read_existing(").count() - prod.matches("fn read_existing(").count();
        assert!(calls >= 2, "read_existing 只被呼叫 {calls} 次");
    }

    #[test]
    fn 超過兩百筆輪替_舊的進_archive_活檔留最近兩百筆() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().join("handoff"));
        for i in 0..205u32 {
            c.append(&who(1), "乙", &e(1_700_000_000_000, Dir::Received, &format!("id-{i:03}"), "x")).unwrap();
        }
        let live = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        let n = split_entries(&live).len();
        assert!(n <= MAX_ENTRIES && n >= MAX_ENTRIES - 5, "n={n}");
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
    fn 超過_1mb_輪替() {
        let t = tempfile::tempdir().unwrap();
        let c = CorrLog::new(t.path().to_path_buf());
        let body = "字".repeat(1300); // 約 3.9 KB／筆
        for i in 0..300u32 {
            c.append(&who(1), "乙", &e(1_700_000_000_000 + i as u64, Dir::Received, &format!("id-{i:03}"), &body)).unwrap();
        }
        let live = std::fs::read_to_string(pid_file_of(c.dir(), &pid(1))).unwrap();
        assert!(live.len() <= MAX_FILE_BYTES + 5000);
        assert!(live.contains("id=id-299"));
        assert!(c.dir().join("archive").exists());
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
