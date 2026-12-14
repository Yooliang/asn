//! 存檔時把檔案標記為網路下載（與瀏覽器下載相同，#2746），以及「檔案是不是已標記為網路下載」的判讀。
//! 標記放在 NTFS 備用資料流 `<完整路徑>:Zone.Identifier`，內容 `[ZoneTransfer]`＋`ZoneId=3`，純 ASCII、沒有 BOM、不帶網址。
//! 只走這個模組：寫（`write_mark`、存檔後的 `mark_after_save`）、讀（`has_mark`）、組備用資料流的路徑（`stream_path`）都在這裡。
//! - 純標準庫，不碰 tauri、不新增 `Command::new`，所以能在本機單獨編譯、跑單元測試。
//! - 只有 Windows 真的讀寫備用資料流；其他作業系統不寫，`has_mark` 一律 false（沒有標記可言，保守不放行）。
//! - 備用資料流的路徑是這裡自己組的、自己讀寫，**不經過** `saved_loc::open_rule`（那邊只收存檔路徑，路徑裡有冒號一律不放行）。
//! - 限度：標記只是讓 Office 這類程式依它自己的設定決定怎麼開（例如以受保護檢視開啟）。使用者設定的信任位置、群組原則可能讓它不依標記處理，
//!   這些 ASN 看不到，也不保證；檔案之後被編輯、另存，標記也可能消失（消失後 ASN 這邊就只給「開啟資料夾」）。
use std::path::{Path, PathBuf};

/// 標記的內容：與瀏覽器下載的檔案相同
#[cfg_attr(not(windows), allow(dead_code))]
pub const MARK_BODY: &str = "[ZoneTransfer]\r\nZoneId=3\r\n";

/// 備用資料流的名字（接在檔案完整路徑後面）
const STREAM_SUFFIX: &str = ":Zone.Identifier";

/// 判讀時最多讀幾個位元組：標記檔本來就很小，超過的只看前面完整的行
const READ_MAX: usize = 4096;

/// `<檔案完整路徑>:Zone.Identifier`。路徑要是完整路徑、而且是有效文字才組得出來，否則 None
#[cfg_attr(not(windows), allow(dead_code))]
pub fn stream_path(file: &Path) -> Option<PathBuf> {
    let s = file.to_str().filter(|_| file.is_absolute())?;
    Some(PathBuf::from(format!("{s}{STREAM_SUFFIX}")))
}

/// 把存好的檔標記為網路下載（Windows）：寫不進去（不是 NTFS 的磁碟、沒有權限…）回白話原因；其他作業系統什麼都不做、回 Ok。
/// 主檔要還在原位、是一般檔案才寫流，否則回 Err、完全不碰流：對不存在的主檔開備用資料流寫入，系統會憑空建出一個 0 位元組的主檔
pub fn write_mark(file: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::io::Write;
        use std::os::windows::fs::OpenOptionsExt;
        let stream = stream_path(file).ok_or("存檔位置不是完整的文字路徑")?;
        // 先把主檔開著（共用讀寫、不共用刪除與改名，並且不跟連結）：握著的這段時間別人刪不掉也改不了名，
        // 主檔不在就在這一步失敗，不會因為開備用資料流而憑空建出空的主檔
        const SHARE_READ_WRITE: u32 = 1 | 2;
        const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(SHARE_READ_WRITE)
            .custom_flags(OPEN_REPARSE_POINT)
            .open(file)
            .map_err(|e| format!("找不到存好的檔案：{e}"))?;
        let meta = held.metadata().map_err(|e| format!("讀不到存好的檔案資訊：{e}"))?;
        if !meta.file_type().is_file() {
            return Err("存好的位置不是一般檔案".into());
        }
        let mut out = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&stream)
            .map_err(|e| format!("寫不進去，這個位置可能不支援（例如不是 NTFS 磁碟）：{e}"))?;
        out.write_all(MARK_BODY.as_bytes()).map_err(|e| format!("標記寫到一半失敗：{e}"))
    }
    #[cfg(not(windows))]
    {
        let _ = file;
        Ok(())
    }
}

