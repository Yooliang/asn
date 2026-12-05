//! 夥伴累積 token 合計（#2708）：每個視窗一筆（以夥伴代號＋對話編號認人），合計＝各視窗相加。
//!
//! - 讀對話檔、去重、增量讀取全部共用 `quota::usage::Scanner::file_tokens`（不另寫一份）；找對話檔共用
//!   `partner_ops::find_transcript`；子代理的檔在 `<對話編號>/subagents/agent-*.jsonl`，一起加（另列「其中子代理」）。
//! - 「本視窗」＝目前這個對話編號那一筆；「之前的視窗」＝同一位夥伴的其他筆。換班後新視窗是新的一筆，舊筆原封不動，所以不歸零；
//!   同一個視窗重算只換掉自己那一筆，不會疊加。
//! - 存檔走 `settings::atomic::write`。壞檔先改名備份再重開，原因寫 log。用量只存本機、不放信箱；重新計算只算本機。
//! - 已知誤差：壓縮（compact）那一次呼叫的用量不在對話記錄裡，所以合計會略少於實際消耗。
use crate::partner::id::PartnerId;
use crate::usage::{FileTokens, Scanner};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use crate::key_tables::SessionIdTable;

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
    /// 這個視窗是不是用自訂設定資料夾（用量可能不在預設位置）：true／false 是橋掃描過的結果，
    /// None＝還沒掃描過或不知道。只給本機畫面，**不上傳**（回報列 `WindowRow` 沒有這個欄位）；原因字串不外傳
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
}


impl Book {
    /// 放進（或換掉）一個視窗的數字。`confirmed_at_ms` 一定更新；`updated_at_ms` 只在數字真的變了才動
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

