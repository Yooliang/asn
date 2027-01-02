use crate::partner::id::PartnerId;
use crate::usage::{FileTokens, Scanner};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use crate::key_tables::SessionIdTable;

pub mod acp;
#[path = "../vendors/gemini/agy_usage.rs"]
pub mod agy;
#[path = "../vendors/codex/codex_usage.rs"]
pub mod codex;
#[path = "../vendors/codex/codex_usage_subs.rs"]
mod codex_subs;
#[path = "../vendors/pi/pi_usage.rs"]
pub mod pi;
mod custom;
pub use custom::{custom_of, publish_custom, rows_with_custom};
use custom::with_custom;

pub const FILE_NAME: &str = "usage-totals.json";

/// 一個視窗的帳
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WindowUsage {
    pub partner_id: PartnerId,
    pub session_id: String,
    /// 主對話檔的用量
    pub main: FileTokens,
    /// 子代理檔的用量加總
    pub sub: FileTokens,
    /// 數字有變的時間（毫秒）
    pub updated_at_ms: u64,
    /// 最後一次確認過（檔案沒變也算）的時間（毫秒）：資料新不新看這個
    pub confirmed_at_ms: u64,
}

impl WindowUsage {
    fn all(&self) -> FileTokens {
        self.main.plus(&self.sub)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Book {
    /// 每個視窗一筆，以（夥伴代號、對話編號）認人
    #[serde(default)]
    pub windows: Vec<WindowUsage>,
}

/// 給回報與畫面用的數字（Serde snake_case）。
/// **`total`、`before`、`sub`、`cache_read` 只含這台電腦有帳的視窗**：夥伴在別台電腦開過的視窗不在內，
/// 所以這是「本機看到的」下限，不是全部；別台的數字要靠後台那份，畫面端自己取較大的。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct UsageView {
    /// 這位夥伴合計（含子代理，不含重複讀取）
    pub total: u64,
    /// 本視窗
    pub here: u64,
    /// 之前的視窗
    pub before: u64,
    /// 其中子代理（各視窗加總）
    pub sub: u64,
    /// 重複讀取快取（明細「不含重複讀取的 N」）
    pub cache_read: u64,
    /// 資料多久沒確認過（相對秒數）
    pub age_s: u64,
    /// 重新計算時有沿用舊值（舊對話檔已被清掉或讀到的比存的少）
    pub kept_old: bool,
    #[serde(default)]
    pub custom_config: Option<bool>,
}

/// 回報名單每個視窗一列（`age_s` 是相對秒數，不傳電腦時鐘）
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WindowRow {
    pub session_id: String,
    pub new_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub sub_tokens: u64,
    /// 壓縮次數；橋還沒數過的視窗是 None（不能當 0）
    pub compact: Option<u32>,
    pub age_s: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_config: Option<bool>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub compact_none: bool,
}

impl Book {
    pub fn put(&mut self, who: &PartnerId, sid: &str, main: FileTokens, sub: FileTokens, now_ms: u64) {
        let Some(w) = self.windows.iter_mut().find(|w| w.partner_id == *who && w.session_id == sid) else {
            self.windows.push(WindowUsage { partner_id: who.clone(), session_id: sid.to_string(), main, sub, updated_at_ms: now_ms, confirmed_at_ms: now_ms });
            return;
        };
        let changed = w.main != main || w.sub != sub;
        w.main = main;
        w.sub = sub;
        w.confirmed_at_ms = now_ms;
        if changed {
            w.updated_at_ms = now_ms;
        }
    }

    pub fn find(&self, who: &PartnerId, sid: &str) -> Option<&WindowUsage> {
        self.windows.iter().find(|w| w.partner_id == *who && w.session_id == sid)
    }

    /// 只確認（檔案大小沒變）：資料不老化。目前只有測試直接用（巡檢走 `put`，一樣會更新確認時間）
    #[cfg(test)]
    pub fn confirm(&mut self, who: &PartnerId, sid: &str, now_ms: u64) {
        if let Some(w) = self.windows.iter_mut().find(|w| w.partner_id == *who && w.session_id == sid) {
            w.confirmed_at_ms = now_ms;
        }
    }

