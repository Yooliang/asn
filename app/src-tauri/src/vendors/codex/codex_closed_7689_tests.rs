use super::*;

fn lock_of(cx: &Cx, id: &str) -> std::path::PathBuf {
    let home = &cx.env.iter().find(|(k, _)| k == "CODEX_HOME").unwrap().1;
    std::path::Path::new(home).join("thread-writer-locks").join(format!("{id}.lock"))
}

fn now_secs() -> u64 {
    now() / 1000
}

fn status_of(h: &EH) -> Value {
    h.last_roster()["agents"].as_array().unwrap().iter().find(|a| a["engine"] == "codex").cloned().unwrap()["status"].clone()
}

fn half_way(started: u64) -> Value {
    json!({"id": CA, "name": "視窗甲", "updatedAt": 3000, "turns": [{"id": "cut", "status": "interrupted", "completedAt": null, "startedAt": started, "items": []}]})
}

#[tokio::test]
async fn 做到一半被關掉的那一輪_接回來以後不算忙碌_正在做的照舊忙碌() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![half_way(now_secs() - 60)], &[CA], true, false, &[]);
    assert_eq!(status_of(&codex_eh(&cx, &[]).await), "idle", "開始的時間比這次開窗早：上次被切斷的");
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![half_way(now_secs() + 1)], &[CA], true, false, &[]);
    assert_eq!(status_of(&codex_eh(&cx, &[]).await), "busy", "開窗以後才開始的：正在做");
}

#[tokio::test]
async fn 做到一半視窗被關掉_寄件人收到這一輪被中斷() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(h.fr.sent().is_empty(), "視窗還開著：等它做完");
    std::fs::remove_file(lock_of(&cx, CA)).unwrap();
    h.wait("中斷通知", |h| h.bodies().iter().any(|b| b.contains("這一輪被中斷了"))).await;
    assert_eq!(h.fr.sent().len(), 1);
}
