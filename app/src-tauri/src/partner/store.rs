//! 目錄的持久化：`partner-directory.json` 唯一的讀寫出口。
//!
//! - 檔在橋工作目錄：`version`、`partners`（以代號為鍵）、`sessions`（以對話編號為鍵）、`workers`（引擎穩定鍵）。
//!   鍵一律是代號；名字只存顯示名與現名，讀回來一律離線。
//! - 先 [`PartnerDirectory::load`]，目錄才發得出代號：本世代沒讀過、檔案暫時讀不到、檔是較新版本寫的，
//!   `ingest` 都回 `None`。先發了新代號再讀到舊檔，同一位就換號了。
//! - 沒有目錄檔（第一次跑）或是壞檔：從舊的 `partner-sessions.json` 接「對話編號 → 夥伴編號」，升級不換號。
//!   舊檔這一刻讀不到也先不發。舊檔只讀不寫（格式 `{"version":1,"sessions":{"<對話>":{"partner_id","seen"}}}`），
//!   裡面的編號都是後台給過的，接過來就算後台收下過。
//! - 夥伴、對話、穩定鍵壞一筆只略過那一筆。
//! - 目錄有變動就寫；內容沒變時「最後看到」至少隔 [`REFRESH_SAVE_MS`] 才寫回一次。寫檔用會 fsync 的類別（斷電後不能留下空檔或截斷的檔）。
//! - 讀到壞檔：先把壞檔改名保留（加 `.bad` 後綴；已有一份就加時間後綴）再用新內容重建，不直接蓋掉。
//! - 寫檔整段持存檔鎖（鎖順序：存檔鎖 → 狀態鎖）；狀態鎖只用來組內容與回填結果，寫檔時不持有。
use super::directory::{PartnerDirectory, Row, State, KEEP_MS};
use super::id::{DisplayName, PartnerId, RawName, SessionId};
use super::record::{Engine, Partner, Presence, ProcRef, TermId};
use crate::bridge::{core::DirectoryToken, roster::valid_session_id};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

#[cfg(test)]
mod tests;
#[cfg(test)]
mod bad_copy_tests;

/// 目錄檔檔名（在橋工作目錄）
pub const PARTNER_DIRECTORY_FILE: &str = "partner-directory.json";
const VERSION: u64 = 1;
/// 舊的「對話編號 → 夥伴編號」檔（在橋工作目錄），只讀
pub const OLD_SESSIONS_FILE: &str = "partner-sessions.json";
const OLD_VERSION: u64 = 1;
/// 內容沒變時，「最後看到」至少隔這麼久才寫回檔案一次
pub const REFRESH_SAVE_MS: u64 = 3_600_000;

/// 讀檔時發生的事（給呼叫端寫 log）
#[derive(Debug, PartialEq, Eq)]
pub enum LoadNote {
    /// 壞檔（不是合法的 JSON 或結構不對），當作沒有（舊對照檔只讀不寫，所以不保留副本）
    Bad,
    /// 目錄檔是壞檔，當作沒有：壞檔已改名保留（`Some(保留的檔名)`）；改名失敗是 `None`（這時它會被新內容蓋掉）
    BadKept(Option<String>),
    /// 版本不認得（較新版寫的）
    UnknownVersion(u64),
    /// 檔案在，但這一刻讀不到（被占用、權限等暫時的錯）
    Unreadable(String),
    /// 有幾筆格式不對被略過
    SkippedEntries(usize),
    /// 有幾筆待編號的要號鍵格式不對，當成沒有（那幾位當舊號照舊上報）
    BadClaimKeys(usize),
}

/// 本世代目錄檔讀寫到哪裡
pub(super) enum Disk {
    /// 暫時讀不到：下次 `load` 再讀，讀成之前不發代號、不寫
    Retry,
    /// 較新版本寫的：不覆寫、不發代號
    Locked,
    Ready {
        /// 上次寫成功（或本世代讀成）的時間
        saved_at: u64,
        /// 檔在（讀到過或寫成過）：不在而且目錄是空的就不建檔
        has_file: bool,
        /// 寫不進去已經回報過
        warned: bool,
    },
}

/// 本世代存檔讀到哪裡（給橋判斷「讀不成」持續多久）
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiskState {
    /// 還沒讀（世代剛換、或世代已過期）
    NotRead,
    /// 暫時讀不到，每輪重讀
    Retrying,
    /// 版本不認得，這次啟動不再讀
    Locked,
    /// 讀成了，可以發代號
    Ready,
}

/// 檔裡的一位夥伴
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
    seen: u64,
    /// 後台收下過
    #[serde(default)]
    confirmed: bool,
    /// 待編號（本機新發的暫時編號）的要號鍵；沒有＝舊號或已有正式編號。舊版讀得懂（多餘欄位忽略），所以不升 `VERSION`（#2903）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claim_key: Option<String>,
}

