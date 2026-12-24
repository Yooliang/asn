use super::*;

fn pid() -> PartnerId {
    format!("p_{}", "a".repeat(20)).parse().unwrap()
}

fn sid(n: u32) -> String {
    format!("71440000-0000-4000-8000-{n:012}")
}

fn ft(input: u64, output: u64, cache_read: u64) -> FileTokens {
    FileTokens { input, output, cache_creation: 0, cache_read }
}

fn round(d: &Path, sids: &[&str], now_ms: u64) -> Vec<(u64, u64, u64)> {
    let targets: Vec<Target> = sids.iter().map(|s| (pid(), s.to_string(), Some(9))).collect();
    refresh_all_from(d, &[d.join("沒有 Claude 記錄")], &Default::default(), &Default::default(), &targets, now_ms).iter().map(|r| (r.new_tokens, r.output_tokens, r.cache_read_tokens)).collect()
}

#[test]
fn _7144_同一次啟動連回三輪累計_帳上等於最後一輪_重複看到不變() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let s = sid(1);
    for (i, t) in [ft(2_184, 24, 7_934), ft(5_138, 90, 16_542), ft(7_545, 1_816, 26_661)].into_iter().enumerate() {
        agy::note(&s, 10, t);
        assert_eq!(round(d.path(), &[&s], 1_000 * i as u64), vec![(t.input, t.output, t.cache_read)]);
    }
    for at in 4..8 {
        assert_eq!(round(d.path(), &[&s], 1_000 * at), vec![(7_545, 1_816, 26_661)], "同一筆看幾次都一樣");
    }
    agy::note(&s, 10, ft(100, 1, 0));
    assert_eq!(round(d.path(), &[&s], 9_000), vec![(7_545, 1_816, 26_661)], "同一次啟動裡變小：不加也不減");
    agy::note(&s, 10, ft(7_600, 1_820, 26_700));
    assert_eq!(round(d.path(), &[&s], 10_000), vec![(7_600, 1_820, 26_700)], "回到原本的累計之後只加超過的部分");
}

#[test]
fn _7144_重開後累計接著長_只加差額() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let s = sid(2);
    agy::note(&s, 10, ft(1_000, 100, 5_000));
    round(d.path(), &[&s], 1_000);
    agy::note(&s, 20, ft(1_200, 130, 6_000));
    assert_eq!(round(d.path(), &[&s], 2_000), vec![(1_200, 130, 6_000)]);
    agy::note(&s, 20, ft(1_500, 150, 7_000));
    assert_eq!(round(d.path(), &[&s], 3_000), vec![(1_500, 150, 7_000)]);
}

#[test]
fn _7144_重開後累計從頭算_舊的加新的_巡檢來不及看第一輪也認得出來() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let s = sid(3);
    agy::note(&s, 10, ft(1_000, 100, 5_000));
    round(d.path(), &[&s], 1_000);
    agy::note(&s, 20, ft(200, 10, 900));
    agy::note(&s, 20, ft(1_300, 140, 6_000));
    assert_eq!(round(d.path(), &[&s], 2_000), vec![(2_300, 240, 11_000)]);
    agy::note(&s, 20, ft(1_400, 150, 6_500));
    assert_eq!(round(d.path(), &[&s], 3_000), vec![(2_400, 250, 11_500)]);
    agy::note(&s, 30, ft(5_000, 5, 9_999));
    assert_eq!(round(d.path(), &[&s], 4_000), vec![(7_400, 255, 21_499)], "只要有一欄比上次小就是從頭算");
}

#[test]
fn _7144_換一段新對話各記各的_合計是兩段相加_不帶壓縮次數() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (a, b) = (sid(4), sid(5));
    agy::note(&a, 10, ft(1_000, 100, 5_000));
    round(d.path(), &[&a], 1_000);
    agy::note(&b, 10, ft(300, 30, 0));
    let rows = refresh_all_from(d.path(), &[], &Default::default(), &Default::default(), &[(pid(), b.clone(), Some(9))], 2_000);
    assert_eq!((rows[0].compact, rows[0].compact_none, rows[0].sub_tokens), (None, true, 0));
    let v = current(d.path(), &pid(), &b, 2_000).unwrap();
    assert_eq!((v.here, v.before, v.total, v.cache_read), (330, 1_100, 1_430, 5_000));
}

#[test]
fn _7144_沒回報過的不出列_帳照舊_有回報的不去找_claude_對話檔() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let (quiet, heard) = (sid(6), sid(7));
    let mut book = Book::default();
    book.put(&pid(), &quiet, ft(70, 7, 0), FileTokens::default(), 1);
    save(d.path(), &book).unwrap();
    agy::note(&heard, 10, ft(1, 2, 3));
    let (rows, logs) = crate::elog::capture(|| round(d.path(), &[&heard], 1_000));
    assert_eq!(rows, vec![(1, 2, 3)]);
    assert!(!logs.iter().any(|l| l.contains("巡檢找不到對話檔")), "{logs:?}");
    assert!(round(d.path(), &[&quiet], 2_000).is_empty());
    assert_eq!(current(d.path(), &pid(), &quiet, 2_000).unwrap().here, 77, "沒有新回報，存著的數字不動");
}

#[test]
fn _7144_重新計算走同一筆累計_按幾次都不會多加() {
    let d = tempfile::tempdir().unwrap();
    let s = sid(8);
    agy::note(&s, 10, ft(500, 50, 100));
    for at in [1_000, 2_000, 3_000] {
        let v = recalc_agy(d.path(), &pid(), &s, agy::reading(&s).unwrap(), at).unwrap();
        assert_eq!((v.here, v.cache_read, v.kept_old, v.age_s), (550, 100, false, 0));
    }
    assert_eq!(load(d.path()).unwrap().find(&pid(), &s).unwrap().main, ft(500, 50, 100), "有存檔");
}

#[test]
fn _7144_舊存檔讀得進來_別家的帳不多一欄_舊版寫過的帳接手時不多加() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let s = sid(9);
    let old = format!(r#"{{"windows":[{{"partner_id":"{}","session_id":"{s}","main":{{"input":900,"output":90,"cache_creation":0,"cache_read":10}},"sub":{{"input":0,"output":0,"cache_creation":0,"cache_read":0}},"updated_at_ms":1,"confirmed_at_ms":1}}]}}"#, pid());
    std::fs::write(d.path().join(FILE_NAME), &old).unwrap();
    let book = load(d.path()).unwrap();
    assert_eq!(serde_json::to_string(&book).unwrap(), old, "沒有 agy 紀錄的帳，存回去一字不差");
    agy::note(&s, 10, ft(1_000, 95, 20));
    assert_eq!(round(d.path(), &[&s], 2_000), vec![(1_000, 95, 20)]);
}

#[test]
fn _7144_守門_重新計算的按鈕先看這一筆() {
    use crate::settings::src_scan::{module_source, prod_source_of, strip_comments};
    let cmds = strip_comments(&prod_source_of("lib/usage_cmds.rs", module_source("lib/usage_cmds.rs"))).replace("\r\n", "\n");
    let body = cmds.split("fn usage_recalc(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains("if let Some(reading) = usage_totals::agy::reading(&session) {\n            return usage_totals::recalc_agy(&data_dir, &partner_id, &session, reading, heartbeat::now_ms());"));
}
