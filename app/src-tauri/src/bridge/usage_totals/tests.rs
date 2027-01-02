use super::*;

static ROUND_TEST: Mutex<()> = Mutex::new(());

pub(super) fn one_round() -> std::sync::MutexGuard<'static, ()> {
    ROUND_TEST.lock().unwrap_or_else(|e| e.into_inner())
}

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
    let r = b.row(&p, "s1", Some(2), false, 1000).unwrap();
    assert_eq!((r.new_tokens, r.output_tokens, r.sub_tokens, r.cache_read_tokens, r.compact), (15, 15, 10, 3, Some(2)));
    assert!(!r.compact_none && serde_json::to_value(&r).unwrap().get("compact_none").is_none(), "#5083 Claude 列不帶標記，舊列形狀不變");
}

#[test]
fn 沒變也算確認過_age_歸零_數字變了才動更新時間() {
    let p = pid('a');
    let mut b = Book::default();
    b.put(&p, "s1", ft(10, 0, 0, 0), FileTokens::default(), 1_000);
    b.put(&p, "s1", ft(10, 0, 0, 0), FileTokens::default(), 61_000);
    assert_eq!(b.windows[0].updated_at_ms, 1_000);
    assert_eq!(b.row(&p, "s1", Some(0), false, 61_000).unwrap().age_s, 0);
    assert_eq!(b.row(&p, "s1", Some(0), false, 91_000).unwrap().age_s, 30);
    b.confirm(&p, "s1", 100_000);
    assert_eq!(b.row(&p, "s1", Some(0), false, 100_000).unwrap().age_s, 0);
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
    let _round = one_round();
    let d = tempfile::tempdir().unwrap();
    let rows = refresh_all(d.path(), &[d.path().join("自訂的設定資料夾")], &Default::default(), &[(pid('a'), "sess-none".to_string(), Some(1))], 1);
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
    let _round = one_round();
    let d = tempfile::tempdir().unwrap();
    let root = d.path().join("cfg");
    let (a, c) = (pid('a'), pid('c'));
    write_lines(&root.join("projects").join("proj").join("sess-aaaa.jsonl"), &[line("a", 30, 10, 0, 7)], true);
    let targets = vec![(a.clone(), "sess-aaaa".to_string(), Some(3)), (c.clone(), "sess-gone".to_string(), Some(9))];
    let rows = refresh_all(d.path(), &[root.clone()], &Default::default(), &targets, 5_000);
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].session_id.as_str(), rows[0].new_tokens, rows[0].output_tokens, rows[0].cache_read_tokens, rows[0].compact, rows[0].age_s), ("sess-aaaa", 10, 30, 7, Some(3), 0));
    let rows = refresh_all(d.path(), &[root], &Default::default(), &targets, 65_000);
    assert_eq!(rows[0].age_s, 0);
    assert_eq!(current(d.path(), &a, "sess-aaaa", 95_000).unwrap().age_s, 30);
    assert!(current(d.path(), &c, "sess-gone", 0).is_none());
}

#[test]
fn 公布的列隨時間變老() {
    let d = tempfile::tempdir().unwrap();
    publish(d.path(), 10_000, vec![WindowRow { session_id: "s".into(), new_tokens: 1, output_tokens: 2, cache_read_tokens: 3, sub_tokens: 0, compact: Some(0), age_s: 4, custom_config: None, compact_none: false }]);
    assert_eq!(published_rows(d.path(), 10_000)[0].age_s, 4);
    assert_eq!(published_rows(d.path(), 70_000)[0].age_s, 64);
}

#[test]
fn 兩個資料夾各自公布_另一邊巡檢完不會蓋掉這邊的列與版本() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let row = |sid: &str| WindowRow { session_id: sid.into(), new_tokens: 1, output_tokens: 2, cache_read_tokens: 0, sub_tokens: 0, compact: Some(0), age_s: 0, custom_config: None, compact_none: false };
    assert_eq!(published_gen(a.path()), 0, "還沒公布過");
    assert!(published_rows(a.path(), 0).is_empty());
    publish(a.path(), 1_000, vec![row("sess-甲")]);
    let gen_a = published_gen(a.path());
    publish(b.path(), 2_000, vec![]);
    publish(b.path(), 3_000, vec![row("sess-乙")]);
    assert_eq!(published_gen(a.path()), gen_a, "乙那邊巡檢了兩輪，甲的版本不動");
    assert_eq!(published_rows(a.path(), 1_000).iter().map(|r| r.session_id.as_str()).collect::<Vec<_>>(), ["sess-甲"]);
    assert_eq!(published_rows(b.path(), 3_000)[0].session_id, "sess-乙");
    publish(a.path(), 4_000, vec![]);
    assert_eq!(published_gen(a.path()), gen_a + 1, "甲自己巡檢才換新一輪");
}

