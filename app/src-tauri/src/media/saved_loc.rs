//! 附件存檔位置表（#2746）：每個附件存檔成功後記一筆「附件編號 → 存到哪」，畫面據此決定顯示「開啟資料夾」還是原本的下載鈕。
//! 記錄、修剪、查檔案在不在、取要開的資料夾與檔案（放行清單 `openable`）都只走這個模組；命令層（lib/relay_ui_cmds.rs、android/android.rs）只負責接線。
//! - 純邏輯：只用標準庫與 serde，不碰 tauri，所以能在本機單獨編譯、跑單元測試。
//! - 表放在 `saved-locations.json`：電腦＝機器資料夾（machine-<節點>），手機＝App 資料夾（data_dir）；寫入走 settings::atomic::write。
//! - 上限 1000 筆、90 天（以存檔時間計），只在加入新筆時修剪。**檔案不見了絕不刪筆**：那是「已被移動」，使用者可能之後搬回來。
//! - 讀不到或壞掉：當空表繼續，原文交給呼叫端傳進來的 log（不靜默吞掉）。
//! - 全部用「回傳新值」的寫法，不改傳進來的表。
//! - 電腦存的是完整路徑（只拿來查在不在、開上一層資料夾）；手機只存顯示用文字，絕不拿來開任何東西。
//! - 手機另外記外殼匯出時拿到的「項目位址」（`uri`，系統下載清單裡那個項目的位址）：只原樣交還給畫面，由畫面請外殼查「這個項目還在不在」；
//!   Rust 端**絕不拿它開任何東西、也不自己查**。位址的格式檢查只有 `is_download_uri` 這一份（外殼那邊 `ExportedItem.isItemUri` 是另一份，兩邊寫同一條）。
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 表的筆數上限
pub const MAX_ENTRIES: usize = 1000;
/// 保留秒數（90 天，以存檔時間計）
pub const KEEP_SECS: i64 = 90 * 86_400;
/// 查「檔案在不在」每批最多幾筆（一批一條背景執行緒）
pub const BATCH: usize = 50;
/// 查「檔案在不在」整個查詢的總時限；沒在時限內回來的一律「不確定」
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(2);
/// 手機顯示用文字的長度上限（字數）
pub const LABEL_MAX_CHARS: usize = 120;
const ID_MAX_LEN: usize = 64;

const BAD_ID: &str = "附件編號格式不對";
const GONE: &str = "找不到這個檔案，可能已被移動或刪除";
const NEVER_SAVED: &str = "還沒有存過這個檔案";
const UNSURE: &str = "暫時查不到這個檔案，請稍後再試";
const NO_OPEN: &str = "這種檔案不能直接開啟，請改按「開啟資料夾」";

/// 一筆記錄。電腦：`path`＝存檔的完整路徑；手機：`label`＝只給人看的字串、`uri`＝外殼匯出時拿到的項目位址（沒有＝舊記錄或外殼沒給）。
/// `at`＝存檔時間（unix 秒）
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    #[serde(default)]
    pub at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Table {
    #[serde(default)]
    pub entries: Vec<Entry>,
}

/// 這個附件存過的檔現在還在不在：在原位、已被移動（或刪掉）、查不準
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Here,
    Moved,
    Unknown,
}

/// 給畫面的一列：附件編號與狀態。只有「有記錄」的附件會出現。
/// `can_open`＝可以直接開檔案（只有檔案還在原位、而且副檔名在放行清單才是 true；手機一律 false）。
/// `uri`＝只有手機、而且那筆記錄有項目位址才有；電腦永遠是 None、序列化時整個欄位省略（電腦版回應的形狀不變）。
/// 它只是原樣交還給手機的畫面，由畫面請外殼查那個項目還在不在；Rust 端不拿它開任何東西
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SavedState {
    pub id: String,
    pub state: State,
    pub can_open: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
}

