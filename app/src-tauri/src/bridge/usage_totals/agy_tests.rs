use super::*;

const NOW: u64 = 1_700_000_000_000;

fn pid(c: char) -> PartnerId {
    format!("p_{}", c.to_string().repeat(20)).parse().unwrap()
}
fn ft(input: u64, output: u64, cache_read: u64) -> FileTokens {
    FileTokens { input, output, cache_creation: 0, cache_read }
}
fn target(c: char, sid: &str) -> Vec<Target> {
    vec![(pid(c), sid.to_string(), Some(3))]
}
fn round(dir: &Path, targets: &[Target], now: u64) -> Vec<WindowRow> {
    refresh_all_from(dir, &[dir.join("沒有 Claude 記錄")], &Default::default(), &Default::default(), targets, now)
}
fn nums(r: &WindowRow) -> (u64, u64, u64, u64) {
    (r.new_tokens, r.output_tokens, r.cache_read_tokens, r.sub_tokens)
}

#[test]
fn _3322_每一步加進帳_重開後接著加_快取另列_不帶壓縮次數() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (sid, t) = ("agy-3322-a", target('a', "agy-3322-a"));
    agy::know(sid);
    assert!(round(d.path(), &t, NOW).is_empty(), "還沒有用量：不出列，不拿 0 充數");
    agy::add(sid, ft(2_184, 24, 7_934), false);
    agy::add(sid, ft(2_954, 100, 8_608), false);
    let rows = round(d.path(), &t, NOW + 1);
    assert_eq!(rows.iter().map(nums).collect::<Vec<_>>(), vec![(5_138, 124, 16_542, 0)]);
    assert!(rows[0].compact.is_none() && rows[0].compact_none, "沒有壓縮次數可報");
    assert_eq!(round(d.path(), &t, NOW + 2).iter().map(nums).collect::<Vec<_>>(), vec![(5_138, 124, 16_542, 0)], "沒有新的步驟：數字不變，不會每輪再加一次");
    agy::add(sid, ft(10, 1, 0), true);
    let rows = round(d.path(), &t, NOW + 3);
    assert_eq!(nums(&rows[0]), (5_148, 125, 16_542, 11), "子代理的量算進合計，也單獨列");
    let v = current(d.path(), &pid('a'), sid, NOW + 3).unwrap();
    assert_eq!((v.total, v.sub, v.cache_read), (5_273, 11, 16_542), "存在檔案裡，ASN 重開後從這裡接著加");
}

#[cfg(unix)]
#[test]
fn _3322_存不了就留著_下一輪再併_不會少算也不會算兩次() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (sid, t) = ("agy-3322-b", target('b', "agy-3322-b"));
    agy::add(sid, ft(100, 10, 5), false);
    let broken = d.path().join("斷掉的連結");
    std::os::unix::fs::symlink(d.path().join("沒有這個資料夾"), &broken).unwrap();
    assert!(load(&broken).is_ok() && save(&broken, &Book::default()).is_err(), "讀起來像還沒有帳、但存不進去");
    assert_eq!(nums(&round(&broken, &t, NOW)[0]), (100, 10, 5, 0));
    assert!(recalc_agy(&broken, &pid('b'), sid, NOW).is_err(), "按重新計算也要講存不了");
    assert_eq!(nums(&round(d.path(), &t, NOW + 1)[0]), (100, 10, 5, 0), "上一輪沒存成，這一輪照樣算到");
    assert_eq!(nums(&round(d.path(), &t, NOW + 2)[0]), (100, 10, 5, 0), "存成了就不再加一次");
}

#[test]
fn _3322_換班接手後_舊對話最後那一段照樣存進帳() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("agy-3322-c1", "agy-3322-c2");
    agy::add(old, ft(100, 10, 0), false);
    round(d.path(), &target('c', old), NOW);
    agy::add(old, ft(900, 90, 0), false);
    agy::add(new, ft(1, 1, 0), false);
    let rows = round(d.path(), &target('c', new), NOW + 1);
    assert_eq!(rows.iter().map(|r| r.session_id.as_str()).collect::<Vec<_>>(), vec![new], "只送名單上的視窗");
    let v = current(d.path(), &pid('c'), new, NOW + 1).unwrap();
    assert_eq!((v.here, v.before), (2, 1_100), "寫交接的那一步也算在之前的視窗");
    agy::add(new, ft(5, 0, 0), false);
    round(d.path(), &[], NOW + 2);
    assert_eq!(current(d.path(), &pid('c'), new, NOW + 2).unwrap().here, 7, "視窗全關了，最後那一段也存進去");
}

