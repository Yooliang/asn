//! 監看共用紀錄（#2578 P1a-2）：終端服務與監看共用同一個物件，和監看欄位一起存在監看狀態檔（`ledger` 欄）。
//! 內容是「依據事件」：監看名單上的名字為什麼可以拿掉（本人關掉、開窗撤回、改名、正常結束），依發生順序排。
//! 這一版沒有正式碼記事件（下一張才接寫入點），監看也不讀。
//! 監看狀態檔全專案只有這一支真的寫它（唯一出口）：監看走 [`write_state`]、依據事件走 [`WatchLedger`]，
//! 兩邊在同一把鎖裡合併欄位、互不蓋掉。這把鎖是葉子鎖：裡面不拿終端服務的 `inner`、不下終端指令。

use super::mux_watch::{Watch, STATE_FILE};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// 狀態檔裡放依據事件的欄位
const FIELD: &str = "ledger";
/// 這一欄的格式版本；不是這個值就把事件清掉
const VERSION: u32 = 1;
/// 事件最多留幾筆，超過丟最舊
pub const MAX_EVENTS: usize = 200;

/// 一個名字可以從監看名單拿掉的依據。`row` 是終端對照表的列編號
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[allow(dead_code)] // 下一張（P1b）才有正式的記錄端
pub enum Basis {
    Closed { row: String, name: String },
    OpenRolledBack { row: String, name: String },
    Renamed { old: String, new: String },
    Ended { row: String, name: String, code: i32 },
}

/// 一筆依據事件：序號、記下的時間（牆上時間、毫秒）、依據
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub seq: u64,
    pub at: u64,
    pub basis: Basis,
}

/// `ledger` 欄的內容
#[derive(Debug, Serialize, Deserialize)]
struct Data {
    v: u32,
    boot: Option<u64>,
    events: Vec<Event>,
}

impl Default for Data {
    fn default() -> Data {
        Data { v: VERSION, boot: None, events: Vec::new() }
    }
}

#[derive(Debug)]
struct Inner {
    /// 監看欄位（不含 `ledger`）最後一版，事件寫檔時帶上。None＝載入時讀檔出錯、監看還沒寫成功過：事件先只留在記憶體
    watch: Option<Map<String, Value>>,
    data: Data,
    next_seq: u64,
    /// 本人結束 ASN：之後所有寫入都不做
    sealed: bool,
    /// 上一次寫檔失敗了：寫失敗與恢復各只記一次紀錄（監看與事件寫入共用）
    failing: bool,
}

/// 監看共用紀錄
#[derive(Debug)]
pub struct WatchLedger {
    /// 事件落檔的位置；None＝只留在記憶體
    file: Option<PathBuf>,
    inner: Mutex<Inner>,
}

impl WatchLedger {
    fn new(file: Option<PathBuf>, watch: Option<Map<String, Value>>, data: Data) -> WatchLedger {
        let next_seq = data.events.iter().map(|e| e.seq).max().map_or(1, |m| m.saturating_add(1));
        WatchLedger { file, inner: Mutex::new(Inner { watch, data, next_seq, sealed: false, failing: false }) }
    }

    /// 只留在記憶體的版本：不讀檔、事件不落檔
    pub fn memory() -> WatchLedger {
        WatchLedger::new(None, Some(Map::new()), Data::default())
    }

    /// 從工作資料夾的狀態檔載入（不寫檔）。工作資料夾是空路徑＝記憶體版。
    /// 開機時間確定變了就丟掉事件；任一邊未知就保留，而且不用 None 蓋掉已存的開機時間
    pub fn load(work_dir: &Path, boot_now: Option<u64>) -> WatchLedger {
        if work_dir.as_os_str().is_empty() {
            return WatchLedger::memory();
        }
        let file = work_dir.join(STATE_FILE);
        let (watch, stored) = read_state(&file);
        let mut data = parse(stored);
        if data.boot.zip(boot_now).is_some_and(|(a, b)| !crate::bridge::known::same_boot(a, b)) {
            if !data.events.is_empty() {
                elog!("開機時間變了，丟掉 {} 筆監看依據事件", data.events.len());
            }
            data.events.clear();
        }
        data.boot = boot_now.or(data.boot);
        WatchLedger::new(Some(file), watch, data)
    }

