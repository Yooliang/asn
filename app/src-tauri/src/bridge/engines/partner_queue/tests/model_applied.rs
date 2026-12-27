use super::*;

#[tokio::test]
async fn grok_開的時候指定型號_真的套用了才記下_沒套用就照實顯示目前的型號() {
    for (running, recorded) in [("grok-4.6", Some("grok-4.6")), ("grok-4.7", None)] {
        let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let env = env_for(cwd.path());
        let (eng, seen) = model_engine_running(work.path(), &env, Arc::new(AtomicBool::new(false)), false, Some(running));
        std::fs::write(work.path().join(QUEUE_FILE), format!("{}\n", queue_line_model("grok", "小格", cwd.path(), "grok-4.6"))).unwrap();
        eng.poll();
        wait_for(|| !seen.lock().unwrap().is_empty()).await;
        assert_eq!(*seen.lock().unwrap(), vec!["grok-4.6".to_string()], "工作者建立時用項目的型號");
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let shown = eng.list().await.unwrap().pop().and_then(|w| w.model);
        assert_eq!(shown.as_deref(), Some(running), "名單寫實際在用的型號");
        let key = newest_key(work.path()).unwrap();
        assert_eq!(models_of(work.path()).get(&key).map(String::as_str), recorded, "{running}");
        eng.stop();
    }
}
