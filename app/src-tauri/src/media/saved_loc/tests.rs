use super::*;
use std::cell::RefCell;
use std::sync::{Condvar, Mutex};
use std::time::Instant;

const NOW: i64 = 1_800_000_000;
const DAY: i64 = 86_400;

fn id(n: usize) -> String {
    format!("0000000a-0000-0000-0000-{n:012}")
}

/// 指到暫存資料夾底下、不存在的完整路徑（每個作業系統都算完整路徑）
fn fake_path(n: usize) -> String {
    std::env::temp_dir().join(format!("saved-loc-fake-{n}")).display().to_string()
}

fn ent(n: usize, at: i64) -> Entry {
    Entry { id: id(n), path: Some(fake_path(n)), label: None, uri: None, at }
}

fn table_of(entries: Vec<Entry>) -> Table {
    Table { entries }
}

fn ids_of(t: &Table) -> Vec<String> {
    t.entries.iter().map(|e| e.id.clone()).collect()
}

/// 收集 log 的小工具：回傳的函式把每一行存進傳進來的清單
fn pusher(s: &RefCell<Vec<String>>) -> impl Fn(&str) + '_ {
    move |m| s.borrow_mut().push(m.to_string())
}

fn real_file(dir: &Path, rel: &str) -> PathBuf {
    let p = dir.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(&p, b"x").unwrap();
    p
}

/// 測試用的假「是否已標記為網路下載」：一律回 answer
fn marks(answer: bool) -> Marked {
    Arc::new(move |_: &Path| answer)
}

/// 電腦上「還在原位、副檔名放行」的一列（可直接開啟）
fn here(n: usize) -> SavedState {
    SavedState { id: id(n), state: State::Here, can_open: true, uri: None }
}

// ---------- 記錄與修剪 ----------

#[test]
fn 同一個附件再存一次是覆蓋_路徑與時間換新_原表不動() {
    let t0 = table_of(vec![ent(1, NOW - 10), ent(2, NOW - 5)]);
    let again = Entry { path: Some(fake_path(99)), ..ent(1, NOW) };
    let t1 = upsert(&t0, again, NOW);
    assert_eq!(t1.entries.len(), 2, "同一個編號只留一筆");
    let e = find(&t1, &id(1)).unwrap();
    assert_eq!((e.path.clone(), e.at), (Some(fake_path(99)), NOW));
    assert_eq!(find(&t1, &id(2)).unwrap().at, NOW - 5, "別的附件不受影響");
    assert_eq!(t0.entries.len(), 2);
    assert_eq!(find(&t0, &id(1)).unwrap().at, NOW - 10, "傳進來的表沒被改");
}

#[test]
fn 九十天以內留_超過一秒就修掉() {
    let t = upsert(&table_of(vec![ent(1, NOW - 90 * DAY), ent(2, NOW - 90 * DAY - 1), ent(3, NOW - 1)]), ent(4, NOW), NOW);
    assert_eq!(ids_of(&t), vec![id(1), id(3), id(4)]);
}

#[test]
fn 超過一千筆去掉最舊的() {
    let full = table_of((0..1000).map(|n| ent(n, NOW - 1000 + n as i64)).collect());
    assert_eq!(upsert(&full, ent(1, NOW), NOW).entries.len(), 1000, "一千筆裡覆蓋既有的，筆數不變");
    let t = upsert(&full, ent(5000, NOW), NOW);
    assert_eq!(t.entries.len(), 1000);
    assert!(find(&t, &id(0)).is_none(), "最舊的那筆被修掉");
    assert!(find(&t, &id(1)).is_some() && find(&t, &id(5000)).is_some());
    assert_eq!(full.entries.len(), 1000, "傳進來的表沒被改");
}

#[test]
fn 同一秒存的先加入的算比較舊() {
    let same = table_of((0..1000).map(|n| ent(n, NOW - 5)).collect());
    let t = upsert(&same, ent(5000, NOW - 5), NOW);
    assert!(find(&t, &id(0)).is_none() && find(&t, &id(5000)).is_some());
    assert_eq!(t.entries.len(), 1000);
}

