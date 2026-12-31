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
async fn _8809_電腦時鐘往回撥以後_codex_才開始做的信_不當成被中斷() {
    if !alone(module_path!(), "_8809_電腦時鐘往回撥以後_codex_才開始做的信_不當成被中斷") {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    set_back();
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    cx.set_state(|s| s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap()["startedAt"] = json!(now() / 1000));
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    assert!(h.bodies().is_empty(), "{:?}", h.bodies());
    cx.set_state(|s| {
        let t = s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap();
        (t["status"], t["completedAt"]) = (json!("completed"), json!(now() / 1000 + 5));
        t["items"].as_array_mut().unwrap().push(json!({"type": "agentMessage", "text": "報價是 3 萬", "phase": "final_answer"}));
    });
    told(&mut h, "報價是 3 萬").await;
}

#[tokio::test]
async fn _8809_時鐘追上視窗開著的時間以後_還在做的信也不當成被中斷() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let home = &cx.env.iter().find(|(k, _)| k == "CODEX_HOME").unwrap().1;
    let mut h = codex_eh(&cx, &[]).await;
    let ahead = std::time::SystemTime::now() + Duration::from_secs(6);
    std::fs::File::options().write(true).open(Path::new(home).join("thread-writer-locks").join(format!("{CA}.lock"))).unwrap().set_modified(ahead).unwrap();
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    cx.set_state(|s| s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap()["startedAt"] = json!(now() / 1000 - 1));
    while std::time::SystemTime::now() < ahead + Duration::from_millis(1_500) {
        tokio::time::sleep(Duration::from_millis(100)).await;
        while let Ok(ev) = h.rx.try_recv() {
            h.core.on_engine_event(ev, now()).await;
        }
    }
    assert!(h.bodies().is_empty(), "{:?}", h.bodies());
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