/// 檔裡的一段對話
#[derive(Serialize, Deserialize)]
struct SavedSession {
    partner_id: PartnerId,
    seen: u64,
}

/// 檔裡的一把引擎穩定鍵
#[derive(Serialize, Deserialize)]
struct SavedWorker {
    engine: String,
    worker_id: String,
    partner_id: PartnerId,
}

/// 從目錄檔認得出來的內容
#[derive(Default)]
struct Saved {
    partners: Vec<(PartnerId, SavedPartner)>,
    /// （對話, 代號, 最後看到）
    sessions: Vec<(SessionId, PartnerId, u64)>,
    workers: Vec<SavedWorker>,
    /// 沒有列、只有對話指著的那幾位裡，後台收下過的
    confirmed: Vec<PartnerId>,
    /// 要號鍵格式不對、被當成沒有的筆數
    bad_claims: usize,
}

/// 讀目錄檔的結果
enum Read {
    Missing,
    Bad,
    UnknownVersion(u64),
    Unreadable(String),
    /// （認得的內容, 略過幾筆）
    Found(Saved, usize),
}

impl PartnerDirectory {
    /// 讀存檔（每輪都可以呼叫：只在本世代沒讀成時真的讀）。回傳要記 log 的事（檔名, 原因）；
    /// 同一個檔一直讀不到只回第一次。世代過期什麼都不做
    pub fn load(&self, token: &DirectoryToken, gen: u64, work_dir: &Path, now: u64) -> Vec<(&'static str, LoadNote)> {
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        if state.generation != gen {
            drop(state);
            // 過期的世代永遠過期：交給寫入口記那一筆事件（它什麼都不改）
            let _ = self.ingest(token, gen, Vec::new(), now);
            return Vec::new();
        }
        state.read_files(work_dir, now)
    }

    /// 本世代存檔現在讀到哪裡
    pub fn disk_state(&self) -> DiskState {
        match self.read().disk {
            None => DiskState::NotRead,
            Some(Disk::Retry) => DiskState::Retrying,
            Some(Disk::Locked) => DiskState::Locked,
            Some(Disk::Ready { .. }) => DiskState::Ready,
        }
    }

    /// 目錄檔該寫就寫回去。寫不進去回錯誤文字（只回第一次）。世代過期、或本世代沒讀成，什麼都不做
    pub fn save_if_dirty(&self, token: &DirectoryToken, gen: u64, work_dir: &Path, now: u64) -> Option<String> {
        // 從組內容一直拿到回填完：晚組的一定晚寫，換世代也要等寫完
        let _save = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let body = {
            let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
            if state.generation != gen {
                drop(state);
                let _ = self.ingest(token, gen, Vec::new(), now);
                return None;
            }
            state.take_file(now)?
        };
        let result = crate::settings::atomic::write(&work_dir.join(PARTNER_DIRECTORY_FILE), body.as_bytes(), crate::settings::atomic::SETTINGS);
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        state.finish_file(result, now).map(|e| format!("{PARTNER_DIRECTORY_FILE}: {e}"))
    }
}

impl State {
    /// 本世代的存檔讀成了，可以發代號
    pub(super) fn loaded(&self) -> bool {
        matches!(self.disk, Some(Disk::Ready { .. }))
    }

    fn read_files(&mut self, work_dir: &Path, now: u64) -> Vec<(&'static str, LoadNote)> {
        if matches!(self.disk, Some(Disk::Ready { .. } | Disk::Locked)) {
            return Vec::new();
        }
        // 重讀時同一個原因不重複回報
        let first = self.disk.is_none();
        let mut notes = Vec::new();
        let has_file = match read_directory(&work_dir.join(PARTNER_DIRECTORY_FILE)) {
            Read::Unreadable(why) => {
                self.disk = Some(Disk::Retry);
                return first.then(|| (PARTNER_DIRECTORY_FILE, LoadNote::Unreadable(why))).into_iter().collect();
            }
            Read::UnknownVersion(version) => {
                self.disk = Some(Disk::Locked);
                return vec![(PARTNER_DIRECTORY_FILE, LoadNote::UnknownVersion(version))];
            }
            Read::Found(saved, skipped) => {
                if skipped > 0 {
                    notes.push((PARTNER_DIRECTORY_FILE, LoadNote::SkippedEntries(skipped)));
                }
                if saved.bad_claims > 0 {
                    notes.push((PARTNER_DIRECTORY_FILE, LoadNote::BadClaimKeys(saved.bad_claims)));
                }
                self.merge(saved);
                true
            }
            unusable => {
                let file = work_dir.join(OLD_SESSIONS_FILE);
                let (old, note) = read_old_sessions(&file, now);
                if let Some(LoadNote::Unreadable(why)) = note {
                    self.disk = Some(Disk::Retry);
                    return first.then(|| (OLD_SESSIONS_FILE, LoadNote::Unreadable(why))).into_iter().collect();
                }
                notes.extend(note.map(|n| (OLD_SESSIONS_FILE, n)));
                let bad = matches!(unusable, Read::Bad);
                if bad {
                    notes.push((PARTNER_DIRECTORY_FILE, LoadNote::BadKept(keep_bad_copy(&work_dir.join(PARTNER_DIRECTORY_FILE), now))));
                }
                self.adopt(old);
                // 壞檔要蓋掉
                self.dirty |= bad;
                bad
            }
        };
        self.disk = Some(Disk::Ready { saved_at: now, has_file, warned: false });
        notes
    }

