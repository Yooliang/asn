//! 目錄的持久化：`partner-directory.json` 唯一的讀寫出口，以及兩個存檔的載入與寫檔順序（#2479 C1d）。
//!
//! - 目錄檔放在橋工作目錄：`version`、`aliases`、`partners`（以代號為鍵）、`sessions`（以對話編號為鍵）、
//!   `overridden`（丟掉或改記過的對話）、`writer`（寫檔的 ASN 程序）。
//!   鍵一律是代號；舊的、以名字為鍵的檔不搬資料。名字只存顯示名與現名，讀回來一律離線。
//! - 每位夥伴的 `presence` 是給只看不寫的讀者的，能不能信看 `writer`（[`trusted_presence`]）。
//! - 以對話編號為鍵的 `partner-sessions.json` 沿用、格式不變，讀寫仍是 `partner::sessions` 那一支。
//! - 先 [`PartnerDirectory::load`] 再寫：本世代沒讀過，目錄不收觀察與判定、不寫檔。
//! - 讀檔三分法比照 `partner::sessions`：沒有檔是正常的；壞檔當沒有、可覆寫；版本不認得不覆寫；
//!   暫時讀不到只用記憶體、不寫、下次 `load` 再讀。別名、夥伴、對話壞一筆只略過那一筆。
//! - 寫檔整段持存檔鎖（鎖順序：存檔鎖 → 狀態鎖）；狀態鎖只用來組內容與回填結果，寫檔時不持有。
//!   兩個檔各自判斷、各自記失敗，一個寫不進去不擋另一個。
//! - 讀回來的怎麼併進記憶體在 `store/merge.rs`。
use super::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(desktop)]
use super::{
    directory::{same_proc_ref, PartnerDirectory, State, PROC_TOLERANCE_MS},
    id::SessionId,
    record::{Presence, ProcRef},
    sessions::{LoadNote, PartnerStore, Reread, PARTNER_SESSIONS_FILE, REFRESH_SAVE_MS},
};
#[cfg(desktop)]
use crate::bridge::{core::DirectoryToken, roster::valid_session_id};
#[cfg(desktop)]
use serde_json::{json, Map, Value};
#[cfg(desktop)]
use std::{collections::BTreeSet, path::Path};

#[cfg(desktop)]
mod merge;
#[cfg(all(test, desktop))]
mod tests;

/// 目錄檔檔名（在橋工作目錄）
pub const PARTNER_DIRECTORY_FILE: &str = "partner-directory.json";
#[cfg(desktop)]
const VERSION: u64 = 1;

/// 目錄檔的外層（`partners`、`sessions` 另外逐筆讀，見 `parse`）。
/// 別名要逐筆經 `State::load_alias` 放進目錄：沒成環的鏈怎麼排結果都一樣，會繞成環的那一筆不放。
/// 不用 `State::set_alias`：它是給新判定的，會拿掉目標的出邊
#[derive(Default, Serialize, Deserialize)]
#[serde(from = "RawDirectoryFile")]
pub(super) struct DirectoryFile {
    pub(super) version: u32,
    /// 舊代號 → 新代號
    pub(super) aliases: HashMap<PartnerId, PartnerId>,
    /// 讀檔時略過幾筆壞別名（不寫進檔）：併進 [`LoadNote`] 的略過筆數
    #[serde(skip_serializing)]
    pub(super) skipped: usize,
}

/// 讀檔用的原樣：別名一筆一筆認，壞一筆不連累整份
#[derive(Deserialize)]
struct RawDirectoryFile {
    version: u32,
    aliases: HashMap<String, serde_json::Value>,
}

impl From<RawDirectoryFile> for DirectoryFile {
    fn from(raw: RawDirectoryFile) -> Self {
        let total = raw.aliases.len();
        let aliases: HashMap<PartnerId, PartnerId> = raw
            .aliases
            .into_iter()
            .filter_map(|(old, new)| Some((old.parse::<PartnerId>().ok()?, new.as_str()?.parse::<PartnerId>().ok()?)))
            .collect();
        DirectoryFile { version: raw.version, skipped: total - aliases.len(), aliases }
    }
}