#[test]
fn 巡檢間隔與不重疊() {
    assert!(!tick_due(10_000, 0, false), "不到間隔不跑");
    assert!(tick_due(TICK_MS, 0, false));
    assert!(!tick_due(TICK_MS * 5, 0, true), "上一輪還在跑就不開新的");
    assert!(tick_due(TICK_MS, TICK_MS * 900, false), "時間往回調，不等時鐘追上（#8734）");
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
        refresh_targets(sc, book, &[root.clone()], &Default::default(), &Default::default(), t, 1, told, cached, &mut newly);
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
    refresh_targets(&mut sc, &mut book, &[root.clone()], &Default::default(), &Default::default(), &t, 1, &mut told, &mut cached, &mut newly);
    assert!(cached.contains_key("sess-aaaa"));
    refresh_targets(&mut sc, &mut book, &[root], &Default::default(), &Default::default(), &[], 2, &mut told, &mut cached, &mut newly);
    assert!(cached.is_empty(), "視窗不在了：快取記錄清掉");
    assert_eq!(sc.cached_files(), 0, "掃描器裡的快取也要清掉");
    assert_eq!(book.windows.len(), 1, "之前的視窗的合計要留著");
    assert!(sc.file_tokens(&f).is_ok(), "清掉快取後還能重新讀");
}

#[test]
fn 一輪只讀一次帳_存一次() {
    let _round = one_round();
    let d = tempfile::tempdir().unwrap();
    let root = d.path().join("cfg");
    let (a, c) = (pid('a'), pid('c'));
    write_lines(&root.join("projects").join("p").join("sess-aaaa.jsonl"), &[line("a", 1, 1, 0, 0)], true);
    write_lines(&root.join("projects").join("p").join("sess-cccc.jsonl"), &[line("c", 2, 2, 0, 0)], true);
    let t = vec![(a.clone(), "sess-aaaa".to_string(), Some(0)), (c.clone(), "sess-cccc".to_string(), Some(0))];
    let rows = refresh_all(d.path(), &[root], &Default::default(), &t, 9);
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
    let _round = one_round();
    let d = tempfile::tempdir().unwrap();
    let rows = refresh_all(d.path(), &[], &Default::default(), &[], 1);
    assert!(rows.is_empty());
    assert!(!d.path().join(FILE_NAME).exists(), "空名單不讀也不寫存檔");
}

#[test]
fn 名單空了_一輪就把記錄與快取清掉() {
    let _round = one_round();
    // 用唯一的對話編號與檔案，不和別的測試共用的全域狀態互撞
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("empty-prune-sess.jsonl");
    write_lines(&f, &[line("p", 1, 1, 0, 0)], true);
    let sid = "empty-prune-sess".to_string();
    {
        let mut g = lock(&SCANNER);
        g.get_or_insert_with(Scanner::default).file_tokens(&f).unwrap();
        assert!(g.as_ref().unwrap().is_cached(&f));
    }
    lock(&MISSING_TOLD).get_or_insert_with(Default::default).insert(sid.clone(), ());
    lock(&CACHED).get_or_insert_with(Default::default).insert(sid.clone(), vec![f.clone()]);
    assert!(refresh_all(d.path(), &[], &Default::default(), &[], 1).is_empty());
    assert!(!lock(&MISSING_TOLD).as_ref().unwrap().contains_key(&sid), "「找不到」的記錄要清掉");
    assert!(!lock(&CACHED).as_ref().unwrap().contains_key(&sid), "快取記錄要清掉");
    assert!(!lock(&SCANNER).as_ref().unwrap().is_cached(&f), "掃描器裡的快取也要清掉");
}

#[test]
fn 守門_用量來源種類不寫廠牌名() {
    let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/usage_totals.rs")).replace("\r\n", "\n");
    for old in ["Src::Claude", "Src::Codex", "Src::Pi"] {
        assert!(!src.contains(old), "共用檔的用量來源種類照讀法命名，不留廠牌名 {old}");
    }
    for new in ["Src::Scanned(", "Src::SingleFile(", "Src::Told("] {
        assert!(src.contains(new), "用量來源種類要有 {new}");
    }
}
