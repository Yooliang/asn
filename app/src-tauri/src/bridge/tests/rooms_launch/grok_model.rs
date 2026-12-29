use super::*;

#[tokio::test]
async fn 遠端開_grok_指定型號_核對_grok_自己的清單_型號帶進佇列() {
    let mut l = lharness(|s, p| model_env(s, p, |e| { e.bg_outcome = Some(Ok(())); e.bg_worker_records = true; }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok", "model": "grok-4.6"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(*l.env.enqueued_models.lock().unwrap(), vec![Some("grok-4.6".to_string())]);
    let r = results(&l.h);
    assert_eq!((r[0]["status"].as_str(), r[0]["model_used"].as_str()), (Some("ok"), Some("grok-4.6")), "{r:?}");
    let _ = l.rx.recv().await;
    let mut u = lharness(|s, p| model_env(s, p, |e| e.grok_list = None), (30_000, 60_000, 20)).await;
    let cwd = u.proj.path().to_path_buf();
    u.h.fr.st.lock().unwrap().launches.push(lreq(1, "小格", &cwd, json!({"profile": "grok", "model": "grok-4.6"})));
    u.h.core.pull("bell", T0).await;
    assert_eq!(results(&u.h)[0]["detail"], launcher::bg_list_unreadable());
    assert!(u.env.enqueued.lock().unwrap().is_empty());
}