/// 檔裡的一位夥伴
#[cfg(desktop)]
#[derive(Serialize, Deserialize)]
struct SavedPartner {
    engine: String,
    #[serde(default)]
    display: String,
    #[serde(default)]
    raw: String,
    #[serde(default)]
    session: Option<String>,
    #[serde(default)]
    process: Option<(u32, u64)>,
    #[serde(default)]
    terminal: Option<String>,
    #[serde(default)]
    worker_id: Option<String>,
    #[serde(default)]
    seen: u64,
    #[serde(default)]
    confirmed_new: bool,
    /// 寫檔那一刻在不在：`online`／`awaiting`／`offline`
    #[serde(default)]
    presence: String,
}

/// 寫這份檔的 ASN 程序
#[cfg(desktop)]
#[derive(Serialize, Deserialize)]
struct Writer {
    pid: u32,
    started_ms: u64,
}

/// 檔裡的一段對話
#[cfg(desktop)]
#[derive(Serialize, Deserialize)]
struct SavedSession {
    partner_id: PartnerId,
    seen: u64,
}

/// 從目錄檔認得出來的內容
#[cfg(desktop)]
#[derive(Default)]
struct Saved {
    aliases: HashMap<PartnerId, PartnerId>,
    partners: Vec<(PartnerId, SavedPartner)>,
    /// （對話, 代號, 最後看到）
    sessions: Vec<(SessionId, PartnerId, u64)>,
    /// 丟掉或改記過的對話
    overridden: BTreeSet<String>,
}

/// 本世代兩個存檔讀寫到哪裡
#[cfg(desktop)]
#[derive(Default)]
pub(super) struct Disk {
    /// 目錄檔還沒讀成：下次 `load` 再讀，讀成之前不寫
    reread: bool,
    /// 目錄檔是較新版本寫的：不覆寫
    locked: bool,
    /// 目錄檔上次寫成功（或本世代開始讀）的時間
    saved_at: u64,
    /// 寫不進去已經回報過
    warned: bool,
    /// 目錄檔在（讀到過或寫成過）：不在而且目錄是空的就不建檔
    has_file: bool,
    /// 目錄檔讀完整了
    whole: bool,
    /// 對話檔上次暫時讀不到
    sessions_unread: bool,
    /// 對話檔讀完整了
    sessions_whole: bool,
    /// 目錄檔裡丟掉或改記過的對話有幾段：記憶體只增不減，變多就該寫
    overridden: usize,
}

/// 讀回來的東西併進記憶體（實作在 `store/merge.rs`）
#[cfg(desktop)]
trait Merge {
    /// 併目錄檔：記憶體裡已經有的不蓋
    fn merge(&mut self, saved: Saved);
    /// 對話檔剛讀進來：記憶體裡原本認得的對話（`held`）和它說的不同時，後台代號與判定過的以記憶體為準
    fn prefer_memory(&mut self, held: Vec<(SessionId, PartnerId)>, now: u64);
}

#[cfg(desktop)]
impl PartnerDirectory {
    /// 讀兩個存檔（每輪都可以呼叫：只在本世代沒讀過、或上次暫時讀不到時真的讀）。
    /// 回傳要記 log 的事（檔名, 原因）；同一個檔一直讀不到只回第一次。世代過期什麼都不做
    pub fn load(&self, token: &DirectoryToken, gen: u64, work_dir: &Path, now: u64) -> Vec<(&'static str, LoadNote)> {
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        if state.generation != gen {
            drop(state);
            // 過期的世代永遠過期：交給寫入口記那一筆事件（它什麼都不改）
            let _ = self.ingest(token, gen, Vec::new(), now);
            return Vec::new();
        }
        state.read_files(work_dir, now, || {})
    }

