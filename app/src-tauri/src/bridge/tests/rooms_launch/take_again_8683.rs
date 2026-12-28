use super::*;

const EMPTY: fn() -> Value = || json!({});

fn give(h: &H, rows: Vec<Value>) {
    h.fr.st.lock().unwrap().launches = rows;
}

fn said(h: &H) -> Vec<(String, String)> {
    results(h).iter().map(|r| (r["id"].as_str().unwrap().to_string(), r["status"].as_str().unwrap().to_string())).collect()
}

#[tokio::test]
async fn _8683_第一次沒收到的開窗_再給時照開_一直再給也只開一扇_結果報一次() {
    let l = lharness(|s, p| FakeEnv::new(s, p), (5_000, 6_000, 20)).await;
    let row = |taken: u64| lreq(1, "小助手", l.proj.path(), json!({ "again": true, "taken_sec": taken, "age_sec": taken + 10 }));
    for taken in [20, 25, 30] {
        give(&l.h, vec![row(taken)]);
        l.l.pull().await;
    }
    wait_until(|| said(&l.h).iter().any(|(_, s)| s == "ok")).await;
    give(&l.h, vec![row(35)]);
    l.l.pull().await;
    let (again, _rx) = Launcher::new(Arc::new(Relay::new(l.h.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into())), l.h.core.log.clone(), l.h.work.path().to_path_buf(), l.env.clone(), Arc::new(|| Some(vec![])));
    give(&l.h, vec![row(40)]);
    again.pull().await;
    assert_eq!(l.env.started.lock().unwrap().len(), 1, "同一個程式裡重開收發橋也不再開");
    assert_eq!(said(&l.h), [(uid(1), "ok".to_string())]);
}

#[tokio::test]
async fn _8683_重開_asn_之前交出的_或太晚才送到的_不開_說清楚再按一次() {
    let l = lharness(|s, p| FakeEnv::new(s, p), (5_000, 6_000, 20)).await;
    let row = |n: u32, taken: u64, age: u64| lreq(n, &format!("小助手{n}"), l.proj.path(), json!({ "again": true, "taken_sec": taken, "age_sec": age }));
    for _ in 0..2 {
        give(&l.h, vec![row(1, 9_000, 9_010), row(2, 100, 200)]);
        l.l.pull().await;
    }
    assert!(l.env.started.lock().unwrap().is_empty());
    let got = results(&l.h);
    assert_eq!(got.iter().map(|r| r["detail"].as_str().unwrap()).collect::<Vec<_>>(), [crate::handed::UNSURE, crate::handed::TOO_LATE]);
    assert!(got.iter().all(|r| r["status"] == "failed" && r["detail"].as_str().unwrap().contains("再按一次")));
}

#[tokio::test]
async fn _8683_舊後台給的列沒有新欄位_照舊開() {
    let l = lharness(|s, p| FakeEnv::new(s, p), (5_000, 6_000, 20)).await;
    give(&l.h, vec![lreq(3, "小助手", l.proj.path(), EMPTY())]);
    l.l.pull().await;
    wait_until(|| said(&l.h) == [(uid(3), "ok".to_string())]).await;
    assert_eq!(l.env.started.lock().unwrap().len(), 1);
}