    /// 這位夥伴的合計；`current_sid`＝目前的視窗（本視窗／之前的視窗從這裡分）。
    /// 目前這個視窗在本機還沒有帳就回 None（無資料），不拿 0 充數；只含本機有帳的視窗（見 `UsageView`）
    pub fn view(&self, who: &PartnerId, current_sid: &str, now_ms: u64) -> Option<UsageView> {
        let mine: Vec<&WindowUsage> = self.windows.iter().filter(|w| w.partner_id == *who).collect();
        if !mine.iter().any(|w| w.session_id == current_sid) {
            return None;
        }
        let (mut here, mut before, mut sub, mut cr, mut up) = (0u64, 0u64, 0u64, 0u64, 0u64);
        for w in mine {
            let t = w.all();
            if w.session_id == current_sid {
                here = here.saturating_add(t.total());
            } else {
                before = before.saturating_add(t.total());
            }
            sub = sub.saturating_add(w.sub.total());
            cr = cr.saturating_add(t.cache_read);
            up = up.max(w.confirmed_at_ms);
        }
        Some(UsageView { total: here.saturating_add(before), here, before, sub, cache_read: cr, age_s: now_ms.saturating_sub(up) / 1000, kept_old: false, custom_config: None })
    }

    pub fn row(&self, who: &PartnerId, sid: &str, compact: Option<u32>, compact_none: bool, now_ms: u64) -> Option<WindowRow> {
        let w = self.windows.iter().find(|w| w.partner_id == *who && w.session_id == sid)?;
        let t = w.all();
        Some(WindowRow { session_id: sid.to_string(), new_tokens: t.new_sent(), output_tokens: t.output, cache_read_tokens: t.cache_read, sub_tokens: w.sub.total(), compact, age_s: now_ms.saturating_sub(w.confirmed_at_ms) / 1000, custom_config: None, compact_none })
    }
}

// ---------- 存檔 ----------

fn book_path(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// 讀存檔。沒有檔＝空帳；解不開＝壞檔：改名備份、寫 log、從空帳重開
pub fn load(dir: &Path) -> Result<Book, String> {
    let p = book_path(dir);
    let text = match std::fs::read_to_string(&p) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Book::default()),
        Err(e) => {
            elog!("[用量合計] 讀不了存檔：{e}");
            return Err("讀不到用量紀錄，請稍後重試".to_string());
        }
    };
    match serde_json::from_str::<Book>(&text) {
        Ok(b) => Ok(b),
        Err(e) => {
            elog!("[用量合計] 存檔解不開，改名備份後重開：{e}");
            let bad = dir.join(format!("{FILE_NAME}.bad"));
            if let Err(e2) = std::fs::rename(&p, &bad) {
                elog!("[用量合計] 壞檔備份失敗：{e2}");
                return Err("用量紀錄損壞，暫時無法更新".to_string());
            }
            Ok(Book::default())
        }
    }
}

pub fn save(dir: &Path, book: &Book) -> Result<(), String> {
    let text = serde_json::to_string(book).map_err(|e| {
        elog!("[用量合計] 存檔轉字串失敗：{e}");
        "存不了用量紀錄".to_string()
    })?;
    crate::settings::atomic::write(&book_path(dir), text.as_bytes(), crate::settings::atomic::STATE).map_err(|e| {
        elog!("[用量合計] 存檔寫入失敗：{e}");
        "存不了用量紀錄".to_string()
    })
}

/// 讀目前存著的數字（沒有這個視窗的帳就是 None，畫面當「還沒有用量資料」）。
/// 讀不到帳也當沒有資料：`load` 已經把原因寫進 log，這裡不能拿 0 充數，也不必再報一次
pub fn current(dir: &Path, who: &PartnerId, current_sid: &str, now_ms: u64) -> Option<UsageView> {
    load(dir).ok().and_then(|b| b.view(who, current_sid, now_ms)).map(|v| with_custom(v, current_sid))
}


