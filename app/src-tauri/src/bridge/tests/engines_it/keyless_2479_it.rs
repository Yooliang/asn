use super::*;

#[tokio::test]
async fn _2479_c2_橋回報舊筆清單_移除要求只做一次_失敗亮旗標可再按() {
    let h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let file = h.work.path().join("acp-partners.json");
    let rows = json!({ "version": 1, "partners": [{ "name": "開的舊", "profile": "grok", "cwd": "C:/p" }] }).to_string();
    std::fs::write(&file, &rows).unwrap();
    let state = h.core.keyless_state();
    assert_eq!(*state.list.lock().unwrap(), engines::KeylessList::default(), "前提：還沒檢查"); assert!(!state.checked.load(std::sync::atomic::Ordering::SeqCst), "前提：還沒查過時標記是 false");
    h.core.keyless_tick(); assert!(state.checked.load(std::sync::atomic::Ordering::SeqCst), "查過一次就標成已查過");
    assert_eq!(state.list.lock().unwrap().removable, vec!["開的舊".to_string()]);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), rows, "沒人要求就不動檔案");
    assert!(state.act.request_retry() && !state.act.request_retry(), "連按只收一次");
    assert!(state.act.retrying());
    h.core.keyless_tick();
    assert!(!state.act.retrying() && !state.act.failing(), "做完放開按鈕");
    assert!(state.list.lock().unwrap().removable.is_empty());
    h.core.keyless_tick();
    assert_eq!(h.core.log.count("keyless partners: removal requested"), 1, "要求只執行一次");
    std::fs::write(&file, "{壞").unwrap();
    assert!(state.act.request_retry());
    h.core.keyless_tick();
    assert!(state.act.failing() && !state.act.retrying());
    assert_eq!(h.core.log.count("keyless partners: removal incomplete"), 1);
    std::fs::write(&file, &rows).unwrap();
    assert!(state.act.request_retry());
    h.core.keyless_tick();
    assert!(!state.act.failing() && state.list.lock().unwrap().removable.is_empty(), "再按就恢復");
    h.set.stop();
    let d = tempfile::tempdir().unwrap();
    let stopped = crate::bridge::Manager::new(None, None, "T".into(), d.path().to_path_buf(), d.path().to_path_buf());
    let e = stopped.remove_keyless().unwrap_err();
    assert!(e.contains("沒有在運作"), "{e}");
}

#[tokio::test]
async fn _2479_c2_定時檢查帶出舊筆清單() {
    let mut old = worker("舊的", "acp", json!({}));
    old.as_object_mut().unwrap().remove("worker_id");
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({})), old])), &[], "acp", &[]).await;
    let state = h.core.keyless_state();
    assert!(state.list.lock().unwrap().config.is_empty(), "前提：還沒檢查");
    h.core.tick(now()).await;
    assert_eq!(state.list.lock().unwrap().config, vec!["舊的".to_string()]);
    h.set.stop();
}
