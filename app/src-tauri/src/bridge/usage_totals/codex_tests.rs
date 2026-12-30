use super::*;

const SID: &str = "019b2c3d-0000-7000-8000-0000000000c1";
const RECALC_SID: &str = "019b2c3d-0000-7000-8000-0000000000c2";

fn pid() -> PartnerId {
    format!("p_{}", "c".repeat(20)).parse().unwrap()
}

fn rollout_line(input: u64, cached: u64, output: u64) -> String {
    format!("{{\"timestamp\":\"2026-12-16T00:00:00Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":{{\"last_token_usage\":{{\"input_tokens\":18193,\"cached_input_tokens\":10624,\"output_tokens\":371,\"reasoning_output_tokens\":3,\"total_tokens\":18564}},\"total_token_usage\":{{\"input_tokens\":{input},\"cached_input_tokens\":{cached},\"output_tokens\":{output},\"reasoning_output_tokens\":10,\"total_tokens\":{}}},\"model_context_window\":258400}},\"rate_limits\":null}}}}\n", input + output)
}

fn table(rollout: &Path) -> SessionIdTable<PathBuf> {
    [(SID.to_string(), rollout.to_path_buf())].into_iter().collect()
}

#[test]
fn 巡檢_codex_視窗讀對話檔的累積量_新送出扣快取_快取另列_續接變少也不倒退() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("rollout-2026-12-16T00-00-00-x.jsonl");
    std::fs::write(&f, format!("{}{}", rollout_line(1000, 0, 10), rollout_line(90000, 50000, 1000))).unwrap();
    let t = vec![(pid(), SID.to_string(), None)];
    let rows = refresh_all(d.path(), &[d.path().join("沒有 Claude 記錄")], &table(&f), &t, 5_000);
    assert_eq!(rows.len(), 1, "Codex 視窗不找 Claude 對話檔，照樣出列");
    let r = &rows[0];
    assert_eq!((r.session_id.as_str(), r.new_tokens, r.output_tokens, r.cache_read_tokens, r.sub_tokens, r.compact), (SID, 40000, 1000, 50000, 0, None));
    assert!(r.compact_none, "#5083 Codex 沒有壓縮次數可讀，列要帶標記，後台才不輸出壓縮兩鍵");
    assert_eq!(serde_json::to_value(r).unwrap()["compact_none"], serde_json::json!(true), "#5083 送出去的列真的帶 compact_none");
    let v = current(d.path(), &pid(), SID, 5_000).unwrap();
    assert_eq!((v.here, v.cache_read, v.total), (41000, 50000, 41000), "快取讀取另列、不進合計");

    std::fs::write(&f, rollout_line(2000, 500, 20)).unwrap();
    let (rows, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 6_000));
    assert_eq!((rows[0].new_tokens, rows[0].output_tokens, rows[0].cache_read_tokens), (40000, 1000, 50000), "讀到比帳上少：各欄取較大，合計不倒退");
    assert!(logs.iter().any(|l| l.contains("Codex 累積用量比帳上少（1520 < 41000）")), "變少不悄悄吞掉，要寫 log：{logs:?}");
    let (_, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 6_500));
    assert!(!logs.iter().any(|l| l.contains("比帳上少")), "同一個視窗一直比帳上少，只記第一次，不每 30 秒寫一行：{logs:?}");
    std::fs::write(&f, rollout_line(90000, 50000, 2000)).unwrap();
    refresh_all(d.path(), &[], &table(&f), &t, 6_600);
    std::fs::write(&f, rollout_line(2000, 500, 20)).unwrap();
    let (_, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 6_700));
    assert_eq!(logs.iter().filter(|l| l.contains("比帳上少")).count(), 1, "追上之後又變少，要再記一次：{logs:?}");

    let rows = refresh_all(d.path(), &[], &Default::default(), &t, 7_000);
    assert!(rows.is_empty(), "名單沒給對話檔位置、也找不到 Claude 記錄：不出列，不放 0");
}

#[test]
fn 巡檢_codex_對話檔還沒有數字_每個視窗只記一次_讀到後再讀不到會再記() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("rollout-new.jsonl");
    std::fs::write(&f, "{\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":null}}\n").unwrap();
    let t = vec![(pid(), SID.to_string(), None)];
    lock(&MISSING_TOLD).get_or_insert_with(Default::default).insert(SID.to_string(), ());
    let (rows, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 1_000));
    assert!(rows.is_empty(), "剛開、還沒有累積數字的視窗不出列，不放 0");
    assert_eq!(logs.iter().filter(|l| l.contains("Codex 對話檔裡還沒有讀得到的累積用量") && l.contains(&format!("對話編號長度 {}", SID.len()))).count(), 1, "{logs:?}");
    assert!(!lock(&MISSING_TOLD).as_ref().unwrap().contains_key(SID), "有對話檔位置了：「找不到 Claude 對話檔」的記錄要清掉，之後再找不到才會再報");
    let (_, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 2_000));
    assert!(!logs.iter().any(|l| l.contains("Codex")), "同一個視窗下一輪不再記：{logs:?}");
    std::fs::write(&f, rollout_line(300, 0, 7)).unwrap();
    assert_eq!(refresh_all(d.path(), &[], &table(&f), &t, 3_000).len(), 1);
    std::fs::remove_file(&f).unwrap();
    let (rows, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 4_000));
    assert!(rows.is_empty());
    assert_eq!(logs.iter().filter(|l| l.contains("Codex 對話檔打不開")).count(), 1, "讀到過之後又打不開，要再記，並帶原因：{logs:?}");
    codex::set_rollouts(vec![]);
    let (_, logs) = crate::elog::capture(|| refresh_all(d.path(), &[], &table(&f), &t, 5_000));
    assert_eq!(logs.iter().filter(|l| l.contains("Codex 對話檔打不開")).count(), 1, "視窗離開名單再回來，要重新記：{logs:?}");
}