    /// 兩個存檔該寫的寫回去。寫不進去回錯誤文字（每個檔只回第一次，兩個併成一句）。
    /// 世代過期、或本世代還沒 `load`，什麼都不做
    pub fn save_if_dirty(&self, token: &DirectoryToken, gen: u64, work_dir: &Path, now: u64) -> Option<String> {
        self.save_through(token, gen, work_dir, now, || {})
    }

    /// `writing` 在寫檔前、寫完回填前各叫一次（測試用來看這段期間誰拿著鎖）
    fn save_through(&self, token: &DirectoryToken, gen: u64, work_dir: &Path, now: u64, mut writing: impl FnMut()) -> Option<String> {
        // 從組內容一直拿到回填完：晚組的一定晚寫，換世代也要等寫完
        let _save = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let (directory, sessions) = {
            let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
            if state.generation != gen {
                drop(state);
                let _ = self.ingest(token, gen, Vec::new(), now);
                return None;
            }
            state.disk.as_ref()?;
            (state.take_directory(now), state.store.take_save(now))
        };
        writing();
        let directory = directory.map(|body| crate::settings::atomic::write(&work_dir.join(PARTNER_DIRECTORY_FILE), body.as_bytes(), crate::settings::atomic::STATE));
        let sessions = sessions.map(|body| PartnerStore::write_save(&work_dir.join(PARTNER_SESSIONS_FILE), &body));
        writing();
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        let failed = [
            directory.and_then(|result| state.finish_directory(result, now)).map(|e| format!("{PARTNER_DIRECTORY_FILE}: {e}")),
            sessions.and_then(|result| state.store.finish_save(result, now)).map(|e| format!("{PARTNER_SESSIONS_FILE}: {e}")),
        ];
        let failed: Vec<String> = failed.into_iter().flatten().collect();
        (!failed.is_empty()).then(|| failed.join("; "))
    }
}

#[cfg(desktop)]
impl State {
    /// 讀兩個檔併進記憶體，記下這一世代讀得怎樣。`retrying` 在重讀對話檔前叫一次（測試用來讓檔案這一刻又讀不到）
    fn read_files(&mut self, work_dir: &Path, now: u64, retrying: impl FnOnce()) -> Vec<(&'static str, LoadNote)> {
        let mut notes = Vec::new();
        // 讀檔之前記憶體裡認得的對話
        let held: Vec<(SessionId, PartnerId)> = self.sessions.iter().map(|(s, (p, _))| (s.clone(), self.canon(p))).collect();
        let (mut disk, first) = match self.disk.take() {
            Some(disk) => (disk, false),
            None => (Disk { reread: true, saved_at: now, ..Default::default() }, true),
        };
        let file = work_dir.join(PARTNER_SESSIONS_FILE);
        let mut sessions_read = false;
        if first {
            let (mut store, note) = PartnerStore::load(&file, now);
            store.overridden.append(&mut self.store.overridden);
            self.store = store;
            disk.sessions_unread = matches!(note, Some(LoadNote::Unreadable(_)));
            disk.sessions_whole = note.is_none();
            sessions_read = true;
            notes.extend(note.map(|n| (PARTNER_SESSIONS_FILE, n)));
        } else if disk.sessions_unread {
            retrying();
            // 仍讀不到：狀態不動，下次 `load` 再試
            if let Reread::Done(note) = self.store.retry_load(&file, now) {
                disk.sessions_unread = false;
                disk.sessions_whole = note.is_none();
                sessions_read = true;
                notes.extend(note.map(|n| (PARTNER_SESSIONS_FILE, n)));
            }
        }
        if disk.reread {
            let (found, saved, note) = read_directory(&work_dir.join(PARTNER_DIRECTORY_FILE));
            disk.reread = matches!(note, Some(LoadNote::Unreadable(_)));
            disk.locked = matches!(note, Some(LoadNote::UnknownVersion(_)));
            disk.has_file = found;
            disk.whole = note.is_none();
            self.loaded.directory_file_missing = !found;
            if first || !disk.reread {
                notes.extend(note.map(|n| (PARTNER_DIRECTORY_FILE, n)));
            }
            disk.overridden = saved.overridden.len();
            self.merge(saved);
        }
        if sessions_read {
            self.prefer_memory(held, now);
        }
        self.loaded.complete = disk.whole && disk.sessions_whole;
        self.disk = Some(disk);
        notes
    }

