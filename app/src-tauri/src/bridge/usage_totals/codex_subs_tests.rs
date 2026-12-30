use super::*;

const TOP: &str = "01a2a9f5-0000-7000-8000-00000000000a";
const KID: &str = "01a2a9f5-0000-7000-8000-00000000000b";
const WITH_HISTORY: &str = "01a2a9f5-0000-7000-8000-00000000000c";
const GRANDKID: &str = "01a2a9f5-0000-7000-8000-00000000000d";
const OTHER: &str = "01a2a9f5-0000-7000-8000-00000000000e";
const OTHER_KID: &str = "01a2a9f5-0000-7000-8000-00000000000f";

fn meta(id: &str, parent: Option<&str>, forked: Option<&str>) -> String {
    let mut p = serde_json::json!({"id": id, "session_id": TOP, "cli_version": "0.180.0", "source": "cli"});
    if let Some(up) = parent {
        p["parent_thread_id"] = up.into();
        p["thread_source"] = "subagent".into();
    }
    if let Some(from) = forked {
        p["forked_from_id"] = from.into();
    }
    format!("{}\n", serde_json::json!({"timestamp": "t", "type": "session_meta", "payload": p}))
}

fn used(total: u64, last: u64, cached: u64, output: u64) -> String {
    format!("{}\n", serde_json::json!({"timestamp": "t", "type": "event_msg", "payload": {"type": "token_count", "info": {
        "total_token_usage": {"input_tokens": total, "cached_input_tokens": cached, "output_tokens": output},
        "last_token_usage": {"input_tokens": last, "cached_input_tokens": cached, "output_tokens": output}}}}))
}

fn put(home: &Path, day: &str, id: &str, text: &str) -> PathBuf {
    let dir = home.join("sessions").join(day);
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join(format!("rollout-x-{id}.jsonl"));
    std::fs::write(&f, text).unwrap();
    f
}

fn at(home: &Path) -> PathBuf {
    put(home, "2026/12/30", TOP, &(meta(TOP, None, None) + &used(16620, 1230, 100, 450)))
}

#[test]
fn _6426_子代理_帶歷史的_子代理的子代理_隔天開的_全部算進最上面那段對話() {
    let d = tempfile::tempdir().unwrap();
    let top = at(d.path());
    assert_eq!(total_under(&top, TOP), FileTokens::default(), "沒叫過子代理就是 0");
    put(d.path(), "2026/12/30", KID, &(meta(KID, Some(TOP), None) + &used(1050, 1050, 100, 30) + &used(2200, 1150, 200, 60)));
    put(d.path(), "2026/12/31", WITH_HISTORY, &(meta(WITH_HISTORY, Some(TOP), Some(TOP)) + &meta(TOP, None, None) + &used(1100, 1100, 100, 30)));
    put(d.path(), "2027/01/01", GRANDKID, &(meta(GRANDKID, Some(KID), None) + &used(1210, 1210, 100, 30)));
    let t = total_under(&top, TOP);
    assert_eq!((t.input, t.cache_read, t.output), (2000 + 1000 + 1110, 400, 120));
}

#[test]
fn _6426_別段對話的子代理_使用者自己分出去的對話_都不算進來() {
    let d = tempfile::tempdir().unwrap();
    let top = at(d.path());
    put(d.path(), "2026/12/30", OTHER, &(meta(OTHER, None, Some(TOP)) + &used(9000, 500, 0, 9)));
    put(d.path(), "2026/12/30", OTHER_KID, &(meta(OTHER_KID, Some(OTHER), None) + &used(700, 700, 0, 7)));
    put(d.path(), "2026/12/29", KID, &(meta(KID, Some(TOP), None) + &used(800, 800, 0, 8)));
    assert_eq!(total_under(&top, TOP), FileTokens::default());
}

#[test]
fn _6426_子代理還在寫_變多就更新_讀壞時留著上次的數字() {
    let d = tempfile::tempdir().unwrap();
    let top = at(d.path());
    let kid = put(d.path(), "2026/12/30", KID, &meta(KID, Some(TOP), None)[..20]);
    assert_eq!(total_under(&top, TOP), FileTokens::default(), "第一行還沒寫完");
    std::fs::write(&kid, meta(KID, Some(TOP), None) + &used(1050, 1050, 0, 30)).unwrap();
    assert_eq!(total_under(&top, TOP).input, 1050);
    std::fs::write(&kid, meta(KID, Some(TOP), None) + &used(1050, 1050, 0, 30) + &used(2200, 1150, 0, 60)).unwrap();
    assert_eq!(total_under(&top, TOP).input, 2200);
    std::fs::write(&kid, meta(KID, Some(TOP), None) + "壞掉的內容\n").unwrap();
    assert_eq!(total_under(&top, TOP).input, 2200);
}

#[test]
fn _6426_對話檔不在照日期分的資料夾裡_不往外找() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("rollout-x.jsonl");
    std::fs::write(&f, meta(TOP, None, None)).unwrap();
    assert!(days_since(&f).is_empty());
}

#[test]
fn _6426_巡檢一輪_子代理的量加進叫它的那個視窗_連巡三次不重複加() {
    let _one = crate::bridge::usage_totals::tests::one_round();
    let d = tempfile::tempdir().unwrap();
    let top = at(d.path());
    put(d.path(), "2026/12/30", KID, &(meta(KID, Some(TOP), None) + &used(1050, 1050, 100, 30)));
    let rollouts = [(TOP.to_string(), top)].into_iter().collect();
    let who: crate::partner::id::PartnerId = format!("p_{}", "d".repeat(20)).parse().unwrap();
    let store = tempfile::tempdir().unwrap();
    for round in 1..=3 {
        let rows = crate::bridge::usage_totals::refresh_all_from(store.path(), &[], &rollouts, &Default::default(), &[(who.clone(), TOP.to_string(), None)], round * 1000);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].sub_tokens, rows[0].new_tokens, rows[0].output_tokens), (950 + 30, 16520 + 950, 450 + 30), "第 {round} 輪");
    }
}
