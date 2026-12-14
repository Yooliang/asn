//! 寫入判定的接線測試
use super::*;

/// 接線：寫入判定也看環境變數指定的位置（走真的守門員與驅動事件）
#[tokio::test]
async fn 寫入判定_環境變數指定的位置_走真的守門員() {
    let work = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let set = tempfile::tempdir().unwrap();
    let env = env_for(cwd.path());
    let p = |x: &Path| x.display().to_string();
    let proc_env = vec![("USERPROFILE".to_string(), p(home.path())), ("CODEX_HOME".to_string(), p(set.path()))];
    let (eng, rec) = rec_engine_with(work.path(), &env, None, proc_env, Arc::new(|_| {}));
    std::fs::write(work.path().join(QUEUE_FILE), format!("{}\n", queue_line("gemini", "小寫", cwd.path()))).unwrap();
    eng.poll();
    wait_spawns(&rec, 1).await;
    let work_cwd = std::fs::canonicalize(cwd.path()).map(|p| crate::launch::local::strip_verbatim_prefix(&p.to_string_lossy())).unwrap();
    let a = driver_args().lock().unwrap().iter().rev().find(|(c, _)| c.to_string_lossy().eq_ignore_ascii_case(&work_cwd)).map(|(_, a)| a.clone()).expect("找得到驅動參數");
    let write = |path: &Path| crate::bridge::engines::acp_agy::run_events_for_test(&a, vec![json!({"event": "step_update", "step_update": {"conversation_id": "c1", "step_index": 1, "state": "ACTIVE", "step_type": "tool", "tool_name": "write_file", "tool_info": {"name": "write_file", "parameters": {"TargetFile": p(path)}}}})]);
    assert!(write(&set.path().join("a.txt")).expect("要中止").redirect.is_none());
    assert!(write(&home.path().join("Desktop").join("a.txt")).expect("要中止").redirect.is_some(), "一般位置照舊要求改寫");
    eng.stop();
}