/// 安全放行清單：新增或放寬任何副檔名前要先過審（一審、二審）。
/// Office（docx、xlsx、pptx）、csv、zip 先不在清單內，之後再議（另有評估中）。
pub const OPENABLE_EXTS: &[&str] = &["webp", "png", "jpg", "jpeg", "gif", "bmp", "pdf", "txt", "md", "json", "log"];

/// 路徑除了開頭的磁碟機代號（如 `C:`）以外還有冒號：NTFS 備用資料流（`a.pdf:x.exe`、`a.pdf::$DATA`）會把「看起來是放行的檔名」接到別的東西上
fn has_stray_colon(s: &str) -> bool {
    let rest = match s.as_bytes() {
        [d, b':', ..] if d.is_ascii_alphabetic() => &s[2..],
        _ => s,
    };
    rest.contains(':')
}

/// 檔名的副檔名（小寫）：先去掉結尾的點與空白（Windows 會自動吃掉，`a.exe.` 就是 exe）、只看最後一段（`a.pdf.exe` 是 exe）；
/// 沒有副檔名、或只有「.」開頭的隱藏檔（`.pdf`）回 None
fn final_ext(leaf: &str) -> Option<String> {
    let (stem, ext) = leaf.trim_end_matches(['.', ' ']).rsplit_once('.')?;
    (!stem.is_empty()).then(|| ext.to_ascii_lowercase())
}

/// 這個存檔路徑可不可以「直接開啟檔案」：用放行清單（不是封鎖清單，清單外一律只能開資料夾）。
/// 要同時成立：完整路徑、不是資料夾寫法（結尾斜線）、除磁碟機代號外沒有冒號、檔名最後一段的副檔名（不分大小寫）在 `OPENABLE_EXTS`。
/// 比對的是**存檔路徑**的檔名（使用者可能在另存對話框改過名字），不是附件原名
pub fn openable(path: &Path) -> bool {
    let Some(s) = path.to_str() else { return false };
    if !path.is_absolute() || has_stray_colon(s) || s.ends_with(['/', '\\']) {
        return false;
    }
    path.file_name().and_then(|n| n.to_str()).and_then(final_ext).is_some_and(|e| OPENABLE_EXTS.contains(&e.as_str()))
}

/// 正式的「是不是原位的一般檔案」：不跟連結（`symlink_metadata`），所以連結、資料夾都不算
pub fn is_regular_file(p: &Path) -> bool {
    // 讀不到（沒有、沒權限）一律當「不是」：呼叫端回「找不到這個檔案」、不去開它，所以不用另外分辨原因
    std::fs::symlink_metadata(p).map(|m| m.file_type().is_file()).unwrap_or(false)
}

/// 判斷檔案在不在的函式（正式用 `Path::exists`；測試換成會卡住的假的）
pub type Exists = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

#[derive(Debug)]
pub enum ReadError {
    /// 讀得到、內容壞了
    Corrupt(String),
    /// 讀不了（權限、被占住…）：和「壞掉」不同，不能拿空表去蓋掉既有的記錄
    Unreadable(String),
}

impl ReadError {
    fn describe(&self, file: &Path) -> String {
        match self {
            ReadError::Corrupt(e) => format!("[存檔位置] 記錄檔內容讀不懂，當作空的繼續（{}）：{e}", file.display()),
            ReadError::Unreadable(e) => format!("[存檔位置] 讀不到記錄檔（{}）：{e}", file.display()),
        }
    }
}

/// 現在的 unix 秒
pub fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 記錄檔的位置：放在傳進來的資料夾底下。資料夾是空路徑（沒有節點）就回 None，不能退成「目前資料夾」
pub fn table_path(dir: &Path) -> Option<PathBuf> {
    (!dir.as_os_str().is_empty()).then(|| dir.join("saved-locations.json"))
}

/// 附件編號統一成小寫；空的、太長、含字母數字與「-」以外的字元回 None
pub fn norm_id(id: &str) -> Option<String> {
    let t = id.trim().to_ascii_lowercase();
    (!t.is_empty() && t.len() <= ID_MAX_LEN && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).then_some(t)
}