    /// 回報名單用的一列（這個視窗還沒有帳就 None）
    pub fn row(&self, who: &PartnerId, sid: &str, compact: Option<u32>, now_ms: u64) -> Option<WindowRow> {
        let w = self.windows.iter().find(|w| w.partner_id == *who && w.session_id == sid)?;
        let t = w.all();
        Some(WindowRow { session_id: sid.to_string(), new_tokens: t.new_sent(), output_tokens: t.output, cache_read_tokens: t.cache_read, sub_tokens: w.sub.total(), compact, age_s: now_ms.saturating_sub(w.confirmed_at_ms) / 1000 })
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

/// 橋最近一次掃描得到的「視窗是不是用自訂設定資料夾」（對話編號 → 布林）；整張表每輪換掉
static CUSTOM: Mutex<Option<SessionIdTable<bool>>> = Mutex::new(None);

/// 橋掃描完一輪後公布（只有布林，沒有原因字串）
pub fn publish_custom(rows: impl IntoIterator<Item = (String, bool)>) {
    *lock(&CUSTOM) = Some(rows.into_iter().collect());
}

/// 這個視窗掃描過且是自訂＝Some(true)、掃描過且不是＝Some(false)、沒掃描過＝None
pub fn custom_of(sid: &str) -> Option<bool> {
    lock(&CUSTOM).as_ref().and_then(|m| m.get(sid)).copied()
}

fn with_custom(mut v: UsageView, sid: &str) -> UsageView {
    v.custom_config = custom_of(sid);
    v
}

// ---------- 更新 ----------

static SCANNER: Mutex<Option<Scanner>> = Mutex::new(None);
/// 讀帳、改帳、寫帳整段只准一個人做
static BOOK_LOCK: Mutex<()> = Mutex::new(());
/// 已經記過「找不到對話檔」的對話編號：每個編號只記一次，找到或視窗消失就清掉
static MISSING_TOLD: Mutex<Option<SessionIdTable<()>>> = Mutex::new(None);
/// 對話編號 → 它在掃描器裡快取了哪些檔；視窗消失時用來清快取
static CACHED: Mutex<Option<SessionIdTable<Vec<PathBuf>>>> = Mutex::new(None);
/// 正在重新計算的視窗
static RECALC_BUSY: Mutex<Option<SessionIdTable<()>>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// 子代理的對話檔：`<主檔去掉副檔名>/subagents/agent-*.jsonl`。
/// 資料夾不存在（沒有子代理）、讀不了，都當沒有子代理檔：這是常態，不是錯，所以不記 log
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

fn update(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, fresh: bool, now_ms: u64) -> Result<UsageView, String> {
    let _w = lock(&BOOK_LOCK);
    let mut g = lock(&SCANNER);
    let sc = g.get_or_insert_with(Scanner::default);
    if fresh {
        sc.forget(transcript);
        for f in subagent_files(transcript) {
            sc.forget(&f);
        }
    }
    let (read, _) = read_window(sc, transcript);
    let mut book = load(dir)?;
    let (v, changed) = apply(&mut book, who, sid, read, fresh, now_ms)?;
    if changed {
        save(dir, &book)?;
    }
    Ok(v)
}

/// 守門的鍵：存檔資料夾加對話編號（同一個視窗才算同一件事）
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

/// 「重新計算」：這個視窗的檔整份重讀，把自己那一筆換掉（不疊加）。只算本機。
/// 這個視窗已經在算就直接回白話說明（連按不會排隊重讀）
pub fn recalc(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    let Some(_busy) = RecalcGuard::try_begin(&recalc_key(dir, sid)) else { return Err("正在重新計算，請稍候".to_string()) };
    update(dir, who, sid, transcript, true, now_ms).map(|v| with_custom(v, sid))
}

/// 定期更新（單一視窗）：接著上次的位置讀；檔案沒變也算確認過。正式的巡檢走 `refresh_all`，這支只有測試直接用
#[cfg(test)]
pub fn refresh(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    update(dir, who, sid, transcript, false, now_ms).map(|v| with_custom(v, sid))
}

// ---------- 橋每輪巡檢（#2708）----------

/// 巡檢間隔（毫秒）：每輪只讀新增的部分，沒變也算確認過
pub const TICK_MS: u64 = 30_000;

/// 在各設定資料夾的 `projects` 底下找這個對話編號的對話檔（共用 `partner_ops::find_transcript`）
pub fn transcript_in(roots: &[PathBuf], sid: &str) -> Option<PathBuf> {
    roots.iter().find_map(|r| super::partner_ops::find_transcript(&r.join("projects"), sid).map(|(p, _)| p))
}

/// 一個要巡檢的視窗：（夥伴代號、對話編號、壓縮次數；橋還沒數過是 None）
pub type Target = (PartnerId, String, Option<u32>);

/// 一輪巡檢：每個視窗接著讀、改帳（帳只讀一次、之後由呼叫端存一次）。
/// 找不到對話檔的視窗不產生用量列（不放 0）；「找不到」每個對話編號只回報一次（`newly_missing`），找到或視窗消失就清掉記錄。
/// 不在 `targets` 裡的視窗：清掉它在掃描器裡的快取（帳裡的舊筆要留著，那是「之前的視窗」的合計）。
/// 回（用量列、帳有沒有改）
#[allow(clippy::too_many_arguments)]
fn refresh_targets(sc: &mut Scanner, book: &mut Book, roots: &[PathBuf], targets: &[Target], now_ms: u64, told: &mut SessionIdTable<()>, cached: &mut SessionIdTable<Vec<PathBuf>>, newly_missing: &mut Vec<String>) -> (Vec<WindowRow>, bool) {
    let mut rows = Vec::new();
    let mut changed = false;
    for (who, sid, compact) in targets {
        let Some(path) = transcript_in(roots, sid) else {
            if told.insert(sid.clone(), ()).is_none() {
                newly_missing.push(sid.clone());
            }
            continue;
        };
        told.remove(sid);
        let (read, files) = read_window(sc, &path);
        cached.insert(sid.clone(), files);
        // 讀不到的原因 `read_window` 已經寫 log；這一輪這個視窗不出列，下一輪再試
        if let Ok((_, c)) = apply(book, who, sid, read, false, now_ms) {
            changed |= c;
            rows.extend(book.row(who, sid, *compact, now_ms));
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

/// 對每個視窗接著讀、存帳（一輪只讀一次帳、存一次），回回報名單用的列
pub fn refresh_all(dir: &Path, roots: &[PathBuf], targets: &[Target], now_ms: u64) -> Vec<WindowRow> {
    let _w = lock(&BOOK_LOCK);
    let mut g = lock(&SCANNER);
    let sc = g.get_or_insert_with(Scanner::default);
    let (mut told_g, mut cached_g) = (lock(&MISSING_TOLD), lock(&CACHED));
    if targets.is_empty() {
        // 一個視窗都沒有：只清記錄與快取，不必讀存檔
        prune(sc, targets, told_g.get_or_insert_with(Default::default), cached_g.get_or_insert_with(Default::default));
        return Vec::new();
    }
    let Ok(mut book) = load(dir) else { return Vec::new() };
    let mut newly = Vec::new();
    let (rows, changed) = refresh_targets(sc, &mut book, roots, targets, now_ms, told_g.get_or_insert_with(Default::default), cached_g.get_or_insert_with(Default::default), &mut newly);
    for sid in newly {
        elog!("[用量合計] 巡檢找不到對話檔，對話編號長度 {}", sid.len());
    }
    // 一輪只存一次。存失敗 `save` 已寫 log；這一輪的列照樣送（帳在記憶體裡是對的）
    if changed {
        let _ = save(dir, &book);
    }
    rows
}

/// （公布時間, 版本, 列）：版本每公布一輪加一；送出時用公布後經過的秒數把 `age_s` 往後推，資料沒更新就會變老
static PUBLISHED: Mutex<(u64, u64, Vec<WindowRow>)> = Mutex::new((0, 0, Vec::new()));
static LAST_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 該不該開始新的一輪：沒在跑、而且距上次開始已過間隔
pub fn tick_due(now_ms: u64, last_ms: u64, running: bool) -> bool {
    !running && now_ms.saturating_sub(last_ms) >= TICK_MS
}

/// 橋每個 tick 叫一次：到點就在背景（不卡 tick）跑一輪 `refresh_all`，結果公布給 `published_rows`
pub fn tick(dir: PathBuf, targets: Vec<Target>, now_ms: u64) {
    use std::sync::atomic::Ordering::SeqCst;
    if !tick_due(now_ms, LAST_MS.load(SeqCst), RUNNING.load(SeqCst)) || RUNNING.swap(true, SeqCst) {
        return;
    }
    LAST_MS.store(now_ms, SeqCst);
    spawn_round(move || {
        let rows = refresh_all(&dir, &crate::usage::real_roots(), &targets, now_ms);
        let mut p = lock(&PUBLISHED);
        *p = (now_ms, p.1 + 1, rows);
    });
}

/// 離開時（含背景工作 panic）把「正在跑」旗標還回去：不然一次 panic 之後巡檢永遠停住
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
pub fn published_gen() -> u64 {
    lock(&PUBLISHED).1
}

/// 測試用：公布的列是全域的，會碰它的整合測試要先拿這把鎖，免得互相蓋掉
#[cfg(test)]
pub(crate) static PUBLISHED_TEST_LOCK: Mutex<()> = Mutex::new(());

/// 測試用：直接設定公布的列
#[cfg(test)]
pub(crate) fn set_published_for_test(now_ms: u64, rows: Vec<WindowRow>) {
    let mut p = lock(&PUBLISHED);
    *p = (now_ms, p.1 + 1, rows);
}

/// 回報名單要帶的列；`age_s` 加上公布之後又過了幾秒（巡檢停了、ASN 卡住，數字就會變老）
pub fn published_rows(now_ms: u64) -> Vec<WindowRow> {
    let g = lock(&PUBLISHED);
    let extra = now_ms.saturating_sub(g.0) / 1000;
    g.2.iter().map(|r| WindowRow { age_s: r.age_s.saturating_add(extra), ..r.clone() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pid(c: char) -> PartnerId {
        format!("p_{}", c.to_string().repeat(20)).parse().unwrap()
    }
    fn ft(i: u64, o: u64, cc: u64, cr: u64) -> FileTokens {
        FileTokens { input: i, output: o, cache_creation: cc, cache_read: cr }
    }
    /// 假資料：只有欄位名與數字，沒有任何對話內容
    fn line(id: &str, o: u64, i: u64, cc: u64, cr: u64) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"2026-12-05T01:00:00.000Z","cwd":"/x","requestId":"r_{id}","message":{{"id":"m_{id}","model":"claude-sonnet-5-5","usage":{{"input_tokens":{i},"output_tokens":{o},"cache_creation_input_tokens":{cc},"cache_read_input_tokens":{cr}}}}}}}"#
        )
    }
    fn write_lines(p: &Path, ls: &[String], trailing_newline: bool) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let mut t = ls.join("\n");
        if trailing_newline {
            t.push('\n');
        }
        std::fs::write(p, t).unwrap();
    }

    #[test]
    fn 合計不含重複讀取_新送出含寫入快取() {
        let t = ft(2, 500, 1000, 90000);
        assert_eq!(t.new_sent(), 1002);
        assert_eq!(t.total(), 1502);
    }

    #[test]
    fn 換班後新視窗接著加_不歸零() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(10, 20, 30, 7), FileTokens::default(), 1000);
        let v1 = b.view(&p, "s1", 0).unwrap();
        assert_eq!((v1.total, v1.here, v1.before), (60, 60, 0));
        b.put(&p, "s2", ft(1, 2, 3, 0), FileTokens::default(), 2000);
        let v2 = b.view(&p, "s2", 0).unwrap();
        assert_eq!((v2.total, v2.here, v2.before), (66, 6, 60));
        assert_eq!(v2.cache_read, 7);
    }

