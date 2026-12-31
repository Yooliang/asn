use super::*;

#[tokio::test]
async fn _8955_asn終端開成了但分頁沒改名_回報_ok_並說清楚_不回失敗() {
    let mut l = lharness(|s, p| term_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-沒改名", &cwd, json!({"profile": "gemini-term"})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "ok", "detail": "T-沒改名 已在 asn終端開啟，但分頁名字沒有改成功，請先到那台電腦看一下，不要急著再開一次"})]);
    assert_eq!(log_status(&l.h), vec!["spawned", "ok"]);
    assert_eq!(l.env.term_started.lock().unwrap().len(), 1);
    assert!(l.rx.try_recv().is_err());
}