#[test]
fn 校準數字_codex_重讀同一份對話檔_讀不到回白話() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("rollout.jsonl");
    std::fs::write(&f, rollout_line(500, 100, 50)).unwrap();
    let v = recalc_codex(d.path(), &pid(), RECALC_SID, &f, 1_000).unwrap();
    assert_eq!((v.here, v.cache_read), (450, 100));
    std::fs::write(&f, rollout_line(800, 100, 80)).unwrap();
    assert_eq!(recalc_codex(d.path(), &pid(), RECALC_SID, &f, 2_000).unwrap().here, 780);
    let empty = tempfile::tempdir().unwrap();
    for at in [3_000, 4_000] {
        let (e, logs) = crate::elog::capture(|| recalc_codex(empty.path(), &pid(), RECALC_SID, &d.path().join("沒有這個檔"), at).unwrap_err());
        assert_eq!(e, "讀不到這位夥伴的對話記錄");
        assert!(logs.iter().any(|l| l.contains("Codex 對話檔打不開") && l.contains("No such file")), "使用者按的校準每次都記原因：{logs:?}");
    }
}

#[test]
fn 守門_codex_名單記下對話檔位置_巡檢與校準都接上() {
    use crate::settings::src_scan::{module_source, prod_source_of, strip_comments};
    let src = |p: &str| strip_comments(&prod_source_of(p, module_source(p))).replace("\r\n", "\n");
    let codex = src("bridge/engines/codex.rs");
    let body = codex.split("async fn open_windows(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(body.contains("crate::bridge::usage_totals::codex::set_rollouts(best.iter().filter_map(|(w, cw)| Some((w.session_id.clone()?, std::path::PathBuf::from(cw.path.clone()?)))).collect());\n        best"), "Codex 名單每輪要把對話檔位置交給用量巡檢");
    let totals = src("bridge/usage_totals.rs");
    assert!(totals.contains("refresh_all_from(&dir, &crate::claude_dirs::read_roots(), &codex::rollouts(), &told_totals(), &targets, now_ms)"), "巡檢要帶 Codex 對話檔位置");
    let cmds = src("lib/usage_cmds.rs");
    assert!(cmds.contains("usage_totals::codex::rollouts().remove(&session)") && cmds.contains("usage_totals::recalc_codex("), "校準數字對 Codex 夥伴要讀同一份對話檔");
}

#[test]
fn 巡檢_codex_5084_分支視窗只算分支自己的量_父視窗不重複算() {
    let _one = super::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let parent = d.path().join("rollout-parent.jsonl");
    let fork = d.path().join("rollout-fork.jsonl");
    std::fs::write(&parent, rollout_line(31893, 15929, 12)).unwrap();
    let fork_first = "{\"timestamp\":\"2026-12-18T05:57:55Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":15991,\"cached_input_tokens\":0,\"output_tokens\":5,\"total_tokens\":15996},\"total_token_usage\":{\"input_tokens\":47884,\"cached_input_tokens\":15929,\"output_tokens\":17,\"total_tokens\":47901},\"model_context_window\":258400},\"rate_limits\":null}}\n";
    std::fs::write(&fork, format!("{{\"timestamp\":\"2026-12-18T05:57:55Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{RECALC_SID}\",\"forked_from_id\":\"{SID}\"}}}}\n{fork_first}")).unwrap();
    let rollouts: SessionIdTable<PathBuf> = [(SID.to_string(), parent), (RECALC_SID.to_string(), fork)].into_iter().collect();
    let t = vec![(pid(), SID.to_string(), None), (pid(), RECALC_SID.to_string(), None)];
    let rows = refresh_all(d.path(), &[], &rollouts, &t, 5_000);
    assert_eq!(rows.len(), 2);
    let by_sid = |sid: &str| rows.iter().find(|r| r.session_id == sid).unwrap();
    assert_eq!((by_sid(SID).new_tokens, by_sid(SID).output_tokens, by_sid(SID).cache_read_tokens), (15964, 12, 15929), "父視窗全額");
    assert_eq!((by_sid(RECALC_SID).new_tokens, by_sid(RECALC_SID).output_tokens, by_sid(RECALC_SID).cache_read_tokens), (15991, 5, 0), "分支視窗扣掉父累積，只算分支這一輪");
    let v = current(d.path(), &pid(), RECALC_SID, 5_000).unwrap();
    assert_eq!((v.here, v.total, v.cache_read), (15996, 31972, 15929), "合計＝父 15976＋分支 15996，父那一份不算兩次；快取只在父視窗那一份");
}