    #[test]
    fn 同視窗重算是換掉不是疊加() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(10, 20, 30, 0), FileTokens::default(), 1000);
        b.put(&p, "s1", ft(10, 20, 30, 0), FileTokens::default(), 2000);
        b.put(&p, "s1", ft(11, 21, 31, 0), FileTokens::default(), 3000);
        assert_eq!(b.view(&p, "s1", 0).unwrap().total, 63);
        assert_eq!(b.windows.len(), 1);
    }

    #[test]
    fn 鍵是夥伴代號_兩位互不影響() {
        let (a, c) = (pid('a'), pid('c'));
        let mut b = Book::default();
        b.put(&a, "s1", ft(10, 0, 0, 0), FileTokens::default(), 1);
        b.put(&c, "s1", ft(5, 0, 0, 0), FileTokens::default(), 1);
        assert_eq!(b.view(&a, "s1", 0).unwrap().total, 10);
        assert_eq!(b.view(&c, "s1", 0).unwrap().total, 5);
        assert!(b.view(&pid('d'), "s1", 0).is_none());
    }

    #[test]
    fn 子代理一起加_另列其中子代理() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(10, 10, 0, 1), ft(5, 5, 0, 2), 1);
        let v = b.view(&p, "s1", 0).unwrap();
        assert_eq!((v.total, v.sub, v.cache_read), (30, 10, 3));
        let r = b.row(&p, "s1", Some(2), 1000).unwrap();
        assert_eq!((r.new_tokens, r.output_tokens, r.sub_tokens, r.cache_read_tokens, r.compact), (15, 15, 10, 3, Some(2)));
    }

    #[test]
    fn 沒變也算確認過_age_歸零_數字變了才動更新時間() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(10, 0, 0, 0), FileTokens::default(), 1_000);
        b.put(&p, "s1", ft(10, 0, 0, 0), FileTokens::default(), 61_000);
        assert_eq!(b.windows[0].updated_at_ms, 1_000);
        assert_eq!(b.row(&p, "s1", Some(0), 61_000).unwrap().age_s, 0);
        assert_eq!(b.row(&p, "s1", Some(0), 91_000).unwrap().age_s, 30);
        b.confirm(&p, "s1", 100_000);
        assert_eq!(b.row(&p, "s1", Some(0), 100_000).unwrap().age_s, 0);
    }

    #[test]
    fn 存檔往返_壞檔備份後重開() {
        let d = tempfile::tempdir().unwrap();
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(1, 2, 3, 4), FileTokens::default(), 9);
        save(d.path(), &b).unwrap();
        assert_eq!(load(d.path()).unwrap(), b);
        assert_eq!(current(d.path(), &p, "s1", 0).unwrap().total, 6);
        std::fs::write(d.path().join(FILE_NAME), "{壞掉").unwrap();
        assert_eq!(load(d.path()).unwrap(), Book::default());
        assert!(d.path().join(format!("{FILE_NAME}.bad")).exists());
    }

    #[test]
    fn 增量讀_同訊息多行只算一次_沒寫完的最後一行不吃() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("s1.jsonl");
        let p = pid('a');
        // 同一則 m_a 寫成三行（其中一行 output 較小），m_b 沒有換行結尾
        let mut ls = vec![line("a", 10, 2, 100, 5000), line("a", 50, 2, 100, 5000), line("a", 50, 2, 100, 5000)];
        write_lines(&f, &ls, true);
        let v = recalc(d.path(), &p, "s1", &f, 1000).unwrap();
        assert_eq!(v.total, 2 + 100 + 50);
        assert_eq!(v.cache_read, 5000);
        ls.push(line("b", 7, 1, 0, 0));
        write_lines(&f, &ls, false);
        let v = refresh(d.path(), &p, "s1", &f, 2000).unwrap();
        assert_eq!(v.total, 152, "沒換行的最後一行不吃");
        write_lines(&f, &ls, true);
        let v = refresh(d.path(), &p, "s1", &f, 3000).unwrap();
        assert_eq!(v.total, 152 + 8);
        // 檔案沒變：數字不變、確認時間更新
        let v = refresh(d.path(), &p, "s1", &f, 4000).unwrap();
        assert_eq!(v.total, 160);
    }

    #[test]
    fn 檔案變短從頭讀但不倒退_重算不疊加_子代理檔一起加() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("s1.jsonl");
        let p = pid('a');
        write_lines(&f, &[line("a", 100, 0, 0, 0), line("b", 100, 0, 0, 0)], true);
        assert_eq!(recalc(d.path(), &p, "s1", &f, 1).unwrap().total, 200);
        write_lines(&f, &[line("c", 5, 0, 0, 0)], true);
        let v = refresh(d.path(), &p, "s1", &f, 2).unwrap();
        assert_eq!((v.total, v.kept_old), (200, true), "變短＝內容被清掉：從頭讀但合計不倒退");
        let sub = d.path().join("s1").join("subagents").join("agent-x.jsonl");
        write_lines(&sub, &[line("z", 40, 10, 0, 99)], true);
        let v = recalc(d.path(), &p, "s1", &f, 3).unwrap();
        assert_eq!((v.total, v.sub, v.cache_read), (250, 50, 99));
        assert_eq!(recalc(d.path(), &p, "s1", &f, 4).unwrap().total, 250, "再算一次不疊加");
    }

    #[test]
    fn 重新計算讀不到舊對話檔_沿用原存值_合計不變小_標_kept_old() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("s1.jsonl");
        let p = pid('a');
        write_lines(&f, &[line("a", 100, 10, 0, 0)], true);
        assert_eq!(recalc(d.path(), &p, "s1", &f, 1).unwrap().total, 110);
        // 對話檔被清掉：重算沿用舊值，不報錯
        std::fs::remove_file(&f).unwrap();
        let v = recalc(d.path(), &p, "s1", &f, 2).unwrap();
        assert_eq!((v.total, v.kept_old), (110, true));
        assert_eq!(current(d.path(), &p, "s1", 2).unwrap().total, 110);
        // 檔案還在但內容被清掉一部分（讀到的比存的少）：各欄取較大，也標 kept_old
        write_lines(&f, &[line("z", 5, 1, 0, 0)], true);
        let v = recalc(d.path(), &p, "s1", &f, 3).unwrap();
        assert_eq!((v.total, v.kept_old), (110, true));
        // 讀到的更多：照新的算，不標
        write_lines(&f, &[line("a", 100, 10, 0, 0), line("b", 50, 0, 0, 0)], true);
        let v = recalc(d.path(), &p, "s1", &f, 4).unwrap();
        assert_eq!((v.total, v.kept_old), (160, false));
    }

    #[test]
    fn 巡檢找不到對話檔的視窗_不產生用量列_也不放_0() {
        let d = tempfile::tempdir().unwrap();
        let rows = refresh_all(d.path(), &[d.path().join("自訂的設定資料夾")], &[(pid('a'), "sess-none".to_string(), Some(1))], 1);
        assert!(rows.is_empty());
        assert!(load(d.path()).unwrap().windows.is_empty(), "帳裡也不留 0 的一筆");
    }

    #[test]
    fn 讀不到對話檔回白話_不寫入帳() {
        let d = tempfile::tempdir().unwrap();
        let e = recalc(d.path(), &pid('a'), "nope", &d.path().join("nope.jsonl"), 1).unwrap_err();
        assert!(e.contains("對話記錄") && !e.contains("jsonl"), "{e}");
        assert!(!d.path().join(FILE_NAME).exists());
    }

    #[test]
    fn 巡檢_每個視窗各更新一筆_讀不到的略過_壓縮次數帶出() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("cfg");
        let (a, c) = (pid('a'), pid('c'));
        write_lines(&root.join("projects").join("proj").join("sess-aaaa.jsonl"), &[line("a", 30, 10, 0, 7)], true);
        let targets = vec![(a.clone(), "sess-aaaa".to_string(), Some(3)), (c.clone(), "sess-gone".to_string(), Some(9))];
        let rows = refresh_all(d.path(), &[root.clone()], &targets, 5_000);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].session_id.as_str(), rows[0].new_tokens, rows[0].output_tokens, rows[0].cache_read_tokens, rows[0].compact, rows[0].age_s), ("sess-aaaa", 10, 30, 7, Some(3), 0));
        // 檔案沒變再巡檢：仍算確認過，age_s 從新的時間起算
        let rows = refresh_all(d.path(), &[root], &targets, 65_000);
        assert_eq!(rows[0].age_s, 0);
        assert_eq!(current(d.path(), &a, "sess-aaaa", 95_000).unwrap().age_s, 30);
        assert!(current(d.path(), &c, "sess-gone", 0).is_none());
    }

    #[test]
    fn 公布的列隨時間變老() {
        *lock(&PUBLISHED) = (10_000, 1, vec![WindowRow { session_id: "s".into(), new_tokens: 1, output_tokens: 2, cache_read_tokens: 3, sub_tokens: 0, compact: Some(0), age_s: 4 }]);
        assert_eq!(published_rows(10_000)[0].age_s, 4);
        assert_eq!(published_rows(70_000)[0].age_s, 64);
    }

    #[test]
    fn 巡檢間隔與不重疊() {
        assert!(!tick_due(10_000, 0, false), "不到間隔不跑");
        assert!(tick_due(TICK_MS, 0, false));
        assert!(!tick_due(TICK_MS * 5, 0, true), "上一輪還在跑就不開新的");
    }

    #[test]
    fn 本機讀法_帶本視窗之前與子代理() {
        let d = tempfile::tempdir().unwrap();
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "old", ft(10, 10, 0, 0), FileTokens::default(), 0);
        b.put(&p, "new", ft(1, 1, 0, 5), ft(2, 2, 0, 0), 100_000);
        save(d.path(), &b).unwrap();
        let v = current(d.path(), &p, "new", 130_000).unwrap();
        assert_eq!((v.total, v.here, v.before, v.sub, v.cache_read, v.age_s), (26, 6, 20, 4, 5, 30));
        let j = serde_json::to_value(&v).unwrap();
        for k in ["total", "here", "before", "sub", "cache_read", "age_s"] {
            assert!(j.get(k).is_some(), "{k}");
        }
    }

    #[test]
    fn 目前視窗沒有帳_回無資料_不是_0() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "old", ft(10, 10, 0, 0), FileTokens::default(), 1);
        assert!(b.view(&p, "new", 5).is_none(), "別的視窗有帳、這個視窗沒有：不能回 here=0");
        assert!(b.view(&p, "old", 5).is_some());
    }

    fn scanner_book() -> (Scanner, Book, SessionIdTable<()>, SessionIdTable<Vec<PathBuf>>) {
        (Scanner::default(), Book::default(), Default::default(), Default::default())
    }

    #[test]
    fn 找不到對話檔每個編號只記一次_找到或視窗消失就清掉() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("cfg");
        let (mut sc, mut book, mut told, mut cached) = scanner_book();
        let t = vec![(pid('a'), "sess-gone".to_string(), Some(0))];
        let run = |sc: &mut Scanner, book: &mut Book, told: &mut SessionIdTable<()>, cached: &mut SessionIdTable<Vec<PathBuf>>, t: &[Target]| {
            let mut newly = Vec::new();
            refresh_targets(sc, book, &[root.clone()], t, 1, told, cached, &mut newly);
            newly
        };
        assert_eq!(run(&mut sc, &mut book, &mut told, &mut cached, &t), vec!["sess-gone".to_string()]);
        assert!(run(&mut sc, &mut book, &mut told, &mut cached, &t).is_empty(), "第二輪不再記");
        // 視窗消失：記錄清掉，之後同編號再找不到又會記一次
        run(&mut sc, &mut book, &mut told, &mut cached, &[]);
        assert_eq!(run(&mut sc, &mut book, &mut told, &mut cached, &t), vec!["sess-gone".to_string()]);
        // 找到：記錄清掉
        write_lines(&root.join("projects").join("proj").join("sess-gone.jsonl"), &[line("a", 1, 1, 0, 0)], true);
        assert!(run(&mut sc, &mut book, &mut told, &mut cached, &t).is_empty());
        assert!(told.is_empty());
    }

    #[test]
    fn 視窗結束後清掃描器快取_帳裡的舊筆留著() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("cfg");
        let f = root.join("projects").join("proj").join("sess-aaaa.jsonl");
        write_lines(&f, &[line("a", 5, 5, 0, 0)], true);
        let (mut sc, mut book, mut told, mut cached) = scanner_book();
        let t = vec![(pid('a'), "sess-aaaa".to_string(), Some(0))];
        let mut newly = Vec::new();
        refresh_targets(&mut sc, &mut book, &[root.clone()], &t, 1, &mut told, &mut cached, &mut newly);
        assert!(cached.contains_key("sess-aaaa"));
        refresh_targets(&mut sc, &mut book, &[root], &[], 2, &mut told, &mut cached, &mut newly);
        assert!(cached.is_empty(), "視窗不在了：快取記錄清掉");
        assert_eq!(sc.cached_files(), 0, "掃描器裡的快取也要清掉");
        assert_eq!(book.windows.len(), 1, "之前的視窗的合計要留著");
        assert!(sc.file_tokens(&f).is_ok(), "清掉快取後還能重新讀");
    }

    #[test]
    fn 一輪只讀一次帳_存一次() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("cfg");
        let (a, c) = (pid('a'), pid('c'));
        write_lines(&root.join("projects").join("p").join("sess-aaaa.jsonl"), &[line("a", 1, 1, 0, 0)], true);
        write_lines(&root.join("projects").join("p").join("sess-cccc.jsonl"), &[line("c", 2, 2, 0, 0)], true);
        let t = vec![(a.clone(), "sess-aaaa".to_string(), Some(0)), (c.clone(), "sess-cccc".to_string(), Some(0))];
        let rows = refresh_all(d.path(), &[root], &t, 9);
        assert_eq!(rows.len(), 2);
        let b = load(d.path()).unwrap();
        assert_eq!(b.windows.len(), 2, "兩個視窗都在同一份存檔裡");
    }

    #[test]
    fn 重算連按_計算中就直接回_不排隊() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("s1.jsonl");
        write_lines(&f, &[line("a", 1, 1, 0, 0)], true);
        let key = recalc_key(d.path(), "s1");
        let busy = RecalcGuard::try_begin(&key).unwrap();
        assert!(RecalcGuard::try_begin(&key).is_none());
        let e = recalc(d.path(), &pid('a'), "s1", &f, 1).unwrap_err();
        assert!(e.contains("正在重新計算"), "{e}");
        assert!(!d.path().join(FILE_NAME).exists(), "擋掉的那次沒有讀也沒有存");
        drop(busy);
        assert!(recalc(d.path(), &pid('a'), "s1", &f, 2).is_ok(), "算完放掉後可以再算");
    }

    #[test]
    fn 同一則訊息同時在主檔與子代理檔_只算一次() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("s1.jsonl");
        write_lines(&f, &[line("same", 10, 1, 0, 0), line("m", 5, 0, 0, 0)], true);
        write_lines(&d.path().join("s1").join("subagents").join("agent-x.jsonl"), &[line("same", 10, 1, 0, 0), line("only-sub", 7, 0, 0, 0)], true);
        let v = recalc(d.path(), &pid('a'), "s1", &f, 1).unwrap();
        assert_eq!(v.total, (10 + 1) + 5 + 7, "跨檔重複的 same 只算主檔那一次");
        assert_eq!(v.sub, 7);
    }

    #[tokio::test]
    async fn 背景一輪_panic_也會歸還旗標_下一輪仍能跑() {
        use std::sync::atomic::Ordering::SeqCst;
        RUNNING.store(true, SeqCst);
        let h = spawn_round(|| panic!("模擬巡檢當掉"));
        assert!(h.await.is_err(), "工作確實 panic 了");
        assert!(!RUNNING.load(SeqCst), "panic 後旗標要還回去");
        assert!(tick_due(TICK_MS * 2, 0, RUNNING.load(SeqCst)), "下一輪可以開始");
    }

    #[test]
    fn 名單空了_一輪只清不讀存檔() {
        let d = tempfile::tempdir().unwrap();
        let rows = refresh_all(d.path(), &[], &[], 1);
        assert!(rows.is_empty());
        assert!(!d.path().join(FILE_NAME).exists(), "空名單不讀也不寫存檔");
    }

    #[test]
    fn 自訂設定資料夾旗標_本機畫面拿得到_沒掃描過是無_不隨回報上傳() {
        let d = tempfile::tempdir().unwrap();
        let p = pid('a');
        let f = d.path().join("custom-sess-1.jsonl");
        write_lines(&f, &[line("a", 1, 1, 0, 0)], true);
        publish_custom([("custom-sess-1".to_string(), true), ("custom-sess-2".to_string(), false)]);
        assert_eq!(recalc(d.path(), &p, "custom-sess-1", &f, 1).unwrap().custom_config, Some(true));
        assert_eq!(current(d.path(), &p, "custom-sess-1", 2).unwrap().custom_config, Some(true));
        assert_eq!(custom_of("custom-sess-2"), Some(false), "掃描過、不是自訂");
        assert_eq!(custom_of("custom-sess-never"), None, "沒掃描過：不知道");
        // 序列化：沒掃描過是 null，掃描過是布林；不出現任何字串原因
        let j = serde_json::to_value(current(d.path(), &p, "custom-sess-1", 2).unwrap()).unwrap();
        assert_eq!(j["custom_config"], serde_json::json!(true));
        // 上傳用的回報列沒有這個旗標
        let row = serde_json::to_value(Book::default().row(&p, "x", Some(0), 0).unwrap_or(WindowRow { session_id: "x".into(), new_tokens: 0, output_tokens: 0, cache_read_tokens: 0, sub_tokens: 0, compact: Some(0), age_s: 0 })).unwrap();
        assert!(row.get("custom_config").is_none(), "不上傳旗標");
    }

    /// 接線釘住：橋每輪掃描完要把布林公布出來（行為測試看不到這一行被拿掉）
    #[test]
    fn 守門_掃描後公布自訂設定資料夾旗標() {
        let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/partner_ops/compact.rs"));
        assert!(src.contains("usage_totals::publish_custom(wins.iter()"), "compact_scan 要公布 publish_custom");
    }
}