static SCANNER: Mutex<Option<Scanner>> = Mutex::new(None);
static BOOK_LOCK: Mutex<()> = Mutex::new(());
static MISSING_TOLD: Mutex<Option<SessionIdTable<()>>> = Mutex::new(None);
static CACHED: Mutex<Option<SessionIdTable<Vec<PathBuf>>>> = Mutex::new(None);
static RECALC_BUSY: Mutex<Option<SessionIdTable<()>>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn tell<K: Copy + PartialEq>(table: &Mutex<Option<SessionIdTable<K>>>, sid: &str, note: Option<(K, String)>, every_time: bool) {
    let mut g = lock(table);
    let told = g.get_or_insert_with(Default::default);
    match note {
        Some((kind, text)) => {
            let first = told.insert(sid.to_string(), kind) != Some(kind);
            if first || every_time {
                elog!("[用量合計] {text}；對話編號長度 {}", sid.len());
            }
        }
        None => {
            told.remove(sid);
        }
    }
}

#[derive(Clone, Copy)]
enum Src<'a> {
    Scanned(&'a Path),
    SingleFile(&'a Path),
    Told(Option<FileTokens>),
}

pub fn subagent_files(main: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(main.with_extension("").join("subagents")) else { return Vec::new() };
    let mut v: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl") && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("agent-"))).collect();
    v.sort();
    v
}

/// 讀一個視窗的主檔與子代理檔（一起去重，主檔先算）。回（主檔用量、子代理用量）與這次碰過的檔
fn read_window(sc: &mut Scanner, main: &Path) -> (Result<(FileTokens, FileTokens), String>, Vec<PathBuf>) {
    let mut files = vec![main.to_path_buf()];
    files.extend(subagent_files(main));
    let mut res = sc.group_tokens(&files).into_iter();
    let m = match res.next() {
        Some(Ok(t)) => t,
        Some(Err(e)) => {
            elog!("[用量合計] 讀不了對話記錄：{e}");
            return (Err("讀不到這位夥伴的對話記錄".to_string()), files);
        }
        None => return (Err("讀不到這位夥伴的對話記錄".to_string()), files),
    };
    let mut sub = FileTokens::default();
    for r in res {
        match r {
            Ok(t) => sub = sub.plus(&t),
            Err(e) => elog!("[用量合計] 讀不了子代理記錄：{e}"),
        }
    }
    (Ok((m, sub)), files)
}

/// 把一次讀取的結果放進帳（不存檔）。回（這位夥伴現在的數字、帳有沒有改）。
/// 重新計算讀不到（舊對話檔被清掉了）：原存值照舊、標 `kept_old`；讀到的比存的少：各欄取較大，合計不准變小
fn apply(book: &mut Book, who: &PartnerId, sid: &str, read: Result<(FileTokens, FileTokens), String>, fresh: bool, now_ms: u64) -> Result<(UsageView, bool), String> {
    let old = book.find(who, sid).map(|w| (w.main, w.sub));
    let (main, sub, kept) = match (read, old) {
        (Err(_), Some(_)) if fresh => {
            let mut v = book.view(who, sid, now_ms).ok_or_else(|| "用量紀錄存取失敗".to_string())?;
            v.kept_old = true;
            return Ok((v, false));
        }
        (Err(e), _) => return Err(e),
        (Ok((m, s)), Some((om, os))) => {
            let (m2, s2) = (m.max_with(&om), s.max_with(&os));
            (m2, s2, m2 != m || s2 != s)
        }
        (Ok((m, s)), None) => (m, s, false),
    };
    book.put(who, sid, main, sub, now_ms);
    let mut v = book.view(who, sid, now_ms).ok_or_else(|| "用量紀錄存取失敗".to_string())?;
    v.kept_old = kept;
    Ok((v, true))
}

fn update(dir: &Path, who: &PartnerId, sid: &str, src: Src<'_>, fresh: bool, now_ms: u64) -> Result<UsageView, String> {
    let _w = lock(&BOOK_LOCK);
    let mut g = lock(&SCANNER);
    let sc = g.get_or_insert_with(Scanner::default);
    if let (true, Src::Scanned(transcript)) = (fresh, src) {
        sc.forget(transcript);
        for f in subagent_files(transcript) {
            sc.forget(&f);
        }
    }
    let mut book = load(dir)?;
    let old = book.find(who, sid).map(|w| &w.main);
    let read = match src {
        Src::SingleFile(p) => codex::read(p, sid, old, true),
        Src::Told(t) => pi::read(t, sid, old, true),
        Src::Scanned(transcript) => read_window(sc, transcript).0,
    };
    let (v, changed) = apply(&mut book, who, sid, read, fresh, now_ms)?;
    if changed {
        save(dir, &book)?;
    }
    Ok(v)
}

#[cfg(test)]
pub fn rekey(dir: &Path, from: &PartnerId, to: &PartnerId) -> Result<bool, String> {
    rekey_to(dir, from, || to.clone())
}

pub fn rekey_to(dir: &Path, from: &PartnerId, to: impl FnOnce() -> PartnerId) -> Result<bool, String> {
    let _w = lock(&BOOK_LOCK);
    let to = &to();
    agy::rekey(from, to);
    let mut book = load(dir)?;
    if !book.windows.iter().any(|w| w.partner_id == *from) {
        return Ok(false);
    }
    let mut kept: Vec<WindowUsage> = Vec::with_capacity(book.windows.len());
    for mut w in std::mem::take(&mut book.windows) {
        if w.partner_id == *from {
            w.partner_id = to.clone();
        }
        match kept.iter_mut().find(|k| k.partner_id == w.partner_id && k.session_id == w.session_id) {
            Some(k) => {
                k.main = k.main.max_with(&w.main);
                k.sub = k.sub.max_with(&w.sub);
                k.updated_at_ms = k.updated_at_ms.max(w.updated_at_ms);
                k.confirmed_at_ms = k.confirmed_at_ms.max(w.confirmed_at_ms);
            }
            None => kept.push(w),
        }
    }
    book.windows = kept;
    save(dir, &book)?;
    Ok(true)
}

pub fn rekey_later(dir: PathBuf, from: PartnerId, to: impl FnOnce() -> PartnerId + Send + 'static, done: impl FnOnce(Result<bool, String>) + Send + 'static) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || done(rekey_to(&dir, &from, to)))
}