fn is_format_char(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

/// 顯示用文字的清理：去掉控制字元與看不見的排版字元（含換行）、頭尾空白，依字數截斷
pub fn clean_label(s: &str) -> String {
    let kept: String = s.chars().filter(|c| !c.is_control() && !is_format_char(*c)).collect();
    kept.trim().chars().take(LABEL_MAX_CHARS).collect::<String>().trim_end().to_string()
}

/// 外殼匯出到系統「下載」清單的項目位址的開頭（Android 的 MediaStore；後面接項目編號）
pub const DOWNLOAD_URI_PREFIX: &str = "content://media/external/downloads/";
/// 項目編號的位數上限（64 位整數最多 19 位，留一位餘裕）
const URI_DIGITS_MAX: usize = 20;

/// 項目位址的格式檢查，**只此一份**（Rust 這邊；外殼那邊 `ExportedItem.isItemUri` 是另一份，兩邊都要和這條一樣）：
/// `^content://media/external/downloads/[0-9]{1,20}$`——開頭固定、後面只有 1 到 20 個阿拉伯數字，
/// 不收空白、換行、路徑（`..`、`/`）、查詢字串、別的 authority（`content://other/...`）。
/// 寫進記錄之前一定先過這一關；不合格的當作沒有位址（`Entry::with_label` 會丟掉）
pub fn is_download_uri(s: &str) -> bool {
    s.strip_prefix(DOWNLOAD_URI_PREFIX).is_some_and(|rest| (1..=URI_DIGITS_MAX).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_digit()))
}

impl Entry {
    /// 電腦：存到某個完整路徑。路徑要是完整路徑、而且是有效文字；編號先正規化
    pub fn at_path(id: &str, path: &Path, at: i64) -> Result<Entry, String> {
        let id = norm_id(id).ok_or(BAD_ID)?;
        if !path.is_absolute() {
            return Err("存檔位置不是完整路徑".into());
        }
        let p = path.to_str().ok_or("存檔位置不是有效的文字")?;
        Ok(Entry { id, path: Some(p.to_string()), label: None, uri: None, at })
    }

    /// 手機：記顯示用文字（清理後不能是空的）與外殼給的項目位址（可以沒有；格式不合格的丟掉、當作沒有，不讓存檔失敗）
    pub fn with_label(id: &str, label: &str, uri: Option<&str>, at: i64) -> Result<Entry, String> {
        let id = norm_id(id).ok_or(BAD_ID)?;
        let label = clean_label(label);
        if label.is_empty() {
            return Err("沒有可記錄的存檔位置".into());
        }
        let uri = uri.filter(|u| is_download_uri(u)).map(str::to_string);
        Ok(Entry { id, path: None, label: Some(label), uri, at })
    }
}

/// 修剪：先去掉超過 90 天的，再超過 1000 筆就去最舊的（同一秒的，先加入的算比較舊）
pub fn prune(entries: Vec<Entry>, now: i64) -> Vec<Entry> {
    let fresh: Vec<Entry> = entries.into_iter().filter(|e| now.saturating_sub(e.at) <= KEEP_SECS).collect();
    if fresh.len() <= MAX_ENTRIES {
        return fresh;
    }
    let mut order: Vec<usize> = (0..fresh.len()).collect();
    order.sort_by_key(|&i| (fresh[i].at, i));
    let drop: HashSet<usize> = order.into_iter().take(fresh.len() - MAX_ENTRIES).collect();
    fresh.into_iter().enumerate().filter(|(i, _)| !drop.contains(i)).map(|(_, e)| e).collect()
}

/// 記一筆：同一個附件編號再存就覆蓋（路徑與時間換新、排到最後），然後修剪。回傳新表，原表不動
pub fn upsert(table: &Table, entry: Entry, now: i64) -> Table {
    let mut entries: Vec<Entry> = table.entries.iter().filter(|e| e.id != entry.id).cloned().collect();
    entries.push(entry);
    Table { entries: prune(entries, now) }
}