    /// 接舊對照檔的號：只接對話，不建列
    fn adopt(&mut self, old: Vec<(SessionId, PartnerId, u64)>) {
        for (session, partner, seen) in old {
            self.confirmed.insert(partner.clone());
            self.sessions.entry(session).or_insert((partner, seen));
            self.dirty = true;
        }
    }

    /// 併目錄檔：記憶體裡已經有的不蓋
    fn merge(&mut self, saved: Saved) {
        self.confirmed.extend(saved.confirmed);
        for (id, p) in saved.partners {
            if p.confirmed {
                self.confirmed.insert(id.clone());
            } else if let Some(key) = p.claim_key.clone() {
                self.claims.entry(id.clone()).or_insert(key);
            }
            self.rows.entry(id.clone()).or_insert_with(|| {
                let partner = Partner {
                    id,
                    display: DisplayName::new(&p.display),
                    engine: Engine(p.engine),
                    presence: Presence::Offline { last_seen: p.seen },
                    session: p.session.and_then(|s| s.parse().ok()),
                    process: p.process.map(|(pid, started)| ProcRef(pid, started)),
                    terminal: p.terminal.map(TermId),
                };
                Row { partner, raw: RawName::new(&p.raw) }
            });
        }
        for (session, partner, seen) in saved.sessions {
            self.sessions.entry(session).or_insert((partner, seen));
        }
        for w in saved.workers {
            self.workers.entry((Engine(w.engine), w.worker_id)).or_insert(w.partner_id);
        }
    }

    /// 目錄檔該寫就回內容並清掉「有變動」（不碰檔）
    fn take_file(&mut self, now: u64) -> Option<String> {
        let Some(Disk::Ready { saved_at, has_file, .. }) = &self.disk else { return None };
        let empty = self.rows.is_empty() && self.sessions.is_empty();
        let due = self.dirty || (!empty && now.saturating_sub(*saved_at) >= REFRESH_SAVE_MS);
        if (empty && !has_file) || !due {
            return None;
        }
        let partners: Map<String, Value> = self
            .rows
            .iter()
            .map(|(id, row)| {
                let p = &row.partner;
                let saved = SavedPartner {
                    engine: p.engine.0.clone(),
                    display: p.display.to_string(),
                    raw: row.raw.to_string(),
                    session: p.session.as_ref().map(|s| s.to_string()),
                    process: p.process.map(|q| (q.0, q.1)),
                    terminal: p.terminal.as_ref().map(|t| t.0.clone()),
                    seen: match p.presence {
                        Presence::Offline { last_seen } => last_seen,
                        _ => now,
                    },
                    confirmed: self.confirmed.contains(id),
                    claim_key: self.claims.get(id).cloned(),
                };
                (id.to_string(), json!(saved))
            })
            .collect();
        let sessions: Map<String, Value> = self.sessions.iter().map(|(s, (p, seen))| (s.to_string(), json!(SavedSession { partner_id: p.clone(), seen: *seen }))).collect();
        let workers: Vec<SavedWorker> = self.workers.iter().map(|((engine, w), p)| SavedWorker { engine: engine.0.clone(), worker_id: w.clone(), partner_id: p.clone() }).collect();
        let confirmed: Vec<&PartnerId> = self.confirmed.iter().filter(|id| !self.rows.contains_key(id)).collect();
        let body = json!({ "version": VERSION, "partners": partners, "sessions": sessions, "workers": workers, "confirmed": confirmed }).to_string();
        self.dirty = false;
        Some(body)
    }

    /// 回填寫檔結果：失敗把「有變動」放回去，錯誤文字只回第一次
    fn finish_file(&mut self, result: std::io::Result<()>, now: u64) -> Option<String> {
        let Some(Disk::Ready { saved_at, has_file, warned }) = &mut self.disk else { return None };
        match result {
            Ok(()) => {
                (*saved_at, *has_file, *warned) = (now, true, false);
                None
            }
            Err(e) => {
                let first = !std::mem::replace(warned, true);
                self.dirty = true;
                first.then(|| e.to_string())
            }
        }
    }
}