#[cfg(test)]
pub(crate) fn hold_book_for_test() -> std::sync::MutexGuard<'static, ()> {
    lock(&BOOK_LOCK)
}

pub fn recalc_key(dir: &Path, sid: &str) -> String {
    format!("{}|{sid}", dir.display())
}

/// 正在重新計算的守門：同一個視窗已經在算就拿不到。離開範圍自動放掉
pub struct RecalcGuard(String);

impl RecalcGuard {
    pub fn try_begin(sid: &str) -> Option<RecalcGuard> {
        let mut g = lock(&RECALC_BUSY);
        let busy = g.get_or_insert_with(Default::default);
        if busy.contains_key(sid) {
            return None;
        }
        busy.insert(sid.to_string(), ());
        Some(RecalcGuard(sid.to_string()))
    }
}

impl Drop for RecalcGuard {
    fn drop(&mut self) {
        if let Some(m) = lock(&RECALC_BUSY).as_mut() {
            m.remove(&self.0);
        }
    }
}

pub fn recalc(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    recalc_from(dir, who, sid, Src::Scanned(transcript), now_ms)
}

pub fn recalc_codex(dir: &Path, who: &PartnerId, sid: &str, rollout: &Path, now_ms: u64) -> Result<UsageView, String> {
    recalc_from(dir, who, sid, Src::SingleFile(rollout), now_ms)
}

pub fn recalc_pi(dir: &Path, who: &PartnerId, sid: &str, total: Option<FileTokens>, now_ms: u64) -> Result<UsageView, String> {
    recalc_from(dir, who, sid, Src::Told(total), now_ms)
}

pub fn recalc_agy(dir: &Path, who: &PartnerId, sid: &str, now_ms: u64) -> Result<UsageView, String> {
    let _w = lock(&BOOK_LOCK);
    let mut book = load(dir)?;
    let target: Target = (who.clone(), sid.to_string(), None);
    let taken = agy::refresh(&mut book, &[target], now_ms, &mut Vec::new());
    if !taken.is_empty() {
        save(dir, &book)?;
        agy::settle(&taken);
    }
    book.view(who, sid, now_ms).map(|v| with_custom(v, sid)).ok_or_else(|| crate::i18n::text("zh-Hant", "err.no_usage_yet", &[]))
}

fn recalc_from(dir: &Path, who: &PartnerId, sid: &str, src: Src<'_>, now_ms: u64) -> Result<UsageView, String> {
    let Some(_busy) = RecalcGuard::try_begin(&recalc_key(dir, sid)) else { return Err("正在重新計算，請稍候".to_string()) };
    update(dir, who, sid, src, true, now_ms).map(|v| with_custom(v, sid))
}