/// log 裡用來說「是哪一類檔」的字：只放副檔名，不放路徑與檔名（#2809）。
/// 路徑含使用者的家目錄名、檔名也可能是個人資訊，而本機 log 只遮 email；副檔名已夠看出是 Office、csv、zip 這幾類。
/// 只認 8 個字以內的英數副檔名（轉小寫），其他一律說不明，免得奇怪的字串原樣進 log
fn ext_label(file: &Path) -> String {
    let Some(ext) = file.extension() else { return "沒有副檔名".into() };
    match ext.to_str() {
        Some(e) if !e.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()) => format!(".{}", e.to_ascii_lowercase()),
        _ => "副檔名不明".into(),
    }
}

/// 存檔成功後呼叫：標記為網路下載。**永遠不會讓存檔失敗**——寫不進去只留一行 log，沒有回傳值可以往上傳。
/// log 只寫哪一類檔（副檔名）與失敗原因，不寫存好的檔的路徑（#2809）
pub fn mark_after_save(file: &Path, log: &dyn Fn(&str)) {
    if let Err(e) = write_mark(file) {
        log(&format!("[下載標記] 沒能把存好的檔標記為網路下載（存檔本身已經成功；Office、csv、zip 這幾種檔之後只能用「開啟資料夾」，不能直接開啟）：{}：{e}", ext_label(file)));
    }
}

/// 這個檔已標記為網路下載嗎：要讀得到 `<檔>:Zone.Identifier`，而且 `[ZoneTransfer]` 區段裡第一個 `ZoneId` 剛好是 3 或 4。
/// 只存在不夠（其他值都不算）；讀不到（沒有、沒權限、不是 NTFS、非 Windows）一律 false
pub fn has_mark(file: &Path) -> bool {
    read_stream(file).is_some_and(|bytes| zone_is_downloaded(&bytes))
}

/// 讀備用資料流最前面的 `READ_MAX + 1` 個位元組（多讀一個，才知道有沒有被截斷）
#[cfg(windows)]
fn read_stream(file: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut buf = Vec::new();
    std::fs::File::open(stream_path(file)?).ok()?.take(READ_MAX as u64 + 1).read_to_end(&mut buf).ok()?;
    Some(buf)
}

#[cfg(not(windows))]
fn read_stream(_file: &Path) -> Option<Vec<u8>> {
    None
}

/// 判讀標記內容（純函式），照 ASCII 一行一行讀：
/// - 開頭有 BOM（UTF-8、UTF-16）一律不認；
/// - 只看 `[ZoneTransfer]` 區段（區段名不分大小寫）裡的行，換成別的區段後再出現的 `ZoneId` 不算，區段外的也不算；
/// - 鍵名 `ZoneId` 不分大小寫，`=` 後面整段去頭尾空白，必須剛好是 `3` 或 `4`（`30`、`3x`、`+3`、`03`、空的都不算）；
/// - 第一個 `ZoneId` 行說了算；
/// - 內容超過 `READ_MAX` 時只看前面「完整的行」，被截斷的那一行不算（免得把 34 讀成 3）。
fn zone_is_downloaded(bytes: &[u8]) -> bool {
    if [&[0xEF, 0xBB, 0xBF][..], &[0xFF, 0xFE], &[0xFE, 0xFF]].iter().any(|bom| bytes.starts_with(bom)) {
        return false;
    }
    let mut data = bytes;
    if data.len() > READ_MAX {
        let Some(end) = data[..READ_MAX].iter().rposition(|b| *b == b'\n') else { return false };
        data = &data[..end];
    }
    let text = String::from_utf8_lossy(data);
    let mut in_zone = false;
    for line in text.lines().map(str::trim) {
        if line.len() >= 2 && line.starts_with('[') && line.ends_with(']') {
            in_zone = line[1..line.len() - 1].eq_ignore_ascii_case("ZoneTransfer");
        } else if in_zone {
            if let Some(value) = zone_id_of(line) {
                return matches!(value, "3" | "4");
            }
        }
    }
    false
}

/// 一行是 `ZoneId=值` 就回值（前後空白去掉）
fn zone_id_of(line: &str) -> Option<&str> {
    let (key, value) = line.split_once('=')?;
    key.trim().eq_ignore_ascii_case("ZoneId").then(|| value.trim())
}

#[cfg(test)]
#[path = "download_mark/tests.rs"]
mod tests;