/// 照附件編號（已正規化）找一筆
pub fn find<'a>(table: &'a Table, id: &str) -> Option<&'a Entry> {
    table.entries.iter().find(|e| e.id == id)
}

/// 讀表：沒有檔＝空表；讀不了與壞掉分開回
pub fn read_table(file: &Path) -> Result<Table, ReadError> {
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Table::default()),
        Err(e) => return Err(ReadError::Unreadable(e.to_string())),
    };
    serde_json::from_str(&text).map_err(|e| ReadError::Corrupt(e.to_string()))
}

fn load_or_empty(file: &Path, log: &dyn Fn(&str)) -> Table {
    read_table(file).unwrap_or_else(|e| {
        log(&e.describe(file));
        Table::default()
    })
}

/// 讀、改、寫排隊做（整個行程一把鎖）：兩個視窗同時存檔，不會互相蓋掉對方剛記的那筆
static LOCK: Mutex<()> = Mutex::new(());

/// 寫之前的底表：壞掉的檔原文寫 log、從空表重新開始；**讀不了**的檔不能當空表（寫回去會蓋掉既有的記錄），回錯
fn base_for_write(read: Result<Table, ReadError>, file: &Path, log: &dyn Fn(&str)) -> Result<Table, String> {
    match read {
        Ok(t) => Ok(t),
        Err(e @ ReadError::Corrupt(_)) => {
            log(&e.describe(file));
            Ok(Table::default())
        }
        Err(e) => Err(e.describe(file)),
    }
}

/// 記一筆並寫回檔案（規則見 `base_for_write`）。回的錯是給 log 看的原文；
/// 存檔本身已經成功，呼叫端不能因為記錄失敗而讓存檔失敗
pub fn record(file: &Path, entry: Entry, now: i64, log: &dyn Fn(&str)) -> Result<(), String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let table = base_for_write(read_table(file), file, log)?;
    let bytes = serde_json::to_vec(&upsert(&table, entry, now)).map_err(|e| format!("[存檔位置] 記錄轉不成文字：{e}"))?;
    crate::settings::atomic::write(file, &bytes, crate::settings::atomic::STATE).map_err(|e| format!("[存檔位置] 寫不進記錄檔（{}）：{e}", file.display()))
}

/// 電腦：附件存到了 `path`
pub fn record_path(file: &Path, id: &str, path: &Path, now: i64, log: &dyn Fn(&str)) -> Result<(), String> {
    let entry = Entry::at_path(id, path, now).map_err(|e| format!("[存檔位置] 這筆不記：{e}"))?;
    record(file, entry, now, log)
}

/// 手機：附件存好並匯出了，位置的顯示用文字是 `label`、外殼給的項目位址是 `uri`（可以沒有）。
/// 位址格式不合格就當作沒有（寫一行 log、只留前 80 個字，不讓存檔失敗）：那一筆之後查詢時當作「在」，和舊記錄一樣
pub fn record_label(file: &Path, id: &str, label: &str, uri: Option<&str>, now: i64, log: &dyn Fn(&str)) -> Result<(), String> {
    let entry = Entry::with_label(id, label, uri, now).map_err(|e| format!("[存檔位置] 這筆不記：{e}"))?;
    if let (Some(raw), None) = (uri, entry.uri.as_ref()) {
        log(&format!("[存檔位置] 外殼給的項目位址格式不對，這筆當作沒有位址（{} 個字）：{:?}", raw.chars().count(), raw.chars().take(80).collect::<String>()));
    }
    record(file, entry, now, log)
}

fn default_exists() -> Exists {
    Arc::new(|p: &Path| p.exists())
}

/// 開一條背景執行緒，照順序查這一批的每個路徑，查完一個就把結果送回來（卡在後面的不會害前面的回不來）
fn spawn_batch(jobs: Vec<(usize, PathBuf)>, exists: &Exists, tx: &mpsc::Sender<(usize, bool)>) -> std::io::Result<()> {
    let (exists, tx) = (Arc::clone(exists), tx.clone());
    std::thread::Builder::new()
        .name("saved-loc-check".into())
        .spawn(move || {
            for (i, p) in jobs {
                if tx.send((i, exists(p.as_path()))).is_err() {
                    break;
                }
            }
        })
        .map(|_| ())
}