#[test]
fn 先去過期的再看一千筆上限() {
    let mut es: Vec<Entry> = (0..1000).map(|n| ent(n, NOW - 2000 + n as i64)).collect();
    es.extend((1000..1003).map(|n| ent(n, NOW - 91 * DAY)));
    let t = upsert(&table_of(es), ent(5000, NOW), NOW);
    assert_eq!(t.entries.len(), 1000);
    assert!((1000..1003).all(|n| find(&t, &id(n)).is_none()), "過期的都沒了");
    assert!(find(&t, &id(0)).is_none() && find(&t, &id(1)).is_some(), "再去掉最舊的一筆");
}

// ---------- 檔案：讀、寫、壞檔 ----------

#[test]
fn 記錄檔放在傳進來的資料夾_沒有資料夾就不記() {
    let p = table_path(Path::new("some-dir")).unwrap();
    assert_eq!(p.file_name().unwrap(), "saved-locations.json");
    assert_eq!(p.parent().unwrap(), Path::new("some-dir"));
    assert!(table_path(Path::new("")).is_none(), "空路徑不能退成目前資料夾");
}

#[test]
fn 存了之後讀得回來_沒留暫存檔() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(&d.path().join("machine-T")).unwrap();
    let saved = real_file(d.path(), "out/a.pdf");
    let s = RefCell::new(vec![]);
    record_path(&file, &id(1).to_uppercase(), &saved, NOW, &pusher(&s)).unwrap();
    let t = read_table(&file).unwrap();
    assert_eq!(ids_of(&t), vec![id(1)], "編號統一小寫");
    assert_eq!((t.entries[0].path.as_deref(), t.entries[0].label.as_deref(), t.entries[0].at), (saved.to_str(), None, NOW));
    assert!(std::fs::read_dir(file.parent().unwrap()).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
    assert!(s.borrow().is_empty());
}

#[test]
fn 第一次沒有記錄檔_當空表_不留log() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let s = RefCell::new(vec![]);
    assert!(saved_states(&file, &[id(1)], &pusher(&s)).is_empty());
    assert!(s.borrow().is_empty(), "沒有檔不是錯誤，不寫 log");
}

#[test]
fn 壞檔當空表繼續_原文寫進log() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    std::fs::write(&file, "{ not json").unwrap();
    let why = serde_json::from_str::<Table>("{ not json").unwrap_err().to_string();
    let s = RefCell::new(vec![]);
    assert!(saved_states(&file, &[id(1)], &pusher(&s)).is_empty());
    let lines = s.borrow().clone();
    assert_eq!(lines.len(), 1, "不能靜默吞掉：{lines:?}");
    assert!(lines[0].contains(&why), "log 要有原文：{}", lines[0]);
}

#[test]
fn 壞檔之後再存是重新開始_也留log() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    std::fs::write(&file, "\u{0}\u{0}garbage").unwrap();
    let saved = real_file(d.path(), "a.txt");
    let s = RefCell::new(vec![]);
    record_path(&file, &id(1), &saved, NOW, &pusher(&s)).unwrap();
    assert_eq!(ids_of(&read_table(&file).unwrap()), vec![id(1)]);
    assert_eq!(s.borrow().len(), 1, "壞檔的原文要留下");
}

#[test]
fn 讀不到不是壞檔_不拿空表蓋掉既有記錄() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    std::fs::create_dir(&file).unwrap(); // 檔名的位置被資料夾占住：讀得到的是「讀不了」，不是「沒有」也不是「壞」
    let saved = real_file(d.path(), "a.txt");
    let s = RefCell::new(vec![]);
    let err = record_path(&file, &id(1), &saved, NOW, &pusher(&s)).unwrap_err();
    assert!(err.contains("存檔位置"), "{err}");
    assert!(file.is_dir(), "沒有寫、沒有動既有的東西");
    assert!(saved_states(&file, &[id(1)], &pusher(&s)).is_empty());
    assert!(!s.borrow().is_empty(), "讀不了也要留 log");
}

#[test]
fn 寫之前讀不了就不寫_壞了才從空表開始() {
    let s = RefCell::new(vec![]);
    let have = table_of(vec![ent(1, NOW)]);
    assert_eq!(base_for_write(Ok(have.clone()), Path::new("x"), &pusher(&s)).unwrap(), have);
    assert!(s.borrow().is_empty());
    let busy = base_for_write(Err(ReadError::Unreadable("拒絕存取".into())), Path::new("x"), &pusher(&s));
    assert!(busy.unwrap_err().contains("拒絕存取"), "讀不了：不拿空表去蓋，回原文");
    assert!(s.borrow().is_empty(), "回錯的由呼叫端寫 log，這裡不重複寫");
    let bad = base_for_write(Err(ReadError::Corrupt("EOF while parsing".into())), Path::new("x"), &pusher(&s)).unwrap();
    assert!(bad.entries.is_empty());
    assert!(s.borrow().len() == 1 && s.borrow()[0].contains("EOF while parsing"), "壞掉：從空表開始、原文寫 log");
}

