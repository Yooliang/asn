use super::*;

#[tokio::test]
async fn codex_名單帶內容用量_2760_rollout_最後一筆_token_count_進共用欄位() {
    let d = tempfile::tempdir().unwrap();
    let rollout = d.path().join("rollout-usage.jsonl");
    std::fs::write(&rollout, "{\"type\":\"turn_context\",\"payload\":{\"approval_policy\":\"on-request\",\"sandbox_policy\":{\"type\":\"workspace-write\"}}}\n{\"timestamp\":\"2026-12-16T00:00:00Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":128829,\"cached_input_tokens\":100000,\"output_tokens\":371,\"reasoning_output_tokens\":3,\"total_tokens\":129200},\"total_token_usage\":{\"input_tokens\":199629,\"cached_input_tokens\":150000,\"output_tokens\":371,\"reasoning_output_tokens\":3,\"total_tokens\":200000},\"model_context_window\":258400},\"rate_limits\":null}}\n").unwrap();
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000, "path": rollout.display().to_string()})], &[CA], true, false, &[]);
    let h = codex_eh(&cx, &[]).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    assert!(agents.contains(&json!({"name":"視窗甲","status":"idle","cwd_label":"proj-a","engine":"codex","context_pct":50,"context_used":129200,"context_limit":258400,"state_source":"codex-app-server"})), "{agents:?}");
}

#[tokio::test]
async fn issue_6996_codex_名單帶對話最後一輪用的型號_換過就跟著變_寫壞的不帶() {
    let d = tempfile::tempdir().unwrap();
    let rollout = d.path().join("rollout-model.jsonl");
    let turn = |m: &str| json!({ "type": "turn_context", "payload": { "model": m, "effort": "high" } }).to_string() + "\n";
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000, "path": rollout.display().to_string()})], &[CA], true, false, &[]);
    for (text, shown) in [(turn("gpt-6-sol") + &turn("gpt-6-luna"), json!("gpt-6-luna")), (turn("--bad flag"), Value::Null)] {
        std::fs::write(&rollout, text).unwrap();
        let h = codex_eh(&cx, &[]).await;
        let row = h.last_roster()["agents"].as_array().unwrap().iter().find(|a| a["engine"] == "codex").unwrap().clone();
        assert_eq!(row["model"], shown, "{row}");
    }
}
