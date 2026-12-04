//! 夥伴累積 token 合計（#2708）：每個視窗一筆（鍵＝夥伴代號＋對話編號），合計＝各視窗相加。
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
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const FILE_NAME: &str = "usage-totals.json";

/// 一個視窗的帳
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WindowUsage {
    pub partner_id: String,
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
    /// 鍵：`<夥伴代號>/<對話編號>`
    #[serde(default)]
    pub windows: BTreeMap<String, WindowUsage>,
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
    pub updated_at_ms: u64,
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

fn key_of(partner: &PartnerId, sid: &str) -> String {
    format!("{partner}/{sid}")
}

impl Book {
    /// 放進（或換掉）一個視窗的數字。`confirmed_at_ms` 一定更新；`updated_at_ms` 只在數字真的變了才動
    pub fn put(&mut self, partner: &PartnerId, sid: &str, main: FileTokens, sub: FileTokens, now_ms: u64) {
        let w = self.windows.entry(key_of(partner, sid)).or_default();
        let changed = w.main != main || w.sub != sub || w.updated_at_ms == 0;
        w.partner_id = partner.to_string();
        w.session_id = sid.to_string();
        w.main = main;
        w.sub = sub;
        w.confirmed_at_ms = now_ms;
        if changed {
            w.updated_at_ms = now_ms;
        }
    }

    /// 只確認（檔案大小沒變）：資料不老化
    pub fn confirm(&mut self, partner: &PartnerId, sid: &str, now_ms: u64) {
        if let Some(w) = self.windows.get_mut(&key_of(partner, sid)) {
            w.confirmed_at_ms = now_ms;
        }
    }

    /// 這位夥伴的合計；`current_sid`＝目前的視窗（本視窗／之前的視窗從這裡分）。一筆都沒有回 None
    pub fn view(&self, partner: &PartnerId, current_sid: &str) -> Option<UsageView> {
        let mine: Vec<&WindowUsage> = self.windows.values().filter(|w| w.partner_id == partner.to_string()).collect();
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
        Some(UsageView { total: here.saturating_add(before), here, before, sub, cache_read: cr, updated_at_ms: up })
    }

    /// 回報名單用的一列（這個視窗還沒有帳就 None）
    pub fn row(&self, partner: &PartnerId, sid: &str, compact: u32, now_ms: u64) -> Option<WindowRow> {
        let w = self.windows.get(&key_of(partner, sid))?;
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
pub fn current(dir: &Path, partner: &PartnerId, current_sid: &str) -> Option<UsageView> {
    load(dir).ok().and_then(|b| b.view(partner, current_sid))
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

fn update(dir: &Path, partner: &PartnerId, sid: &str, transcript: &Path, fresh: bool, now_ms: u64) -> Result<UsageView, String> {
    let _w = lock(&BOOK_LOCK);
    let mut g = lock(&SCANNER);
    let sc = g.get_or_insert_with(Scanner::default);
    if fresh {
        sc.forget(transcript);
        for f in subagent_files(transcript) {
            sc.forget(&f);
        }
    }
    let (main, sub) = read_window(sc, transcript)?;
    let mut book = load(dir)?;
    book.put(partner, sid, main, sub, now_ms);
    save(dir, &book)?;
    book.view(partner, sid).ok_or_else(|| "用量紀錄存取失敗".to_string())
}

/// 「重新計算」：這個視窗的檔整份重讀，把自己那一筆換掉（不疊加）。只算本機
pub fn recalc(dir: &Path, partner: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    update(dir, partner, sid, transcript, true, now_ms)
}

/// 定期更新：接著上次的位置讀；檔案沒變也算確認過（`confirmed_at_ms` 歸零老化）
pub fn refresh(dir: &Path, partner: &PartnerId, sid: &str, transcript: &Path, now_ms: u64) -> Result<UsageView, String> {
    update(dir, partner, sid, transcript, false, now_ms)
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
            r#"{{"type":"assistant","timestamp":"2026-12-05T01:00:00.000Z","requestId":"r_{id}","message":{{"id":"m_{id}","model":"claude-sonnet-5-5","usage":{{"input_tokens":{i},"output_tokens":{o},"cache_creation_input_tokens":{cc},"cache_read_input_tokens":{cr}}}}}}}"#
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
        let v1 = b.view(&p, "s1").unwrap();
        assert_eq!((v1.total, v1.here, v1.before), (60, 60, 0));
        b.put(&p, "s2", ft(1, 2, 3, 0), FileTokens::default(), 2000);
        let v2 = b.view(&p, "s2").unwrap();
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
        assert_eq!(b.view(&p, "s1").unwrap().total, 63);
        assert_eq!(b.windows.len(), 1);
    }

    #[test]
    fn 鍵是夥伴代號_兩位互不影響() {
        let (a, c) = (pid('a'), pid('c'));
        let mut b = Book::default();
        b.put(&a, "s1", ft(10, 0, 0, 0), FileTokens::default(), 1);
        b.put(&c, "s1", ft(5, 0, 0, 0), FileTokens::default(), 1);
        assert_eq!(b.view(&a, "s1").unwrap().total, 10);
        assert_eq!(b.view(&c, "s1").unwrap().total, 5);
        assert!(b.view(&pid('d'), "s1").is_none());
    }

    #[test]
    fn 子代理一起加_另列其中子代理() {
        let p = pid('a');
        let mut b = Book::default();
        b.put(&p, "s1", ft(10, 10, 0, 1), ft(5, 5, 0, 2), 1);
        let v = b.view(&p, "s1").unwrap();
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
        assert_eq!(b.windows["p_aaaaaaaaaaaaaaaaaaaa/s1"].updated_at_ms, 1_000);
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
        assert_eq!(current(d.path(), &p, "s1").unwrap().total, 6);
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
        assert_eq!((v.total, v.updated_at_ms), (160, 4000));
    }

    #[test]
    fn 檔案變短就重來_重算不疊加_子代理檔一起加() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("s1.jsonl");
        let p = pid('a');
        write_lines(&f, &[line("a", 100, 0, 0, 0), line("b", 100, 0, 0, 0)], true);
        assert_eq!(recalc(d.path(), &p, "s1", &f, 1).unwrap().total, 200);
        write_lines(&f, &[line("c", 5, 0, 0, 0)], true);
        assert_eq!(refresh(d.path(), &p, "s1", &f, 2).unwrap().total, 5, "變短＝被換掉，從頭算");
        let sub = d.path().join("s1").join("subagents").join("agent-x.jsonl");
        write_lines(&sub, &[line("z", 40, 10, 0, 99)], true);
        let v = recalc(d.path(), &p, "s1", &f, 3).unwrap();
        assert_eq!((v.total, v.sub, v.cache_read), (55, 50, 99));
        assert_eq!(recalc(d.path(), &p, "s1", &f, 4).unwrap().total, 55, "再算一次不疊加");
    }

    #[test]
    fn 讀不到對話檔回白話_不寫入帳() {
        let d = tempfile::tempdir().unwrap();
        let e = recalc(d.path(), &pid('a'), "nope", &d.path().join("nope.jsonl"), 1).unwrap_err();
        assert!(e.contains("對話記錄") && !e.contains("jsonl"), "{e}");
        assert!(!d.path().join(FILE_NAME).exists());
    }
}
