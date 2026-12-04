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

/// 給回報與畫面用的數字（Serde snake_case）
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
}

/// 回報名單每個視窗一列（`age_s` 是相對秒數，不傳電腦時鐘）
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WindowRow {
    pub session_id: String,
    pub new_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub sub_tokens: u64,
    pub compact: u32,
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

    /// 只確認（檔案大小沒變）：資料不老化
    pub fn confirm(&mut self, who: &PartnerId, sid: &str, now_ms: u64) {
        if let Some(w) = self.windows.iter_mut().find(|w| w.partner_id == *who && w.session_id == sid) {
            w.confirmed_at_ms = now_ms;
        }
    }

    /// 這位夥伴的合計；`current_sid`＝目前的視窗（本視窗／之前的視窗從這裡分）。一筆都沒有回 None
    pub fn view(&self, who: &PartnerId, current_sid: &str, now_ms: u64) -> Option<UsageView> {
        let mine: Vec<&WindowUsage> = self.windows.iter().filter(|w| w.partner_id == *who).collect();
        if mine.is_empty() {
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
        Some(UsageView { total: here.saturating_add(before), here, before, sub, cache_read: cr, age_s: now_ms.saturating_sub(up) / 1000, kept_old: false })
    }

    /// 回報名單用的一列（這個視窗還沒有帳就 None）
    pub fn row(&self, who: &PartnerId, sid: &str, compact: u32, now_ms: u64) -> Option<WindowRow> {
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

/// 讀目前存著的數字（沒有這位夥伴的帳就是 None，畫面當「還沒有用量資料」）
pub fn current(dir: &Path, who: &PartnerId, current_sid: &str, now_ms: u64) -> Option<UsageView> {
    load(dir).ok().and_then(|b| b.view(who, current_sid, now_ms))
}

// ---------- 更新 ----------

static SCANNER: Mutex<Option<Scanner>> = Mutex::new(None);
/// 讀帳、改帳、寫帳整段只准一個人做
static BOOK_LOCK: Mutex<()> = Mutex::new(());

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// 子代理的對話檔：`<主檔去掉副檔名>/subagents/agent-*.jsonl`
pub fn subagent_files(main: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(main.with_extension("").join("subagents")) else { return Vec::new() };
    let mut v: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl") && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("agent-"))).collect();
    v.sort();
    v
}

fn read_window(sc: &mut Scanner, main: &Path) -> Result<(FileTokens, FileTokens), String> {
    let m = sc.file_tokens(main).map_err(|e| {
        elog!("[用量合計] 讀不了對話記錄：{e}");
        "讀不到這位夥伴的對話記錄".to_string()
    })?;
    let mut sub = FileTokens::default();
    for f in subagent_files(main) {
        match sc.file_tokens(&f) {
            Ok(t) => sub = sub.plus(&t),
            Err(e) => elog!("[用量合計] 讀不了子代理記錄：{e}"),
        }
    }
    Ok((m, sub))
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
    let read = read_window(sc, transcript);
    let mut book = load(dir)?;
    let old = book.find(who, sid).map(|w| (w.main, w.sub));
    let (main, sub, kept) = match (read, old) {
        // 重新計算讀不到（舊對話檔被清掉了）：原存值照舊，不存也不確認
        (Err(_), Some(_)) if fresh => {
            let mut v = book.view(who, sid, now_ms).ok_or_else(|| "用量紀錄存取失敗".to_string())?;
            v.kept_old = true;
            return Ok(v);
        }
        (Err(e), _) => return Err(e),
        // 讀到的比存的少：各欄取較大，合計不准變小
        (Ok((m, s)), Some((om, os))) => {
            let (m2, s2) = (m.max_with(&om), s.max_with(&os));
            (m2, s2, m2 != m || s2 != s)
        }
        (Ok((m, s)), None) => (m, s, false),
    };
    book.put(who, sid, main, sub, now_ms);
    save(dir, &book)?;
    let mut v = book.view(who, sid, now_ms).ok_or_else(|| "用量紀錄存取失敗".to_string())?;
    v.kept_old = kept;
    Ok(v)
}

/// 「重新計算」：這個視窗的檔整份重讀，把自己那一筆換掉（不疊加）。只算本機
pub fn recalc(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    update(dir, who, sid, transcript, true, now_ms)
}

/// 定期更新：接著上次的位置讀；檔案沒變也算確認過（`confirmed_at_ms` 歸零老化）
pub fn refresh(dir: &Path, who: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    update(dir, who, sid, transcript, false, now_ms)
}

// ---------- 橋每輪巡檢（#2708）----------

/// 巡檢間隔（毫秒）：每輪只讀新增的部分，沒變也算確認過
pub const TICK_MS: u64 = 30_000;

/// 在各設定資料夾的 `projects` 底下找這個對話編號的對話檔（共用 `partner_ops::find_transcript`）
pub fn transcript_in(roots: &[PathBuf], sid: &str) -> Option<PathBuf> {
    roots.iter().find_map(|r| super::partner_ops::find_transcript(&r.join("projects"), sid).map(|(p, _)| p))
}

/// 一個要巡檢的視窗：（夥伴代號、對話編號、壓縮次數）
pub type Target = (PartnerId, String, u32);

/// 對每個視窗接著讀、存帳，回回報名單用的列。讀不到對話檔的視窗略過（log 已寫），其他視窗照做
pub fn refresh_all(dir: &Path, roots: &[PathBuf], targets: &[Target], now_ms: u64) -> Vec<WindowRow> {
    let mut rows = Vec::new();
    for (who, sid, compact) in targets {
        let Some(path) = transcript_in(roots, sid) else {
            elog!("[用量合計] 巡檢找不到對話檔，對話編號長度 {}", sid.len());
            continue;
        };
        if let Err(e) = refresh(dir, who, sid, &path, now_ms) {
            elog!("[用量合計] 巡檢更新失敗：{e}");
            continue;
        }
        if let Some(r) = load(dir).ok().and_then(|b| b.row(who, sid, *compact, now_ms)) {
            rows.push(r);
        }
    }
    rows
}

/// （公布時間, 列）：送出時用公布後經過的秒數把 `age_s` 往後推，資料沒更新就會變老
static PUBLISHED: Mutex<(u64, Vec<WindowRow>)> = Mutex::new((0, Vec::new()));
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
    tokio::task::spawn_blocking(move || {
        let rows = refresh_all(&dir, &crate::usage::real_roots(), &targets, now_ms);
        *lock(&PUBLISHED) = (now_ms, rows);
        RUNNING.store(false, SeqCst);
    });
}

/// 測試用：直接設定公布的列
#[cfg(test)]
pub(crate) fn set_published_for_test(now_ms: u64, rows: Vec<WindowRow>) {
    *lock(&PUBLISHED) = (now_ms, rows);
}

/// 回報名單要帶的列；`age_s` 加上公布之後又過了幾秒（巡檢停了、ASN 卡住，數字就會變老）
pub fn published_rows(now_ms: u64) -> Vec<WindowRow> {
    let g = lock(&PUBLISHED);
    let extra = now_ms.saturating_sub(g.0) / 1000;
    g.1.iter().map(|r| WindowRow { age_s: r.age_s.saturating_add(extra), ..r.clone() }).collect()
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
        let r = b.row(&p, "s1", 2, 1000).unwrap();
        assert_eq!((r.new_tokens, r.output_tokens, r.sub_tokens, r.cache_read_tokens, r.compact), (15, 15, 10, 3, 2));
    }

    #[test]
    fn 沒變也算確認過_age_歸零_數字變了才動更新時間() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(10, 0, 0, 0), FileTokens::default(), 1_000);
        b.put(&p, "s1", ft(10, 0, 0, 0), FileTokens::default(), 61_000);
        assert_eq!(b.windows[0].updated_at_ms, 1_000);
        assert_eq!(b.row(&p, "s1", 0, 61_000).unwrap().age_s, 0);
        assert_eq!(b.row(&p, "s1", 0, 91_000).unwrap().age_s, 30);
        b.confirm(&p, "s1", 100_000);
        assert_eq!(b.row(&p, "s1", 0, 100_000).unwrap().age_s, 0);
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
        let rows = refresh_all(d.path(), &[d.path().join("自訂的設定資料夾")], &[(pid('a'), "sess-none".to_string(), 1)], 1);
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
        let targets = vec![(a.clone(), "sess-aaaa".to_string(), 3), (c.clone(), "sess-gone".to_string(), 9)];
        let rows = refresh_all(d.path(), &[root.clone()], &targets, 5_000);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].session_id.as_str(), rows[0].new_tokens, rows[0].output_tokens, rows[0].cache_read_tokens, rows[0].compact, rows[0].age_s), ("sess-aaaa", 10, 30, 7, 3, 0));
        // 檔案沒變再巡檢：仍算確認過，age_s 從新的時間起算
        let rows = refresh_all(d.path(), &[root], &targets, 65_000);
        assert_eq!(rows[0].age_s, 0);
        assert_eq!(current(d.path(), &a, "sess-aaaa", 95_000).unwrap().age_s, 30);
        assert!(current(d.path(), &c, "sess-gone", 0).is_none());
    }

    #[test]
    fn 公布的列隨時間變老() {
        *lock(&PUBLISHED) = (10_000, vec![WindowRow { session_id: "s".into(), new_tokens: 1, output_tokens: 2, cache_read_tokens: 3, sub_tokens: 0, compact: 0, age_s: 4 }]);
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
}