#[test]
fn 多個執行緒同時記不會互相蓋掉() {
    let d = tempfile::tempdir().unwrap();
    let file = std::sync::Arc::new(table_path(d.path()).unwrap());
    let saved = std::sync::Arc::new(real_file(d.path(), "a.txt"));
    let hs: Vec<_> = (0..8)
        .map(|t| {
            let (file, saved) = (file.clone(), saved.clone());
            std::thread::spawn(move || {
                for k in 0..10 {
                    record_path(&file, &id(t * 100 + k), &saved, NOW, &|_| {}).unwrap();
                }
            })
        })
        .collect();
    hs.into_iter().for_each(|h| h.join().unwrap());
    assert_eq!(read_table(&file).unwrap().entries.len(), 80);
}

// ---------- 檔案在不在 ----------

#[test]
fn 絕不因為檔案不見而刪筆_搬回來又是在原位() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let saved = real_file(d.path(), "out/報告.pdf");
    let s = RefCell::new(vec![]);
    let log = pusher(&s);
    record_path(&file, &id(1), &saved, NOW, &log).unwrap();
    assert_eq!(saved_states(&file, &[id(1)], &log), vec![here(1)]);
    let away = d.path().join("別處.pdf");
    std::fs::rename(&saved, &away).unwrap();
    assert_eq!(saved_states(&file, &[id(1)], &log), vec![SavedState { id: id(1), state: State::Moved, can_open: false, uri: None }]);
    record_path(&file, &id(2), &away, NOW + 1, &log).unwrap(); // 之後別的存檔也不會把它修掉
    assert!(find(&read_table(&file).unwrap(), &id(1)).is_some(), "記錄還在");
    std::fs::rename(&away, &saved).unwrap();
    assert_eq!(saved_states(&file, &[id(1)], &log), vec![here(1)]);
    assert!(s.borrow().is_empty());
}

#[test]
fn 只回有記錄的_照傳入順序_重複與大小寫只算一次() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let a = real_file(d.path(), "a.txt");
    let b = real_file(d.path(), "b.txt");
    record_path(&file, &id(1), &a, NOW, &|_| {}).unwrap();
    record_path(&file, &id(2), &b, NOW, &|_| {}).unwrap();
    let asked = vec![id(2), id(7), id(1).to_uppercase(), id(2), "".into(), "../x".into()];
    assert_eq!(saved_states(&file, &asked, &|_| {}), vec![here(2), here(1)]);
}

#[test]
fn 沒有路徑的記錄查不準() {
    let es = vec![Entry { path: None, label: Some("下載/ASN/a.pdf".into()), ..ent(1, NOW) }];
    let r = check_exists_with(&es, Arc::new(|_: &Path| true), marks(false), Duration::from_secs(1), &|_| {});
    assert_eq!(r, vec![SavedState { id: id(1), state: State::Unknown, can_open: false, uri: None }]);
}

/// 會卡住的假檢查：路徑裡有 hang 的一律卡到閘門打開；其他的馬上說「在」。記下每個檢查是哪條執行緒做的
struct Gate(Mutex<bool>, Condvar);
impl Gate {
    fn new() -> Arc<Gate> {
        Arc::new(Gate(Mutex::new(false), Condvar::new()))
    }
    fn open(&self) {
        *self.0.lock().unwrap() = true;
        self.1.notify_all();
    }
    fn exists_fn(self: &Arc<Self>, seen: Arc<Mutex<Vec<std::thread::ThreadId>>>) -> Exists {
        let g = self.clone();
        Arc::new(move |p: &Path| {
            seen.lock().unwrap().push(std::thread::current().id());
            if p.to_string_lossy().contains("hang") {
                let mut open = g.0.lock().unwrap();
                while !*open {
                    open = g.1.wait(open).unwrap();
                }
            }
            true
        })
    }
}

