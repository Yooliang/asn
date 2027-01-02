use super::*;
use crate::bridge::engines::pi as engine;
use serde_json::json;

const SID: &str = "11111111-1111-4111-8111-1111111111a1";
const RECALC_SID: &str = "11111111-1111-4111-8111-1111111111a2";
const NOW: u64 = 1_700_000_000_000;

fn pid() -> PartnerId {
    format!("p_{}", "e".repeat(20)).parse().unwrap()
}

fn ft(input: u64, output: u64, cache_write: u64, cache_read: u64) -> FileTokens {
    FileTokens { input, output, cache_creation: cache_write, cache_read }
}

fn table(total: Option<FileTokens>) -> SessionIdTable<Option<FileTokens>> {
    [(SID.to_string(), total)].into_iter().collect()
}

#[test]
fn 名單登記檔的_usageTotal_四個數都對才收_壞值或全是零就沒有() {
    let h = tempfile::tempdir().unwrap();
    let d = engine::windows_dir(h.path());
    std::fs::create_dir_all(&d).unwrap();
    let sid = |n: u8| format!("{n:08}-1111-4111-8111-111111111111");
    let cases = [
        (json!({ "input": 100, "output": 20, "cacheRead": 1000, "cacheWrite": 50 }), Some(ft(100, 20, 50, 1000))),
        (json!({ "input": 0, "output": 0, "cacheRead": 7, "cacheWrite": 0 }), Some(ft(0, 0, 0, 7))),
        (json!({ "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }), None),
        (json!({ "input": 1, "output": 2, "cacheRead": 3 }), None),
        (json!({ "input": -1, "output": 2, "cacheRead": 3, "cacheWrite": 4 }), None),
        (json!({ "input": 1.5, "output": 2, "cacheRead": 3, "cacheWrite": 4 }), None),
        (json!({ "input": "1", "output": 2, "cacheRead": 3, "cacheWrite": 4 }), None),
        (json!(null), None),
    ];
    let mut ws = Vec::new();
    for (i, (total, _)) in cases.iter().enumerate() {
        let s = sid(i as u8);
        let v = json!({ "v": 1, "engine": "pi", "ext": 3, "sessionId": s, "name": s, "pid": 7, "cwd": "/x", "state": "idle", "at": NOW, "usageTotal": total });
        std::fs::write(d.join(format!("{s}.json")), v.to_string()).unwrap();
        ws.push(s);
    }
    let old = sid(99);
    std::fs::write(d.join(format!("{old}.json")), json!({ "v": 1, "engine": "pi", "ext": 2, "sessionId": old, "name": old, "pid": 7, "cwd": "/x", "state": "idle", "at": NOW }).to_string()).unwrap();
    let windows = engine::read_windows(&d, NOW, |_| true);
    assert_eq!(windows.len(), cases.len() + 1);
    let got: SessionIdTable<Option<FileTokens>> = engine::usage_totals(&d, &windows).into_iter().collect();
    for (i, (total, want)) in cases.iter().enumerate() {
        assert_eq!(got.get(&ws[i]), Some(want), "{total}");
    }
    assert_eq!(got.get(&old), Some(&None), "舊擴充不帶這欄：照樣列出、算沒有");
}

#[test]
fn 巡檢_pi_視窗記進用量帳_新送出含寫入快取_快取讀取另列_變少不倒退() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let t = vec![(pid(), SID.to_string(), None)];
    let rows = refresh_all_from(d.path(), &[d.path().join("沒有 Claude 記錄")], &Default::default(), &table(Some(ft(100, 20, 50, 1000))), &t, 5_000);
    assert_eq!(rows.len(), 1, "pi 視窗不找 Claude 對話檔，照樣出列");
    let r = &rows[0];
    assert_eq!((r.session_id.as_str(), r.new_tokens, r.output_tokens, r.cache_read_tokens, r.sub_tokens, r.compact), (SID, 150, 20, 1000, 0, None));
    let v = current(d.path(), &pid(), SID, 5_000).unwrap();
    assert_eq!((v.here, v.cache_read, v.total), (170, 1000, 170), "快取讀取另列、不進合計");

    let (rows, logs) = crate::elog::capture(|| refresh_all_from(d.path(), &[], &Default::default(), &table(Some(ft(10, 2, 0, 5))), &t, 6_000));
    assert_eq!((rows[0].new_tokens, rows[0].output_tokens, rows[0].cache_read_tokens), (150, 20, 1000), "讀到比帳上少：各欄取較大，合計不倒退");
    assert!(logs.iter().any(|l| l.contains("夥伴自己算的累積用量比帳上少（合計 12 / 170，快取讀取 5 / 1000）")), "變少不悄悄吞掉，要寫 log：{logs:?}");
    let (_, logs) = crate::elog::capture(|| refresh_all_from(d.path(), &[], &Default::default(), &table(Some(ft(10, 2, 0, 5))), &t, 6_500));
    assert!(!logs.iter().any(|l| l.contains("比帳上少")), "同一個視窗一直比帳上少，只記第一次：{logs:?}");
}

#[test]
fn pi_累積用量只有快取讀取變少也要記_都沒變少就不記() {
    let sid = "11111111-1111-4111-8111-1111111111a3";
    let old = ft(100, 20, 50, 1000);
    let (read, logs) = crate::elog::capture(|| pi::read(Some(ft(100, 20, 50, 999)), sid, Some(&old), true));
    assert_eq!(read.unwrap().0, ft(100, 20, 50, 999));
    assert!(logs.iter().any(|l| l.contains("快取讀取 999 / 1000")), "合計沒變、只有快取讀取變少也要寫 log：{logs:?}");
    let (_, logs) = crate::elog::capture(|| pi::read(Some(ft(100, 20, 50, 1000)), sid, Some(&old), true));
    assert!(!logs.iter().any(|l| l.contains("比帳上少")), "{logs:?}");
}

#[test]
fn pi_名單換新時_只忘掉剛離開名單的視窗記過的事() {
    let t = |ids: &[&str]| -> SessionIdTable<Option<FileTokens>> { ids.iter().map(|s| (s.to_string(), None)).collect() };
    let mut told: SessionIdTable<()> = ["a", "b", "c"].iter().map(|s| (s.to_string(), ())).collect();
    pi::forget_closed(&mut told, Some(&t(&["a", "b"])), &t(&["a"]));
    let mut left: Vec<_> = told.keys().cloned().collect();
    left.sort();
    assert_eq!(left, ["a", "c"], "b 剛關掉要忘掉；a 還在、c 從沒在名單上都留著");
    pi::forget_closed(&mut told, None, &t(&[]));
    assert_eq!(told.len(), 2, "第一次拿到名單時沒有前一份，什麼都不忘");
}

#[test]
fn 巡檢_pi_沒帶累積用量_不出列不放_0_每個視窗只記一次_不去找_claude_對話檔() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let t = vec![(pid(), SID.to_string(), None)];
    lock(&MISSING_TOLD).get_or_insert_with(Default::default).insert(SID.to_string(), ());
    let (rows, logs) = crate::elog::capture(|| refresh_all_from(d.path(), &[], &Default::default(), &table(None), &t, 1_000));
    assert!(rows.is_empty(), "舊擴充或讀不準：不出列，不放 0");
    assert_eq!(logs.iter().filter(|l| l.contains("pi 擴充沒帶累積用量") && l.contains(&format!("對話編號長度 {}", SID.len()))).count(), 1, "{logs:?}");
    assert!(!logs.iter().any(|l| l.contains("巡檢找不到對話檔")), "pi 視窗不該去找 Claude 對話檔：{logs:?}");
    assert!(!lock(&MISSING_TOLD).as_ref().unwrap().contains_key(SID), "pi 視窗不算找不到 Claude 對話檔");
    let (_, logs) = crate::elog::capture(|| refresh_all_from(d.path(), &[], &Default::default(), &table(None), &t, 2_000));
    assert!(!logs.iter().any(|l| l.contains("pi 擴充")), "同一個視窗下一輪不再記：{logs:?}");
    assert_eq!(refresh_all_from(d.path(), &[], &Default::default(), &table(Some(ft(1, 1, 0, 0))), &t, 3_000).len(), 1);
    let (_, logs) = crate::elog::capture(|| refresh_all_from(d.path(), &[], &Default::default(), &table(None), &t, 4_000));
    assert_eq!(logs.iter().filter(|l| l.contains("pi 擴充沒帶累積用量")).count(), 1, "讀到過之後又沒有，要再記：{logs:?}");
}

#[test]
fn 校準數字_pi_用名單最新帶來的累積量_沒帶就回白話並記原因() {
    let d = tempfile::tempdir().unwrap();
    let v = recalc_pi(d.path(), &pid(), RECALC_SID, Some(ft(500, 50, 0, 100)), 1_000).unwrap();
    assert_eq!((v.here, v.cache_read), (550, 100));
    assert_eq!(recalc_pi(d.path(), &pid(), RECALC_SID, Some(ft(800, 80, 0, 100)), 2_000).unwrap().here, 880);
    let empty = tempfile::tempdir().unwrap();
    for at in [3_000, 4_000] {
        let (e, logs) = crate::elog::capture(|| recalc_pi(empty.path(), &pid(), RECALC_SID, None, at).unwrap_err());
        assert_eq!(e, "讀不到這位夥伴的對話記錄");
        assert!(logs.iter().any(|l| l.contains("pi 擴充沒帶累積用量")), "使用者按的校準每次都記原因：{logs:?}");
    }
}

#[test]
fn 守門_pi_名單把累積量交給巡檢_巡檢與校準都接上() {
    use crate::settings::src_scan::{module_source, prod_source_of, strip_comments};
    let src = |p: &str| strip_comments(&prod_source_of(p, module_source(p))).replace("\r\n", "\n");
    let pi = src("bridge/engines/pi.rs");
    let body = pi.split("fn list(&self)").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(body.contains("let ws = read_windows(&windows_dir(&home), now, crate::heartbeat::pid_alive);\n                crate::bridge::usage_totals::pi::set_totals(usage_totals(&windows_dir(&home), &ws));\n                crate::bridge::usage_totals::pi::set_logins(login_kinds(&windows_dir(&home), &ws));\n                ws"), "pi 名單每輪要把累積量、用的是訂閱還是金鑰交給用量巡檢");
    assert!(src("vendors/pi/pi_usage.rs").contains("forget_closed(told, totals.as_ref(), &table);"), "名單換新時要比對前一份名單，只忘掉剛離開的視窗");
    let totals = src("bridge/usage_totals.rs");
    assert!(totals.contains("refresh_all_from(&dir, &crate::claude_dirs::read_roots(), &codex::rollouts(), &told_totals(), &targets, now_ms)"), "巡檢要帶 pi 的累積量");
    let cmds = src("lib/usage_cmds.rs");
    assert!(cmds.contains("usage_totals::told_totals().remove(&session)") && cmds.contains("usage_totals::recalc_pi("), "校準數字對 pi 夥伴要用名單帶來的累積量");
}

#[test]
fn 訂閱還是金鑰_登記檔寫了才帶進用量列_沒寫或寫壞的不帶_1918() {
    let _one = super::tests::one_round();
    let h = tempfile::tempdir().unwrap();
    let d = engine::windows_dir(h.path());
    std::fs::create_dir_all(&d).unwrap();
    let cases = [(json!("plan"), json!("plan")), (json!("key"), json!("key")), (json!("oauth"), json!(null)), (json!(true), json!(null)), (json!(null), json!(null))];
    let sid = |i: usize| format!("{i:08}-1918-4111-8111-111111111111");
    for (i, (login, _)) in cases.iter().enumerate() {
        let v = json!({ "v": 1, "engine": "pi", "ext": 9, "sessionId": sid(i), "name": sid(i), "pid": 7, "cwd": "/x", "state": "idle", "at": NOW, "login": login });
        std::fs::write(d.join(format!("{}.json", sid(i))), v.to_string()).unwrap();
    }
    let windows = engine::read_windows(&d, NOW, |_| true);
    assert_eq!(windows.len(), cases.len());
    crate::bridge::usage_totals::pi::set_logins(engine::login_kinds(&d, &windows));
    let rows = (0..=cases.len()).map(|i| json!({ "session_id": sid(i), "new_tokens": 1 })).collect();
    let got = crate::bridge::usage_totals::pi::with_login(rows);
    for (i, (login, want)) in cases.iter().enumerate() {
        assert_eq!(got[i]["login"], *want, "{login}");
        assert_eq!(got[i]["new_tokens"], 1);
    }
    assert!(got[cases.len()].get("login").is_none(), "不是 pi 的視窗不多帶這一欄");
}