    /// 目錄檔該寫就回內容並清掉「有變動」（不碰檔）
    fn take_directory(&mut self, now: u64) -> Option<String> {
        let disk = self.disk.as_ref()?;
        let overridden = self.store.overridden.len();
        let empty = self.rows.is_empty() && self.aliases().is_empty() && self.sessions.is_empty() && overridden == 0;
        let due = self.dirty || overridden > disk.overridden || (!empty && now.saturating_sub(disk.saved_at) >= REFRESH_SAVE_MS);
        if disk.locked || disk.reread || (empty && !disk.has_file) || !due {
            return None;
        }
        let partners: Map<String, Value> = self
            .rows
            .iter()
            .map(|(id, row)| {
                let p = &row.partner;
                // 一位有好幾個穩定鍵時只存排最前面那個
                let worker_id = self.workers.iter().filter(|((engine, _), owner)| *engine == p.engine && self.canon(owner) == *id).map(|((_, w), _)| w).min().cloned();
                let saved = SavedPartner {
                    engine: p.engine.0.clone(),
                    display: p.display.to_string(),
                    raw: row.raw.to_string(),
                    session: p.session.as_ref().map(|s| s.to_string()),
                    process: p.process.map(|q| (q.0, q.1)),
                    terminal: p.terminal.as_ref().map(|t| t.0.clone()),
                    worker_id,
                    seen: match p.presence {
                        Presence::Offline { last_seen } => last_seen,
                        _ => now,
                    },
                    confirmed_new: self.confirmed_new.contains(id),
                    presence: match p.presence {
                        Presence::Online => "online",
                        Presence::AwaitingConfirm => "awaiting",
                        Presence::Offline { .. } => "offline",
                    }
                    .into(),
                };
                (id.to_string(), json!(saved))
            })
            .collect();
        let sessions: Map<String, Value> = self.sessions.iter().map(|(s, (p, seen))| (s.to_string(), json!(SavedSession { partner_id: self.canon(p), seen: *seen }))).collect();
        let pid = std::process::id();
        // 查不到自己的建立時間就寫空的：讀的人當寫檔者不在
        let writer = running_since(pid).map(|started_ms| Writer { pid, started_ms });
        let body = json!({ "version": VERSION, "writer": writer, "aliases": self.aliases(), "partners": partners, "sessions": sessions, "overridden": self.store.overridden }).to_string();
        self.dirty = false;
        if let Some(disk) = self.disk.as_mut() {
            disk.overridden = overridden;
        }
        Some(body)
    }

    /// 回填目錄檔的寫檔結果：失敗把「有變動」放回去，錯誤文字只回第一次
    fn finish_directory(&mut self, result: std::io::Result<()>, now: u64) -> Option<String> {
        let disk = self.disk.as_mut()?;
        match result {
            Ok(()) => {
                disk.saved_at = now;
                disk.warned = false;
                disk.has_file = true;
                None
            }
            Err(e) => {
                self.dirty = true;
                let first = !disk.warned;
                disk.warned = true;
                first.then(|| e.to_string())
            }
        }
    }
}

/// 這個程序還活著的話，回它的建立時間
#[cfg(desktop)]
fn running_since(pid: u32) -> Option<u64> {
    crate::heartbeat::process_started_ms(pid).filter(|_| crate::heartbeat::pid_alive(pid))
}