/// 壞檔改名保留：`<檔>.bad`；已經有一份就用 `<檔>.bad.<時間>`（不蓋掉先前保留的）。回保留的檔名；改名失敗回 `None`
fn keep_bad_copy(file: &Path, now: u64) -> Option<String> {
    let with = |suffix: String| {
        let mut name = file.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    };
    let mut kept = with(".bad".into());
    if kept.exists() {
        kept = with(format!(".bad.{now}"));
    }
    std::fs::rename(file, &kept).ok()?;
    kept.file_name().map(|n| n.to_string_lossy().into_owned())
}

fn read_directory(file: &Path) -> Read {
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Read::Missing,
        // 內容不是合法文字＝壞檔；其餘（被占用、權限…）是暫時讀不到，不能當壞檔
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return Read::Bad,
        Err(e) => return Read::Unreadable(e.to_string()),
    };
    parse(&text)
}

pub fn worker_partner(work_dir: &Path, worker_id: &str) -> Option<PartnerId> {
    let Read::Found(saved, _) = read_directory(&work_dir.join(PARTNER_DIRECTORY_FILE)) else { return None };
    saved.workers.into_iter().find(|w| w.worker_id == worker_id).map(|w| w.partner_id)
}

/// 先看版本再解結構：較新版本的結構可能完全不同，不能當成壞檔蓋掉
fn parse(text: &str) -> Read {
    let Ok(value) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return Read::Bad };
    let Some(version) = value.get("version").and_then(Value::as_u64) else { return Read::Bad };
    if version != VERSION {
        return Read::UnknownVersion(version);
    }
    let object = |key: &str| value.get(key).and_then(Value::as_object);
    let (Some(partners), Some(sessions), Some(workers)) = (object("partners"), object("sessions"), value.get("workers").and_then(Value::as_array)) else { return Read::Bad };
    let mut saved = Saved::default();
    let mut skipped = 0;
    for (code, entry) in partners {
        match (code.parse::<PartnerId>(), one::<SavedPartner>(entry)) {
            (Ok(id), Some(mut partner)) => {
                if partner.claim_key.as_deref().is_some_and(|k| !super::claim::valid_claim_key(k)) {
                    partner.claim_key = None;
                    saved.bad_claims += 1;
                }
                saved.partners.push((id, partner));
            }
            _ => skipped += 1,
        }
    }
    for (key, entry) in sessions {
        match (key.parse::<SessionId>(), one::<SavedSession>(entry)) {
            (Ok(session), Some(s)) if valid_session_id(key) => saved.sessions.push((session, s.partner_id, s.seen)),
            _ => skipped += 1,
        }
    }
    for entry in workers {
        match one::<SavedWorker>(entry) {
            Some(w) => saved.workers.push(w),
            None => skipped += 1,
        }
    }
    for entry in value.get("confirmed").and_then(Value::as_array).into_iter().flatten() {
        match one::<PartnerId>(entry) {
            Some(id) => saved.confirmed.push(id),
            None => skipped += 1,
        }
    }
    Read::Found(saved, skipped)
}

fn one<T: DeserializeOwned>(entry: &Value) -> Option<T> {
    T::deserialize(entry).ok()
}

/// 讀舊對照檔。沒有檔是正常的；超過保留期限的不接。回（對話, 代號, 最後看到）
fn read_old_sessions(file: &Path, now: u64) -> (Vec<(SessionId, PartnerId, u64)>, Option<LoadNote>) {
    let none = |note| (Vec::new(), Some(note));
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Vec::new(), None),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return none(LoadNote::Bad),
        Err(e) => return none(LoadNote::Unreadable(e.to_string())),
    };
    let Ok(value) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return none(LoadNote::Bad) };
    let Some(version) = value.get("version").and_then(Value::as_u64) else { return none(LoadNote::Bad) };
    if version != OLD_VERSION {
        return none(LoadNote::UnknownVersion(version));
    }
    let Some(entries) = value.get("sessions").and_then(Value::as_object) else { return none(LoadNote::Bad) };
    let mut found = Vec::new();
    let mut skipped = 0;
    for (key, entry) in entries {
        match (key.parse::<SessionId>(), one::<SavedSession>(entry)) {
            (Ok(session), Some(s)) if valid_session_id(key) => {
                if now.saturating_sub(s.seen) < KEEP_MS {
                    found.push((session, s.partner_id, s.seen));
                }
            }
            _ => skipped += 1,
        }
    }
    (found, (skipped > 0).then_some(LoadNote::SkippedEntries(skipped)))
}