fn many(n: usize, hang: impl Fn(usize) -> bool) -> Vec<Entry> {
    (0..n)
        .map(|i| Entry { path: Some(std::env::temp_dir().join(if hang(i) { format!("hang-{i}") } else { format!("ok-{i}") }).display().to_string()), ..ent(i, NOW) })
        .collect()
}

#[test]
fn 每批最多五十筆_各用一條背景執行緒() {
    for (n, batches) in [(1usize, 1usize), (50, 1), (51, 2), (120, 3)] {
        let seen = Arc::new(Mutex::new(vec![]));
        let r = check_exists_with(&many(n, |_| false), Gate::new().exists_fn(seen.clone()), marks(false), Duration::from_secs(5), &|_| {});
        assert_eq!(r.len(), n);
        assert!(r.iter().all(|s| s.state == State::Here));
        let seen = seen.lock().unwrap().clone();
        let me = std::thread::current().id();
        assert!(!seen.contains(&me), "檢查要在背景執行緒做，不能卡住呼叫的人");
        let mut per: std::collections::BTreeMap<_, usize> = Default::default();
        seen.iter().for_each(|t| *per.entry(format!("{t:?}")).or_default() += 1);
        assert_eq!(per.len(), batches, "{n} 筆應分 {batches} 批");
        assert!(per.values().all(|c| *c <= BATCH), "每批最多 {BATCH} 筆：{per:?}");
    }
}

#[test]
fn 有一筆卡住_回得來的照回_沒回來的是不確定_不等太久() {
    let gate = Gate::new();
    // 第 0 批（0..50）：第 1 筆卡住，排在它後面的同批也出不來；第 1 批（50..）不受影響
    let es = many(60, |i| i == 1);
    let s = RefCell::new(vec![]);
    let t0 = Instant::now();
    let r = check_exists_with(&es, gate.exists_fn(Arc::new(Mutex::new(vec![]))), marks(false), Duration::from_millis(300), &pusher(&s));
    let spent = t0.elapsed();
    gate.open(); // 放掉卡住的執行緒，測試結束時不留著
    assert!(spent < Duration::from_millis(1500), "整個查詢 2 秒總逾時，不能被卡住的拖著等：{spent:?}");
    assert_eq!(r.len(), 60);
    assert_eq!(r[0].state, State::Here, "卡住之前的已經回來");
    assert!((1..50).all(|i| r[i].state == State::Unknown), "卡住的與排在後面的是不確定");
    assert!((50..60).all(|i| r[i].state == State::Here), "別批不受影響");
    assert!(r.iter().zip(&es).all(|(a, b)| a.id == b.id), "順序與傳入相同");
    assert_eq!(s.borrow().len(), 1, "有不確定的要留一行 log：{:?}", s.borrow());
}

#[test]
fn 全部都卡住_也只等一次總逾時() {
    let gate = Gate::new();
    let t0 = Instant::now();
    let r = check_exists_with(&many(150, |_| true), gate.exists_fn(Arc::new(Mutex::new(vec![]))), marks(false), Duration::from_millis(300), &|_| {});
    let spent = t0.elapsed();
    gate.open();
    assert!(spent < Duration::from_millis(1500), "三批都卡住，總共也只等一次逾時：{spent:?}");
    assert!(spent >= Duration::from_millis(250), "沒到時限就放棄了：{spent:?}");
    assert_eq!(r.len(), 150);
    assert!(r.iter().all(|s| s.state == State::Unknown));
}

#[test]
fn 預設的逾時是兩秒_每批五十() {
    assert_eq!((CHECK_TIMEOUT, BATCH, MAX_ENTRIES, KEEP_SECS), (Duration::from_secs(2), 50, 1000, 90 * DAY));
}

// ---------- 開資料夾 ----------

#[test]
fn 開啟資料夾只給上一層_檔案不在或沒記錄回白話錯誤() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let saved = real_file(d.path(), "out/b/報告.pdf");
    let s = RefCell::new(vec![]);
    let log = pusher(&s);
    record_path(&file, &id(1), &saved, NOW, &log).unwrap();
    assert_eq!(reveal_dir(&file, &id(1), &log).unwrap(), saved.parent().unwrap());
    assert_eq!(reveal_dir(&file, &id(1).to_uppercase(), &log).unwrap(), saved.parent().unwrap());

    let tmp = d.path().to_string_lossy().to_string();
    std::fs::remove_file(&saved).unwrap();
    let gone = reveal_dir(&file, &id(1), &log).unwrap_err();
    assert_eq!(gone, "找不到這個檔案，可能已被移動或刪除");
    let never = reveal_dir(&file, &id(2), &log).unwrap_err();
    assert_eq!(never, "還沒有存過這個檔案");
    for e in [&gone, &never] {
        assert!(!e.contains(&tmp) && !e.contains("saved-locations"), "畫面上不放路徑與檔名：{e}");
    }
    assert!(reveal_dir(&file, "../../x", &log).is_err());
}