/// 只看不寫的讀者能不能信目錄檔裡這一位的在線狀態：寫檔的程序（`writer`）還活著、建立時間也相符才信；
/// 其餘（缺欄、認不得的字、寫檔者不在）一律離線。橋自己讀檔不用它：`merge` 讀回一律離線
#[cfg(desktop)]
fn trusted_presence(file: &Value, id: &PartnerId, running: impl Fn(u32) -> Option<u64>) -> Presence {
    let entry = &file["partners"][id.to_string()];
    let live = Writer::deserialize(&file["writer"]).is_ok_and(|w| {
        running(w.pid).is_some_and(|started| same_proc_ref(ProcRef(w.pid, w.started_ms), ProcRef(w.pid, started), PROC_TOLERANCE_MS))
    });
    match entry["presence"].as_str() {
        Some("online") if live => Presence::Online,
        Some("awaiting") if live => Presence::AwaitingConfirm,
        _ => Presence::Offline { last_seen: entry["seen"].as_u64().unwrap_or(0) },
    }
}

/// 讀目錄檔。回（檔在不在, 認得的內容, 要記的事）；不能用的情況內容一律是空的
#[cfg(desktop)]
fn read_directory(file: &Path) -> (bool, Saved, Option<LoadNote>) {
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (false, Saved::default(), None),
        // 內容不是合法文字＝壞檔；其餘（被占用、權限…）是暫時讀不到，不能當壞檔
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return (true, Saved::default(), Some(LoadNote::Bad)),
        Err(e) => return (true, Saved::default(), Some(LoadNote::Unreadable(e.to_string()))),
    };
    let (saved, note) = parse(&text);
    (true, saved, note)
}

/// 先看版本再解結構：較新版本的結構可能完全不同，不能當成壞檔蓋掉
#[cfg(desktop)]
fn parse(text: &str) -> (Saved, Option<LoadNote>) {
    let bad = || (Saved::default(), Some(LoadNote::Bad));
    let Ok(value) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return bad() };
    let Some(version) = value.get("version").and_then(Value::as_u64) else { return bad() };
    if version != VERSION {
        return (Saved::default(), Some(LoadNote::UnknownVersion(version)));
    }
    // 沒有這一欄當空的；有但不是物件＝結構錯
    let section = |key: &str| match value.get(key) {
        Some(found) => found.as_object().cloned(),
        None => Some(Map::new()),
    };
    // 同上，這一欄是陣列
    let dropped = match value.get("overridden") {
        Some(found) => found.as_array().cloned(),
        None => Some(Vec::new()),
    };
    let (Some(partners), Some(sessions), Some(dropped)) = (section("partners"), section("sessions"), dropped) else { return bad() };
    let Ok(outer) = serde_json::from_value::<DirectoryFile>(value) else { return bad() };
    let mut skipped = outer.skipped;
    let mut saved = Saved { aliases: outer.aliases, ..Default::default() };
    for (code, entry) in partners {
        match (code.parse::<PartnerId>(), serde_json::from_value::<SavedPartner>(entry)) {
            (Ok(id), Ok(partner)) => saved.partners.push((id, partner)),
            _ => skipped += 1,
        }
    }
    for (key, entry) in sessions {
        match (key.parse::<SessionId>(), serde_json::from_value::<SavedSession>(entry)) {
            (Ok(session), Ok(s)) if valid_session_id(&key) => saved.sessions.push((session, s.partner_id, s.seen)),
            _ => skipped += 1,
        }
    }
    for entry in dropped {
        match entry.as_str().filter(|s| valid_session_id(s)) {
            Some(session) => {
                saved.overridden.insert(session.to_string());
            }
            None => skipped += 1,
        }
    }
    (saved, (skipped > 0).then_some(LoadNote::SkippedEntries(skipped)))
}
