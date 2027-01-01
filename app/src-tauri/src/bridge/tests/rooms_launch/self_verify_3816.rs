use super::*;

const REOPEN: &str = "[自驗 #3816] 關掉第一個再開同名（應開得起來） 過";

#[tokio::test]
async fn _3816_先被擋_之後同名開到已開啟_才寫一次() {
    let mut l = lharness(|s, p| FakeEnv::new(s, p), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.l.hold_same_name_for_test(&json!({"id": uid(9), "name": "T-重開"}));
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-重開", &cwd, json!({})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(results(&l.h), vec![json!({"id": uid(1), "status": "ok", "detail": "T-重開 已開啟"})]);
    wait_until(|| l.h.core.log.count(REOPEN) == 1).await;
    assert!(!l.l.held_for_test(), "寫過就清掉");
}

#[tokio::test]
async fn _3816_沒被擋過的平常開窗_不寫() {
    let mut l = lharness(|s, p| FakeEnv::new(s, p), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-平常", &cwd, json!({})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_eq!(l.h.core.log.count(REOPEN), 0);
}

#[tokio::test]
async fn _3816_先被擋_同名啟動了但沒出現在名單_不寫_名字留著() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| e.appear = false), (100, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.l.hold_same_name_for_test(&json!({"id": uid(9), "name": "T-沒出現"}));
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-沒出現", &cwd, json!({})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| !results(&l.h).is_empty()).await;
    assert_ne!(results(&l.h)[0]["status"], "ok", "{:?}", results(&l.h));
    assert_eq!(l.env.started.lock().unwrap().len(), 1, "程序有啟動");
    assert_eq!(l.h.core.log.count(REOPEN), 0, "沒出現在名單，不能寫過");
    assert!(l.l.held_for_test(), "名字還留著，下次真的開好才寫");
}