/// 查每一筆的檔案在不在：每批最多 50 筆、一批一條背景執行緒（網路磁碟可能卡住，呼叫的人不能被卡）；
/// 整個查詢共用一個時限，沒在時限內回來的（包含卡在卡住的那筆後面的）一律「不確定」。沒有路徑的記錄也是「不確定」。
/// 回傳與傳入同樣的順序
pub fn check_exists_with(entries: &[Entry], exists: Exists, timeout: Duration, log: &dyn Fn(&str)) -> Vec<SavedState> {
    let deadline = Instant::now() + timeout;
    let (tx, rx) = mpsc::channel::<(usize, bool)>();
    let mut want = 0;
    for (b, batch) in entries.chunks(BATCH).enumerate() {
        let jobs: Vec<(usize, PathBuf)> = batch.iter().enumerate().filter_map(|(k, e)| e.path.as_deref().map(|p| (b * BATCH + k, PathBuf::from(p)))).collect();
        let n = jobs.len();
        if n == 0 {
            continue;
        }
        match spawn_batch(jobs, &exists, &tx) {
            Ok(()) => want += n,
            Err(e) => log(&format!("[存檔位置] 開不了背景查詢，這 {n} 筆先當作不確定：{e}")),
        }
    }
    drop(tx);
    let mut found: Vec<Option<bool>> = vec![None; entries.len()];
    let mut got = 0;
    while got < want {
        match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok((i, yes)) => {
                found[i] = Some(yes);
                got += 1;
            }
            Err(_) => break,
        }
    }
    if got < want {
        log(&format!("[存檔位置] 有 {} 筆在 {} 毫秒內沒查出檔案在不在，先當作不確定", want - got, timeout.as_millis()));
    }
    let state_of = |f: Option<bool>| match f {
        Some(true) => State::Here,
        Some(false) => State::Moved,
        None => State::Unknown,
    };
    entries
        .iter()
        .zip(found)
        .map(|(e, f)| {
            let state = state_of(f);
            SavedState { id: e.id.clone(), state, can_open: can_open(e, state), uri: None }
        })
        .collect()
}

/// 這筆現在可以直接開檔案：檔案還在原位、而且存的路徑是放行的副檔名（查不準、搬走、沒有路徑的都不行）
fn can_open(entry: &Entry, state: State) -> bool {
    state == State::Here && entry.path.as_deref().is_some_and(|p| openable(Path::new(p)))
}

/// 正式的檢查：`Path::exists`、2 秒總時限
pub fn check_exists(entries: &[Entry], log: &dyn Fn(&str)) -> Vec<SavedState> {
    check_exists_with(entries, default_exists(), CHECK_TIMEOUT, log)
}

/// 傳進來的附件編號裡「有記錄」的那些記錄：照傳入順序、重複與大小寫只算一次、沒記錄的不出現
fn select(table: &Table, ids: &[String]) -> Vec<Entry> {
    let mut seen = HashSet::new();
    ids.iter().filter_map(|raw| norm_id(raw)).filter(|id| seen.insert(id.clone())).filter_map(|id| find(table, &id).cloned()).collect()
}

/// 電腦：這些附件存過的檔現在還在不在。沒記錄的（從沒存過）不出現
pub fn saved_states(file: &Path, ids: &[String], log: &dyn Fn(&str)) -> Vec<SavedState> {
    check_exists(&select(&load_or_empty(file, log), ids), log)
}

/// 手機：Rust 端查不了「項目還在不在」（那是外殼的事），所以有記錄的一律先回「在」、一律不能直接開檔案（`can_open` false）；
/// 記錄裡有項目位址的放進 `uri`（讀出來時再過一次格式檢查，記錄檔被手改成怪東西就當作沒有），由畫面請外殼查、再用查到的結果蓋掉這個「在」；
/// 沒有位址的（舊記錄）就維持「在」。沒記錄的不出現
pub fn assumed_here(file: &Path, ids: &[String], log: &dyn Fn(&str)) -> Vec<SavedState> {
    select(&load_or_empty(file, log), ids)
        .into_iter()
        .map(|e| SavedState { id: e.id, state: State::Here, can_open: false, uri: e.uri.filter(|u| is_download_uri(u)) })
        .collect()
}