#[cfg(test)]
pub fn refresh(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    update(dir, who, sid, Src::Scanned(transcript), false, now_ms).map(|v| with_custom(v, sid))
}

pub fn told_totals() -> SessionIdTable<Option<FileTokens>> {
    let mut all = pi::totals();
    all.extend(acp::totals().into_iter().map(|(sid, t)| (sid, Some(t))));
    all
}

pub const TICK_MS: u64 = 30_000;

pub fn transcript_in(roots: &[PathBuf], sid: &str) -> Option<PathBuf> {
    roots.iter().find_map(|r| super::partner_ops::find_transcript(&r.join("projects"), sid).map(|(p, _)| p))
}

pub type Target = (PartnerId, String, Option<u32>);

#[allow(clippy::too_many_arguments)]
fn refresh_targets(sc: &mut Scanner, book: &mut Book, roots: &[PathBuf], rollouts: &SessionIdTable<PathBuf>, pis: &SessionIdTable<Option<FileTokens>>, targets: &[Target], now_ms: u64, told: &mut SessionIdTable<()>, cached: &mut SessionIdTable<Vec<PathBuf>>, newly_missing: &mut Vec<String>) -> (Vec<WindowRow>, bool) {
    let mut rows = Vec::new();
    let mut changed = false;
    for (who, sid, compact) in targets {
        if agy::is_counted(sid) {
            continue;
        }
        let old = book.find(who, sid).map(|w| &w.main);
        let other = match (pis.get(sid), rollouts.get(sid)) {
            (Some(t), _) => Some(pi::read(*t, sid, old, false)),
            (None, Some(p)) => Some(codex::read(p, sid, old, false)),
            (None, None) => None,
        };
        if let Some(read) = other {
            told.remove(sid);
            if let Ok((_, c)) = apply(book, who, sid, read, false, now_ms) {
                changed |= c;
                rows.extend(book.row(who, sid, None, true, now_ms));
            }
            continue;
        }
        let Some(path) = transcript_in(roots, sid) else {
            if told.insert(sid.clone(), ()).is_none() {
                newly_missing.push(sid.clone());
            }
            continue;
        };
        told.remove(sid);
        let (read, files) = read_window(sc, &path);
        cached.insert(sid.clone(), files);
        if let Ok((_, c)) = apply(book, who, sid, read, false, now_ms) {
            changed |= c;
            rows.extend(book.row(who, sid, *compact, false, now_ms));
        }
    }
    prune(sc, targets, told, cached);
    (rows, changed)
}

/// 不在 `targets` 裡的視窗：清掉「找不到」的記錄與掃描器裡的快取
fn prune(sc: &mut Scanner, targets: &[Target], told: &mut SessionIdTable<()>, cached: &mut SessionIdTable<Vec<PathBuf>>) {
    told.retain(|s, _| targets.iter().any(|t| t.1 == *s));
    let gone: Vec<String> = cached.keys().filter(|s| !targets.iter().any(|t| t.1 == **s)).cloned().collect();
    for s in gone {
        for p in cached.remove(&s).unwrap_or_default() {
            sc.forget(&p);
        }
    }
}

#[cfg(test)]
pub fn refresh_all(dir: &Path, roots: &[PathBuf], rollouts: &SessionIdTable<PathBuf>, targets: &[Target], now_ms: u64) -> Vec<WindowRow> {
    refresh_all_from(dir, roots, rollouts, &SessionIdTable::default(), targets, now_ms)
}

pub fn refresh_all_from(dir: &Path, roots: &[PathBuf], rollouts: &SessionIdTable<PathBuf>, pis: &SessionIdTable<Option<FileTokens>>, targets: &[Target], now_ms: u64) -> Vec<WindowRow> {
    let _w = lock(&BOOK_LOCK);
    let mut g = lock(&SCANNER);
    let sc = g.get_or_insert_with(Scanner::default);
    let (mut told_g, mut cached_g) = (lock(&MISSING_TOLD), lock(&CACHED));
    if targets.is_empty() && !agy::has_pending() {
        prune(sc, targets, told_g.get_or_insert_with(Default::default), cached_g.get_or_insert_with(Default::default));
        return Vec::new();
    }
    let Ok(mut book) = load(dir) else { return Vec::new() };
    let mut newly = Vec::new();
    let (mut rows, changed) = refresh_targets(sc, &mut book, roots, rollouts, pis, targets, now_ms, told_g.get_or_insert_with(Default::default), cached_g.get_or_insert_with(Default::default), &mut newly);
    for sid in newly {
        elog!("[用量合計] 巡檢找不到對話檔，對話編號長度 {}", sid.len());
    }
    let taken = agy::refresh(&mut book, targets, now_ms, &mut rows);
    if (changed || !taken.is_empty()) && save(dir, &book).is_ok() {
        agy::settle(&taken);
    }
    rows
}