#[test]
fn 開啟資料夾查不準時回稍後再試() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    let saved = real_file(d.path(), "hang/a.txt");
    record_path(&file, &id(1), &saved, NOW, &|_| {}).unwrap();
    let gate = Gate::new();
    let e = reveal_dir_with(&file, &id(1), gate.exists_fn(Arc::new(Mutex::new(vec![]))), Duration::from_millis(200), &|_| {}).unwrap_err();
    gate.open();
    assert_eq!(e, "暫時查不到這個檔案，請稍後再試");
}

#[test]
fn 記錄檔被改成相對路徑_不開() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    std::fs::write(&file, format!("{{\"entries\":[{{\"id\":\"{}\",\"path\":\"a.txt\",\"at\":{NOW}}}]}}", id(1))).unwrap();
    std::fs::write(d.path().join("a.txt"), "x").unwrap();
    let s = RefCell::new(vec![]);
    assert!(reveal_dir(&file, &id(1), &pusher(&s)).is_err(), "相對路徑會依目前資料夾解讀，不能開");
    assert_eq!(s.borrow().len(), 1, "原因要留 log");
}

// ---------- 手機：只有顯示用文字 ----------

#[test]
fn 手機有記錄的一律在_沒有檔案可查() {
    let d = tempfile::tempdir().unwrap();
    let file = table_path(d.path()).unwrap();
    record_label(&file, &id(1), "下載/ASN/報告.pdf", None, NOW, &|_| {}).unwrap();
    let t = read_table(&file).unwrap();
    assert_eq!((t.entries[0].path.clone(), t.entries[0].label.as_deref()), (None, Some("下載/ASN/報告.pdf")));
    let mobile = SavedState { id: id(1), state: State::Here, can_open: false, uri: None };
    assert_eq!(assumed_here(&file, &[id(2), id(1), id(1)], &|_| {}), vec![mobile], "手機一律不能直接開檔案（顯示文字看起來像 pdf 也一樣）");
    assert!(reveal_dir(&file, &id(1), &|_| {}).is_err(), "文字不拿來開任何東西");
}

#[test]
fn 顯示用文字在這裡清理_去控制字元_截斷() {
    assert_eq!(clean_label("下載/ASN/a\n\t.pdf\u{0}\u{7f}"), "下載/ASN/a.pdf");
    assert_eq!(clean_label(&format!("a{}b{}c{}d", '\u{202e}', '\u{2028}', '\u{200b}')), "abcd");
    assert_eq!(clean_label("  前後空白  "), "前後空白");
    let long = clean_label(&"字".repeat(500));
    assert_eq!(long.chars().count(), LABEL_MAX_CHARS, "依字數截斷，不會切到字中間");
    assert!(Entry::with_label(&id(1), " \n\u{0} ", None, NOW).is_err(), "清完是空的不記");
    assert_eq!(Entry::with_label(&id(1), "x\ny", None, NOW).unwrap().label.as_deref(), Some("xy"));
}

#[test]
fn 編號與路徑進表前先檢查() {
    for bad in ["", "   ", "a/b", "..", "a b", &"a".repeat(65), "編號"] {
        assert!(norm_id(bad).is_none(), "{bad}");
        assert!(Entry::with_label(bad, "x", None, NOW).is_err(), "{bad}");
    }
    assert_eq!(norm_id(" ABC-123 ").as_deref(), Some("abc-123"));
    assert!(Entry::at_path(&id(1), Path::new("relative/a.txt"), NOW).is_err(), "相對路徑不收");
    let abs = std::env::temp_dir().join("a.txt");
    let e = Entry::at_path(&id(1), &abs, NOW).unwrap();
    assert_eq!((e.path.as_deref(), e.label, e.at), (abs.to_str(), None, NOW));
}

#[path = "open_tests.rs"]
mod open_tests;
#[path = "uri_tests.rs"]
mod uri_tests;
#[path = "first_dir_tests.rs"]
mod first_dir_tests;