#[test]
fn _3322_還沒巡檢過就換班或關掉_先記住是哪一位_照樣存進帳() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (gone, moved, stray) = ("agy-3322-e1", "agy-3322-e2", "agy-3322-e3");
    let before = LAST_MS.swap(NOW, std::sync::atomic::Ordering::SeqCst);
    for sid in [gone, moved, stray] {
        agy::know(sid);
    }
    tick(d.path().to_path_buf(), [target('e', gone), target('f', moved)].concat(), NOW + 1);
    LAST_MS.store(before, std::sync::atomic::Ordering::SeqCst);
    for sid in [gone, moved, stray] {
        agy::add(sid, ft(100, 10, 5), false);
    }
    rekey(d.path(), &pid('f'), &pid('9')).unwrap();
    assert!(round(d.path(), &[], NOW + 2).is_empty(), "視窗已經不在名單上，不送列");
    let who = |c: char, sid: &str| current(d.path(), &pid(c), sid, NOW + 2).map(|v| v.total);
    assert_eq!(who('e', gone), Some(110));
    assert_eq!((who('f', moved), who('9', moved)), (None, Some(110)), "代號換過，記在新的代號上");
    assert!(load(d.path()).unwrap().windows.iter().all(|w| w.session_id != stray), "不知道是哪一位的不猜");
    round(d.path(), &[], NOW + 3);
    assert_eq!(who('e', gone), Some(110), "不會再加一次");
}

#[test]
fn _3322_存檔期間又做完一步_那一步留到下一輪() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (sid, t) = ("agy-3322-g", target('0', "agy-3322-g"));
    agy::add(sid, ft(100, 10, 5), false);
    let mut book = Book::default();
    let taken = agy::refresh(&mut book, &t, NOW, &mut Vec::new());
    agy::add(sid, ft(7, 3, 1), false);
    agy::add(sid, ft(2, 0, 0), true);
    save(d.path(), &book).unwrap();
    agy::settle(&taken);
    assert_eq!(nums(&round(d.path(), &t, NOW + 1)[0]), (109, 13, 6, 2));
}

#[test]
fn _3322_巡檢不替這種對話去找_claude_的對話檔() {
    let sid = "agy-3322-h";
    agy::know(sid);
    let (mut told, mut newly, mut book) = (SessionIdTable::default(), Vec::new(), Book::default());
    let (rows, changed) = refresh_targets(&mut Scanner::default(), &mut book, &[], &Default::default(), &Default::default(), &target('1', sid), NOW, &mut told, &mut Default::default(), &mut newly);
    assert!(rows.is_empty() && !changed && newly.is_empty() && told.is_empty(), "{newly:?}");
}

#[test]
fn _3322_重新計算_把還沒存的算進去_沒有紀錄講白話() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let sid = "agy-3322-d";
    agy::know(sid);
    assert_eq!(recalc_agy(d.path(), &pid('d'), sid, NOW).unwrap_err(), "這位夥伴還沒有用量紀錄，回過一則訊息後再試");
    agy::add(sid, ft(100, 10, 5), false);
    assert_eq!(recalc_agy(d.path(), &pid('d'), sid, NOW).unwrap().total, 110);
    assert_eq!(recalc_agy(d.path(), &pid('d'), sid, NOW).unwrap().total, 110, "按第二次不會再加一遍");
}

#[test]
fn _3322_沒在記的對話不碰_空的編號不記() {
    agy::know("");
    agy::add("", ft(1, 1, 1), false);
    assert!(!agy::is_counted("") && !agy::is_counted("agy-3322-沒看過"));
}

#[test]
fn _3322_守門_名單會登記背景_gemini_的對話_重新計算走自己那條() {
    let src = |rel: &str| crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source(rel)).replace("\r\n", "\n");
    let list = src("bridge/engines/acp.rs");
    assert!(list.contains("w.cfg().protocol == \"agy-stream\"") && list.contains("usage_totals::agy::know(&w.session_id());"), "ASN 重開、還沒來信時，名單就要認得這段對話");
    let cmds = src("lib/usage_cmds.rs");
    assert!(cmds.contains("usage_totals::agy::is_counted(&session)") && cmds.contains("usage_totals::recalc_agy("), "重新計算不能去找 Claude 的對話檔");
}