struct Published {
    dir: PathBuf,
    at: u64,
    generation: u64,
    rows: Vec<WindowRow>,
}

static PUBLISHED: Mutex<Vec<Published>> = Mutex::new(Vec::new());
static LAST_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn tick_due(now_ms: u64, last_ms: u64, running: bool) -> bool {
    !running && !super::clock_step::in_last(now_ms, last_ms, TICK_MS)
}

pub fn tick(dir: PathBuf, targets: Vec<Target>, now_ms: u64) {
    use std::sync::atomic::Ordering::SeqCst;
    agy::own(&targets);
    if !tick_due(now_ms, LAST_MS.load(SeqCst), RUNNING.load(SeqCst)) || RUNNING.swap(true, SeqCst) {
        return;
    }
    LAST_MS.store(now_ms, SeqCst);
    spawn_round(move || {
        let rows = refresh_all_from(&dir, &crate::claude_dirs::read_roots(), &codex::rollouts(), &told_totals(), &targets, now_ms);
        publish(&dir, now_ms, rows);
    });
}

fn publish(dir: &Path, now_ms: u64, rows: Vec<WindowRow>) {
    let mut p = lock(&PUBLISHED);
    match p.iter_mut().find(|x| x.dir == dir) {
        Some(x) => {
            x.at = now_ms;
            x.generation += 1;
            x.rows = rows;
        }
        None => p.push(Published { dir: dir.to_path_buf(), at: now_ms, generation: 1, rows }),
    }
}

/// 離開時把「正在跑」旗標還回去。只在會 unwind 的建置（開發、測試）有用；
/// 正式版 panic=abort，背景工作 panic 時程序直接結束，不會留下卡住的旗標
struct RunningGuard;

impl Drop for RunningGuard {
    fn drop(&mut self) {
        RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 在背景執行緒跑一輪（呼叫前 `RUNNING` 已設為 true）；不論正常結束或 panic 都會歸還旗標
fn spawn_round(job: impl FnOnce() + Send + 'static) -> tokio::task::JoinHandle<()> {
    tokio::task::spawn_blocking(move || {
        let _running = RunningGuard;
        job();
    })
}

/// 公布的版本（巡檢每更新一輪加一）：送名單節流用
pub fn published_gen(dir: &Path) -> u64 {
    lock(&PUBLISHED).iter().find(|x| x.dir == dir).map_or(0, |x| x.generation)
}

#[cfg(test)]
pub(crate) fn set_published_for_test(dir: &Path, now_ms: u64, rows: Vec<WindowRow>) {
    publish(dir, now_ms, rows);
}

/// 回報名單要帶的列；`age_s` 加上公布之後又過了幾秒（巡檢停了、ASN 卡住，數字就會變老）
pub fn published_rows(dir: &Path, now_ms: u64) -> Vec<WindowRow> {
    let g = lock(&PUBLISHED);
    let Some(p) = g.iter().find(|x| x.dir == dir) else { return Vec::new() };
    let extra = now_ms.saturating_sub(p.at) / 1000;
    p.rows.iter().map(|r| WindowRow { age_s: r.age_s.saturating_add(extra), ..r.clone() }).collect()
}

#[cfg(test)]
mod tests;
#[cfg(test)]
#[path = "../vendors/codex/codex_usage_tests.rs"]
mod codex_tests;
#[cfg(test)]
#[path = "../vendors/pi/pi_usage_tests.rs"]
mod pi_tests;
#[cfg(test)]
mod acp_tests;
#[cfg(test)]
#[path = "../vendors/gemini/agy_usage_tests.rs"]
mod agy_tests;
