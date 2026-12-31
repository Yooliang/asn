use super::*;
use crate::clock_set_back_tests::{alone, set_back};
use std::time::Duration;

async fn queued(extra: &[(&str, &str)]) -> (EH, Cx, tempfile::TempDir) {
    let d = tempfile::tempdir().unwrap();
    let extra: Vec<_> = extra.iter().copied().chain([("FAKE_CODEX_HOLD", "1")]).collect();
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "updatedAt": 3000})], &[CA], true, false, &extra);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    (h, cx, d)
}

async fn told(h: &mut EH, what: &str) {
    let done = tokio::time::timeout(Duration::from_secs(15), h.wait(what, |h| h.bodies().iter().any(|b| b.contains(what)))).await;
    assert!(done.is_ok(), "時鐘往回撥之後要照時間說：{:?} {}", h.bodies(), h.log_text());
}

#[tokio::test]
async fn _8809_等_codex_回覆時電腦時鐘往回撥_照時間告訴寄件人_撥了再重開也一樣() {
    if !alone(module_path!(), "_8809_等_codex_回覆時電腦時鐘往回撥_照時間告訴寄件人_撥了再重開也一樣") {
        return;
    }
    for reopen in [false, true] {
        let (mut h, _cx, _d) = queued(&[("IRORI_CODEX_OUTSTANDING_MAX_MS", "3000")]).await;
        if reopen {
            h.core.flush();
            h.set.stop();
            set_back();
            h.restart().await;
        } else {
            set_back();
        }
        told(&mut h, "過了一天，不再等它").await;
    }
}

#[tokio::test]
async fn _8809_視窗關著時電腦時鐘往回撥_照時間說還沒開始處理() {
    if !alone(module_path!(), "_8809_視窗關著時電腦時鐘往回撥_照時間說還沒開始處理") {
        return;
    }
    let (mut h, cx, _d) = queued(&[("IRORI_CODEX_DRAIN_WARN_MS", "3000")]).await;
    let home = &cx.env.iter().find(|(k, _)| k == "CODEX_HOME").unwrap().1;
    std::fs::remove_file(Path::new(home).join("thread-writer-locks").join(format!("{CA}.lock"))).unwrap();
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    set_back();
    told(&mut h, "它的視窗關掉了").await;
}