/// 照附件編號取出記錄與它的完整路徑：沒記錄＝還沒存過；路徑不是完整路徑（記錄被改過，或手機只有顯示用文字）就不信。
/// 錯誤都是給人看的白話，不含路徑；原因另外寫 log。「開資料夾」與「開檔案」共用
fn recorded_path(file: &Path, id: &str, log: &dyn Fn(&str)) -> Result<(Entry, PathBuf), String> {
    let id = norm_id(id).ok_or(NEVER_SAVED)?;
    let table = load_or_empty(file, log);
    let entry = find(&table, &id).ok_or(NEVER_SAVED)?.clone();
    let Some(path) = entry.path.as_deref().map(PathBuf::from).filter(|p| p.is_absolute()) else {
        log("[存檔位置] 這筆記錄沒有可用的完整路徑，不開");
        return Err(GONE.into());
    };
    Ok((entry, path))
}

/// 電腦「開啟資料夾」要開哪裡：這個附件存的檔還在原位才回它的**上一層資料夾**（只開資料夾，不選取、不執行檔案）。
/// 錯誤都是給人看的白話，不含路徑；原因另外寫 log
pub fn reveal_dir_with(file: &Path, id: &str, exists: Exists, timeout: Duration, log: &dyn Fn(&str)) -> Result<PathBuf, String> {
    let (entry, path) = recorded_path(file, id, log)?;
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).ok_or(GONE)?;
    match check_exists_with(std::slice::from_ref(&entry), exists, timeout, log).first().map(|s| s.state) {
        Some(State::Here) => Ok(dir.to_path_buf()),
        Some(State::Moved) => Err(GONE.into()),
        _ => Err(UNSURE.into()),
    }
}

/// 正式的版本：`Path::exists`、2 秒總時限
pub fn reveal_dir(file: &Path, id: &str, log: &dyn Fn(&str)) -> Result<PathBuf, String> {
    reveal_dir_with(file, id, default_exists(), CHECK_TIMEOUT, log)
}

/// 電腦「開啟檔案」要開哪個檔案：記錄的存檔路徑要是完整路徑、副檔名在放行清單（`openable`），而且 `check` 說它還在原位，
/// 才回**檔案本身**的完整路徑。`check` 與「開資料夾」共用 `check_exists_with` 的背景執行緒與總時限（卡住的網路磁碟不會卡住呼叫的人）。
/// 副檔名不放行的連 `check` 都不會呼叫。錯誤都是給人看的白話，不含路徑；原因另外寫 log
pub fn open_target_with(file: &Path, id: &str, check: Exists, timeout: Duration, log: &dyn Fn(&str)) -> Result<PathBuf, String> {
    let (entry, path) = recorded_path(file, id, log)?;
    if !openable(&path) {
        log(&format!("[存檔位置] 副檔名不在放行清單，不直接開啟（只能開資料夾）：{}", path.display()));
        return Err(NO_OPEN.into());
    }
    match check_exists_with(std::slice::from_ref(&entry), check, timeout, log).first().map(|s| s.state) {
        Some(State::Here) => Ok(path),
        Some(State::Moved) => Err(GONE.into()),
        _ => Err(UNSURE.into()),
    }
}

/// 正式的版本：`is_regular_file`（原位的一般檔案、不跟連結）、2 秒總時限
pub fn open_target(file: &Path, id: &str, log: &dyn Fn(&str)) -> Result<PathBuf, String> {
    open_target_with(file, id, Arc::new(is_regular_file), CHECK_TIMEOUT, log)
}

#[cfg(test)]
#[path = "saved_loc/tests.rs"]
mod tests;