    /// 取鎖。這把鎖在結束路徑上：別的執行緒拿著鎖當掉（毒化）也照樣取用，結束流程要走得完
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 加一筆到尾端並在鎖內落檔，回序號
    #[allow(dead_code)] // 下一張（P1b）才有正式的呼叫端
    pub fn record(&self, basis: Basis) -> u64 {
        let mut g = self.lock();
        let seq = g.next_seq;
        g.next_seq = seq.saturating_add(1);
        g.data.events.push(Event { seq, at: crate::heartbeat::now_ms(), basis });
        let over = g.data.events.len().saturating_sub(MAX_EVENTS);
        if over > 0 {
            g.data.events.drain(..over);
            elog!("監看依據事件超過 {MAX_EVENTS} 筆，丟掉最舊的 {over} 筆");
        }
        self.persist(&mut g);
        seq
    }

    /// 撤銷一筆（沒有這個序號就什麼都不做）
    #[allow(dead_code)] // 同上
    pub fn cancel(&self, seq: u64) {
        let mut g = self.lock();
        let before = g.data.events.len();
        g.data.events.retain(|e| e.seq != seq);
        if g.data.events.len() != before {
            self.persist(&mut g);
        }
    }

    /// 目前的事件（只讀，不取走）
    #[allow(dead_code)] // 同上
    pub fn events(&self) -> Vec<Event> {
        self.lock().data.events.clone()
    }

    /// 封存：鎖內設旗標，之後進行中的寫入也不會把檔寫回來。這裡不刪檔，刪檔在 `mux_watch::note_user_quit`
    pub fn seal(&self) {
        self.lock().sealed = true;
    }

    /// 事件這一邊的寫檔：帶上監看欄位最後一版（不動寫入時間）
    fn persist(&self, g: &mut Inner) {
        if g.sealed {
            return;
        }
        let (Some(file), Some(fields)) = (&self.file, &g.watch) else { return };
        let text = compose(fields.clone(), Some(&g.data));
        put(file, text, &mut g.failing);
    }

    /// 監看這一邊的寫檔：帶上目前的事件（記憶體版不帶）。載入時讀檔出錯的，寫成功一次後事件才開始落檔
    fn write_watch(&self, file: &Path, watch: &Watch) -> Option<String> {
        let mut g = self.lock();
        if g.sealed {
            return None;
        }
        let fields: serde_json::Result<Map<String, Value>> = serde_json::to_value(watch).and_then(serde_json::from_value);
        let (fields, text) = match fields {
            Ok(m) => (Some(m.clone()), compose(m, self.file.is_some().then_some(&g.data))),
            Err(e) => (None, Err(e)),
        };
        let (ok, line) = put(file, text, &mut g.failing);
        if let Some(m) = fields {
            if ok || g.watch.is_some() {
                g.watch = Some(m);
            }
        }
        line
    }
}

