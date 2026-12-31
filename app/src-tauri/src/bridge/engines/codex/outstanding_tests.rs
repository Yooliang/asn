use super::super::{CodexEngine, CW};
use super::Out;
use crate::bridge::engines::{EngineCtx, PidBook};
use std::sync::Arc;

#[test]
fn _1917_codex_舊視窗關掉後還沒再看過一次_不搬信() {
    let d = tempfile::tempdir().unwrap();
    let at = d.path().to_path_buf();
    let (old, new) = ("00000000-0000-7000-8000-00000000bc01", "00000000-0000-7000-8000-00000000bc02");
    let locks = at.join("thread-writer-locks");
    std::fs::create_dir(&locks).unwrap();
    std::fs::write(locks.join(format!("{new}.lock")), "").unwrap();
    let (events, _rx) = tokio::sync::mpsc::unbounded_channel();
    let env = Arc::new(vec![("CODEX_HOME".to_string(), at.display().to_string()), ("ASN_CODEX_LOCK_MODE".to_string(), "exists".to_string())]);
    let i = CodexEngine::new(EngineCtx { log: Arc::new(|_| {}), work_dir: at.clone(), home: at.clone(), agents_file: at.join("a.json"), env, events, notify: Arc::new(|_| {}), pids: PidBook::new(&at), data_dir: None, handoff_dir: None }).i;
    let (tx, mut sent) = tokio::sync::mpsc::unbounded_channel();
    *i.queue_tx.lock().unwrap() = Some(tx);
    i.by_name.lock().unwrap().insert("小寇".into(), CW { thread_id: new.into(), path: None });
    let waiting = |closed_at: Option<u64>| {
        i.outstanding.lock().unwrap().insert("信".into(), Out { thread_id: old.into(), name: "小寇".into(), closed_at, text: Some("還沒輪到的".into()), ..Out::default() });
        (i.sent_on("信"), i.outstanding.lock().unwrap().contains_key("信"))
    };
    assert_eq!(waiting(None), (false, true), "剛看到關掉，那封可能才做完，要再讀一次紀錄才算數");
    assert!(sent.try_recv().is_err());
    assert_eq!(waiting(Some(1)), (true, false));
    assert_eq!(sent.try_recv().unwrap(), ("信".to_string(), "小寇".to_string(), "還沒輪到的".to_string()));
}