/// 讀現有的狀態檔，分成（監看欄位, `ledger` 欄）。沒有檔、整份看不懂＝監看欄位是空的；
/// 其他讀取錯誤＝監看欄位 None（不知道裡面是什麼，事件不能拿空的去蓋）
fn read_state(file: &Path) -> (Option<Map<String, Value>>, Option<Value>) {
    match std::fs::read(file) {
        Ok(bytes) => match serde_json::from_slice::<Map<String, Value>>(&bytes) {
            Ok(mut m) => {
                let stored = m.remove(FIELD);
                (Some(m), stored)
            }
            Err(e) => {
                elog!("監看狀態檔看不懂（{:?}），當成空的", e.classify());
                (Some(Map::new()), None)
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Some(Map::new()), None),
        Err(e) => {
            elog!("監看狀態檔讀不到（{:?}），依據事件先只留在記憶體", e.kind());
            (None, None)
        }
    }
}

/// 解 `ledger` 欄；壞掉或版本不認得就清空事件（不影響監看欄位）
fn parse(stored: Option<Value>) -> Data {
    let Some(v) = stored else { return Data::default() };
    match serde_json::from_value::<Data>(v) {
        Ok(d) if d.v == VERSION => return d,
        Ok(d) => elog!("監看依據事件的版本 {} 不認得，事件清空", d.v),
        Err(e) => elog!("監看依據事件看不懂（{:?}），事件清空", e.classify()),
    }
    Data::default()
}

/// 要寫的內容：監看欄位加上 `ledger`（事件是空的、或不落檔就沒有這個鍵）
fn compose(mut fields: Map<String, Value>, data: Option<&Data>) -> serde_json::Result<String> {
    if let Some(d) = data.filter(|d| !d.events.is_empty()) {
        fields.insert(FIELD.to_string(), serde_json::to_value(d)?);
    }
    serde_json::to_string(&fields)
}

/// 監看寫狀態檔的唯一入口（#2578 P1a-1）。`watch_at` 一律蓋成 `now_ms`（牆上時間、毫秒）。
/// 掛了共用紀錄就在它的鎖裡寫（封存後不寫）；沒掛就只寫監看欄位。回這一次記下的那一行（沒記就是 None）
pub fn write_state(file: &Path, watch: &mut Watch, now_ms: u64) -> Option<String> {
    watch.watch_at = Some(now_ms);
    match watch.ledger.clone() {
        Some(ledger) => ledger.write_watch(file, watch),
        None => {
            let text = serde_json::to_string(&*watch);
            put(file, text, &mut watch.write_failing).1
        }
    }
}

/// 全專案唯一真的寫監看狀態檔的地方。呼叫很頻繁，所以寫失敗只在「成功→失敗」那一次記一行、恢復時再記一行；
/// 紀錄只放錯誤種類與系統代碼，不放路徑與內容。回（寫成功了嗎, 這一次記下的那一行）
fn put(file: &Path, text: serde_json::Result<String>, failing: &mut bool) -> (bool, Option<String>) {
    let failed: Option<String> = match text {
        // 監看狀態（看過哪些、斷了哪些、依據事件），掉了下一輪重建：純狀態
        Ok(t) => crate::settings::atomic::write(file, t.as_bytes(), crate::settings::atomic::STATE)
            .err()
            .map(|e| format!("{:?}，系統代碼 {}", e.kind(), e.raw_os_error().map_or_else(|| "無".to_string(), |c| c.to_string()))),
        Err(e) => Some(format!("內容轉不成文字（{:?}）", e.classify())),
    };
    let ok = failed.is_none();
    let was_failing = std::mem::replace(failing, !ok);
    let line = match failed {
        Some(why) if !was_failing => Some(format!("監看狀態檔寫不進去：{why}（恢復前不重複記）")),
        None if was_failing => Some("監看狀態檔已恢復寫入".to_string()),
        _ => None,
    };
    if let Some(l) = &line {
        elog!("{l}");
    }
    (ok, line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::mux_watch::{note_user_quit, pending_split, Observed};
    use std::sync::Arc;

    const BOOT: u64 = 5_000_000;
    /// 缺欄位的狀態檔：沒有 `ledger`
    const OLD: &str = r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"at":0},"last_resume_at":7,"lost":[{"id":"p_00000000000000000002","label":"乙"}],"lost_at":1000,"exited":[]}"#;

    fn closed(name: &str) -> Basis {
        Basis::Closed { row: "1".into(), name: name.into() }
    }

    fn obs(name: &str) -> Observed {
        Observed { live: Some((100, 20_000_000)), partners: vec![name.into()], ..Default::default() }
    }

    fn saved(f: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap()
    }

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        (d, f)
    }

    #[test]
    fn _2578_p1_事件寫入就落檔_重開讀得回_順序照發生() {
        let (d, f) = setup();
        let l = WatchLedger::load(d.path(), Some(BOOT));
        assert!(!f.exists(), "載入不寫檔");
        assert_eq!(l.record(closed("甲")), 1);
        assert_eq!(saved(&f)["ledger"]["events"].as_array().map(Vec::len), Some(1), "記一筆就落檔");
        l.record(Basis::Renamed { old: "乙".into(), new: "丙".into() });
        l.record(Basis::Ended { row: "3".into(), name: "丁".into(), code: -1 });
        l.record(Basis::OpenRolledBack { row: "4".into(), name: "戊".into() });
        let v = saved(&f);
        assert_eq!((v["ledger"]["v"].as_u64(), v["ledger"]["boot"].as_u64()), (Some(1), Some(BOOT)));
        let kinds: Vec<&str> = v["ledger"]["events"].as_array().unwrap().iter().filter_map(|e| e["basis"]["kind"].as_str()).collect();
        assert_eq!(kinds, ["closed", "renamed", "ended", "open_rolled_back"]);
        assert_eq!((v["ledger"]["events"][2]["basis"]["row"].as_str(), v["ledger"]["events"][2]["basis"]["code"].as_i64()), (Some("3"), Some(-1)));
        let again = WatchLedger::load(d.path(), Some(BOOT));
        assert_eq!(again.events(), l.events());
        assert_eq!(again.record(closed("己")), 5, "序號從現存最大值接下去");
        for seq in 1..=5 {
            again.cancel(seq);
        }
        assert!(again.events().is_empty() && saved(&f).get("ledger").is_none(), "事件空的就沒有這個鍵");
        assert_eq!(WatchLedger::load(d.path(), Some(BOOT)).record(closed("庚")), 1, "空的從 1 開始");
    }

    #[test]
    fn _2578_p1_監看存檔與事件寫入互不蓋() {
        let (d, f) = setup();
        let l = Arc::new(WatchLedger::load(d.path(), None));
        let mut w = Watch::default();
        w.attach(l.clone());
        let check = |name: &str, at: u64, events: usize| {
            let v = saved(&f);
            assert_eq!((v["seen"]["partners"][0]["label"].as_str(), v["watch_at"].as_u64()), (Some(name), Some(at)), "{v}");
            assert_eq!(v["ledger"]["events"].as_array().map_or(0, Vec::len), events, "{v}");
        };
        w.tick(&obs("甲"), 0);
        write_state(&f, &mut w, 1_000);
        check("甲", 1_000, 0);
        l.record(closed("子"));
        check("甲", 1_000, 1);
        w.tick(&obs("乙"), 2_000);
        write_state(&f, &mut w, 2_000);
        check("乙", 2_000, 1);
        l.record(closed("丑"));
        check("乙", 2_000, 2);
    }

    #[test]
    fn _2578_p1_只寫事件不會讓舊名單變新鮮() {
        let (d, f) = setup();
        let mut w = Watch::default();
        w.tick(&obs("甲"), 0);
        write_state(&f, &mut w, 1_000_000);
        WatchLedger::load(d.path(), None).record(closed("子"));
        assert_eq!(saved(&f)["watch_at"].as_u64(), Some(1_000_000));
        assert_eq!(pending_split(&f, 1_001_000).1, ["甲"], "前提：監看欄位還在");
        assert!(pending_split(&f, 1_600_000).1.is_empty());
    }

    #[test]
    fn _2578_p1_換開機丟事件_誤差內保留_開機時間未知保留() {
        let (d, f) = setup();
        WatchLedger::load(d.path(), Some(BOOT)).record(closed("甲"));
        let before = std::fs::read_to_string(&f).unwrap();
        let tolerance = crate::bridge::known::BOOT_TOLERANCE_MS;
        let count = |boot: Option<u64>| WatchLedger::load(d.path(), boot).events().len();
        assert_eq!((count(Some(BOOT + tolerance)), count(Some(BOOT + tolerance + 1)), count(None)), (1, 0, 1));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), before, "載入不寫檔");
        WatchLedger::load(d.path(), None).record(closed("乙"));
        assert_eq!(saved(&f)["ledger"]["boot"].as_u64(), Some(BOOT), "未知不蓋掉已存的");
        // 存的那邊未知：保留
        let (d2, _) = setup();
        WatchLedger::load(d2.path(), None).record(closed("丙"));
        assert_eq!(WatchLedger::load(d2.path(), Some(BOOT)).events().len(), 1);
    }

    #[test]
    fn _2578_p1_舊格式與壞_ledger_欄_事件清空_監看欄位照用() {
        let good = r#"{"seq":9,"at":1,"basis":{"kind":"closed","row":"1","name":"甲"}}"#;
        let bad = [
            "5".to_string(),
            format!(r#"{{"v":2,"boot":null,"events":[{good}]}}"#),
            r#"{"v":1,"boot":null,"events":[{"seq":1}]}"#.to_string(),
        ];
        let mut texts = vec![OLD.to_string()];
        texts.extend(bad.iter().map(|b| format!(r#"{},"ledger":{b}}}"#, OLD.trim_end_matches('}'))));
        for text in texts {
            let (d, f) = setup();
            std::fs::write(&f, &text).unwrap();
            assert_eq!(pending_split(&f, 2_000).0, ["乙"], "前提：監看照樣讀得進：{text}");
            let l = WatchLedger::load(d.path(), None);
            assert!(l.events().is_empty(), "{text}");
            assert_eq!(l.record(closed("丙")), 1);
            let v = saved(&f);
            assert_eq!((v["lost"][0]["label"].as_str(), v["last_resume_at"].as_u64()), (Some("乙"), Some(7)), "{v}");
        }
        // 對照：版本對的那一份讀得進
        let (d, f) = setup();
        std::fs::write(&f, format!(r#"{{"ledger":{{"v":1,"boot":null,"events":[{good}]}}}}"#)).unwrap();
        assert_eq!(WatchLedger::load(d.path(), None).record(closed("丙")), 10);
        // 整份看不懂：監看欄位當空的，事件照樣落檔，監看讀得進
        std::fs::write(&f, "壞掉").unwrap();
        WatchLedger::load(d.path(), None).record(closed("丁"));
        assert_eq!(saved(&f).as_object().map(Map::len), Some(1));
        assert!(!Watch::load(&f, None).has_record());
    }

    #[test]
    fn _2578_p1_讀檔出別的錯_事件先留記憶體_監看寫成功一次才一起落檔() {
        let (d, f) = setup();
        // 狀態檔的位置是個資料夾：讀得到錯，而且不是「沒有這個檔」
        std::fs::create_dir(&f).unwrap();
        assert!(std::fs::read(&f).is_err_and(|e| e.kind() != std::io::ErrorKind::NotFound), "前提");
        let l = Arc::new(WatchLedger::load(d.path(), None));
        let mut w = Watch::default();
        w.attach(l.clone());
        w.tick(&obs("甲"), 0);
        assert!(write_state(&f, &mut w, 1).is_some(), "前提：這次寫不進去");
        std::fs::remove_dir(&f).unwrap();
        l.record(closed("子"));
        assert!(!f.exists() && l.events().len() == 1, "監看還沒寫成功過：只留記憶體");
        write_state(&f, &mut w, 2);
        assert_eq!((saved(&f)["watch_at"].as_u64(), saved(&f)["ledger"]["events"].as_array().map(Vec::len)), (Some(2), Some(1)));
        l.record(closed("丑"));
        assert_eq!(saved(&f)["ledger"]["events"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn _2578_p1_事件寫入失敗和監看共用同一個狀態_只記一次() {
        let d = tempfile::tempdir().unwrap();
        let work = d.path().join("work");
        let f = work.join(STATE_FILE);
        let l = Arc::new(WatchLedger::load(&work, None));
        let mut w = Watch::default();
        w.attach(l.clone());
        std::fs::write(&work, "x").unwrap(); // 上一層是一般檔案：一定寫不進去
        l.record(closed("甲"));
        assert!(l.lock().failing, "事件寫入失敗也記狀態");
        assert_eq!(write_state(&f, &mut w, 1), None, "事件那邊記過了，不重複");
        std::fs::remove_file(&work).unwrap();
        assert!(write_state(&f, &mut w, 2).is_some_and(|line| line.contains("已恢復")));
    }

    #[test]
    fn _2578_p1_記憶體版與空工作資料夾不寫事件() {
        let here = std::env::current_dir().unwrap().join(STATE_FILE);
        let existed = here.exists();
        for l in [WatchLedger::memory(), WatchLedger::load(Path::new(""), Some(BOOT))] {
            assert!(l.file.is_none());
            l.record(closed("甲"));
            assert_eq!(l.events().len(), 1);
            // 掛到監看上：監看照寫指定的檔，事件不落檔；封存之後兩者都不寫
            let (_d, f) = setup();
            let l = Arc::new(l);
            let mut w = Watch::default();
            w.attach(l.clone());
            w.tick(&obs("乙"), 0);
            write_state(&f, &mut w, 1);
            assert!(saved(&f)["seen"].is_object() && saved(&f).get("ledger").is_none(), "{}", saved(&f));
            l.seal();
            std::fs::remove_file(&f).unwrap();
            write_state(&f, &mut w, 2);
            assert!(!f.exists());
        }
        assert_eq!(here.exists(), existed, "不能寫到目前目錄");
    }

    #[test]
    fn _2578_p1_本人結束後不再寫回() {
        let (d, f) = setup();
        let l = Arc::new(WatchLedger::load(d.path(), None));
        let mut w = Watch::default();
        w.attach(l.clone());
        write_state(&f, &mut w, 1);
        assert!(f.exists(), "前提");
        note_user_quit(d.path(), Some(&l));
        assert!(!f.exists());
        assert_eq!(write_state(&f, &mut w, 2), None, "進行中那一輪的監看寫入");
        let seq = l.record(closed("甲"));
        l.cancel(seq);
        assert!(!f.exists());
        // 記憶體版或取不到終端服務：照樣刪檔
        for ledger in [Some(WatchLedger::memory()), None] {
            std::fs::write(&f, OLD).unwrap();
            note_user_quit(d.path(), ledger.as_ref());
            assert!(!f.exists());
        }
    }

    #[test]
    fn _2578_p1_事件超過上限丟最舊() {
        let l = WatchLedger::memory();
        for _ in 0..MAX_EVENTS + 5 {
            l.record(closed("甲"));
        }
        let e = l.events();
        assert_eq!((e.len(), e.first().map(|e| e.seq), e.last().map(|e| e.seq)), (200, Some(6), Some(205)));
    }

    #[test]
    fn _2578_p1_同一次執行內撤銷後序號不重用() {
        let l = WatchLedger::memory();
        assert_eq!(l.record(closed("甲")), 1, "前提");
        l.cancel(1);
        assert!(l.events().is_empty(), "前提：撤掉了，現存最大值回到沒有");
        assert_eq!(l.record(closed("乙")), 2);
    }

    #[test]
    fn _2578_p1_鎖毒化後照樣能記能封存() {
        let l = WatchLedger::memory();
        let crashed: Result<(), _> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = l.lock();
            panic!("拿著鎖當掉");
        }));
        assert!(crashed.is_err() && l.inner.is_poisoned(), "前提：鎖毒化了");
        assert_eq!(l.record(closed("甲")), 1);
        l.seal();
        assert!(l.lock().sealed);
    }

    #[test]
    fn _2578_p1_守門_丟掉事件的兩個分支要記紀錄() {
        use crate::settings::src_scan::{prod_source_of, strip_comments};
        let src = strip_comments(&prod_source_of("launch/watch_ledger.rs", include_str!("watch_ledger.rs").replace("\r\n", "\n")));
        // 切出分支本體：到同一層（8 格）的右大括號為止
        let branch = |head: &str| src.split(head).nth(1).expect(head).split("\n        }\n").next().unwrap().to_string();
        let reboot = branch("!crate::bridge::known::same_boot(a, b)) {");
        let log = reboot.find("elog!(\"開機時間變了，丟掉 {} 筆監看依據事件\", data.events.len());").expect("換開機丟事件要記");
        assert!(log < reboot.find("data.events.clear();").expect("清事件"), "清掉之前記，筆數才對");
        let over = branch("if over > 0 {");
        assert!(over.contains("g.data.events.drain(..over);"), "前提：切到丟最舊的分支：{over}");
        assert!(over.contains("elog!(\"監看依據事件超過 {MAX_EVENTS} 筆，丟掉最舊的 {over} 筆\");"), "超過上限丟事件要記：{over}");
    }

    /// 監看狀態檔只有一個地方真的寫它。掃所有出現 `STATE_FILE` 這個詞的正式碼檔（別的檔 `use` 之後用裸名寫檔也抓得到）
    #[test]
    fn _2578_p1_守門_監看狀態檔只有一支寫檔函式() {
        use crate::settings::src_scan::{prod_files, strip_comments};
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let files: std::collections::BTreeMap<String, String> = prod_files(&root).into_iter().map(|(rel, prod)| (rel, strip_comments(&prod))).collect();
        let having = |needle: &str| -> Vec<String> { files.iter().filter(|(_, p)| p.contains(needle)).map(|(r, _)| r.clone()).collect() };
        let words = |p: &str| p.split(|c: char| !(c.is_alphanumeric() || c == '_')).filter(|w| *w == "STATE_FILE").count();
        let prod = |rel: &str| files.get(rel).map(String::as_str).expect("掃得到這支檔");
        // 檔名字樣只宣告在監看那一支
        assert_eq!(having(STATE_FILE), ["launch/mux_watch.rs"]);
        let named: Vec<&str> = files.iter().filter(|(_, p)| words(p) > 0).map(|(r, _)| r.as_str()).collect();
        // term_crash_exit_tests.rs 是測試碼（term.rs 用 include! 掛進測試模組，掃描器認不出來）
        assert_eq!(named, ["bridge/core/mux_notice.rs", "device/node_rotate.rs", "launch/mux_watch.rs", "launch/stuck_prompt.rs", "launch/term/watch.rs", "launch/term_crash_exit_tests.rs", "launch/watch_ledger.rs", "launch/wezterm_fetch.rs", "launch/wezterm_fetch/fail_state.rs"], "多了用到這個詞的檔：確認它沒有寫監看狀態檔再登記");
        // 同名常數：指的是別的檔
        // wezterm_fetch.rs 切開後，常數搬到 wezterm_fetch/fail_state.rs（本檔只剩重新匯出那一行用到這個詞）
        for rel in ["device/node_rotate.rs", "launch/stuck_prompt.rs", "launch/wezterm_fetch/fail_state.rs"] {
            assert!(prod(rel).contains("const STATE_FILE: &str = ") && !prod(rel).contains("mux_watch"), "{rel}");
        }
        let term_all: String = files.iter().filter(|(r, _)| r.as_str() == "launch/term.rs" || r.starts_with("launch/term/")).map(|(_, p)| p.as_str()).collect::<Vec<_>>().join("
");
        let term = term_all.as_str();
        assert_eq!(words(term), term.matches("stuck_prompt::STATE_FILE").count(), "term.rs 只用畫面停住那一個");
        let reader = prod("bridge/core/mux_notice.rs");
        assert!(!reader.contains("atomic::write") && !reader.contains("fs::write"), "收發室只讀");
        // 監看那一支只剩兩個通知檔自己寫
        // mux_watch.rs 切成 mux_watch/ 底下的子模組後，寫兩個通知檔的 queue_blind／queue_notice 在 blind_notice.rs
        let watch_all = [prod("launch/mux_watch.rs"), prod("launch/mux_watch/blind_notice.rs")].join("\n");
        let watch = watch_all.as_str();
        assert!(!watch.contains("fn save(") && !watch.contains("fn write_state("), "舊的寫法不能加回來");
        assert_eq!(watch.matches("atomic::write(").count(), 2);
        assert!(watch.contains("atomic::write(&work_dir.join(BLIND_FILE)") && watch.contains("atomic::write(&work_dir.join(NOTICE_FILE)"));
        let own = prod("launch/watch_ledger.rs");
        assert_eq!(own.matches("atomic::write(").count(), 1);
        let body = |head: &str| own.split(head).nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body("fn put(").contains("atomic::write(file, "));
        assert!(body("pub fn write_state(").contains("watch.watch_at = Some(now_ms);"));
        for p in [watch, own] {
            assert!(!p.contains("fs::write") && !p.contains("File::create") && !p.contains("OpenOptions"));
        }
        // 一輪裡拿到狀態檔路徑只用來交給它
        let round = prod("launch/mux_round.rs");
        assert_eq!(round.matches("ctx.state_file").count(), 3);
        assert_eq!(round.matches("write_state(ctx.state_file, w, now)").count(), 3);
    }

    #[test]
    fn _2578_p1_守門_認領前掛上紀錄_監看用同一個_結束時封存() {
        let src = |rel: &str, text: &str| crate::settings::src_scan::prod_source_of(rel, text.replace("\r\n", "\n"));
        let term = src("launch/term.rs", crate::settings::src_scan::module_source("launch/term.rs"));
        let body = |text: &str, head: &str| text.split(head).nth(1).expect(head).split("\n}\n").next().unwrap().to_string();
        // 兩個參數同型別，傳反編譯擋不下來：呼叫端與載入端都比對完整引數
        let lib = src("lib.rs", crate::settings::src_scan::module_source("lib.rs"));
        assert!(lib.contains(concat!("Arc::new(launch::term::", "live(&term_data_dir, &work_dir));")));
        let live = body(&term, "pub fn live(data_dir: &Path, work_dir: &Path) -> LiveTerms {");
        let gate = live.find("if cfg!(test) || std::env::args().any(|a| a == \"--shot\") {").expect("測試與截圖模式");
        let memory = live.find("WatchLedger::memory()").expect("記憶體版");
        let load = live.find("} else {\n        super::watch_ledger::WatchLedger::load(work_dir, super::auto_resume::boot_ms(crate::heartbeat::now_ms()))").expect("正式啟動從工作資料夾載入");
        assert!(gate < memory && memory < load);
        let with = body(&term, "fn live_with(");
        let attach = with.find("svc.set_watch_ledger(ledger);").expect("掛上紀錄");
        assert!(attach < with.find("svc.reclaim()").unwrap() && attach < with.find("stop_if_empty(").unwrap(), "要早於認回與啟動收空服務");
        let watch = src("launch/mux_watch.rs", crate::settings::src_scan::module_source("launch/mux_watch.rs"));
        let start = body(&watch, "pub fn start(terms");
        let attach = start.find("w.attach(terms.watch_ledger());").expect("監看用終端服務那一個");
        assert!(start.find("Watch::load(&file, ").unwrap() < attach && attach < start.find("loop {").unwrap());
        let quit = body(&lib, "fn quit_app(");
        assert!(quit.contains("app.try_state::<Arc<launch::term::LiveTerms>>().map(|t| t.watch_ledger())"));
        assert!(quit.contains("launch::mux_watch::note_user_quit(&app.state::<App>().work_dir, ledger.as_deref());"));
        let note = body(&watch, "pub fn note_user_quit(");
        assert!(note.find("l.seal();").expect("封存") < note.find("remove_file(").expect("刪檔"));
        assert!(note.contains("elog!(\"結束時監看狀態檔刪不掉：{:?}\", e.kind());"), "刪不掉要記");
        // 刪檔只有結束那一處：共用紀錄這一支不刪
        let own = src("launch/watch_ledger.rs", include_str!("watch_ledger.rs"));
        assert!(own.contains("pub fn seal(&self) {") && !own.contains("remove_file"), "刪檔只留在 note_user_quit");
    }
}
