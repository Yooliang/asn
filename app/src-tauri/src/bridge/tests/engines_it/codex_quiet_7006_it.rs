use super::*;

const MIN: u64 = 60_000;

fn talk(id: &str, folder: &str, status: &str) -> Value {
    json!({"id": id, "name": folder, "cwdName": folder, "updatedAt": 3000, "turns": [{"id": "t1", "status": status, "startedAt": now() / 1000 + 5, "items": []}]})
}

fn written(base: &Path, id: &str, ago_ms: u64) -> u64 {
    let at = now() - ago_ms;
    let f = std::fs::OpenOptions::new().append(true).open(base.join(format!("rollout-{id}.jsonl"))).unwrap();
    f.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(at)).unwrap();
    at
}

fn row(h: &EH, folder: &str) -> Value {
    let body = h.last_roster();
    body["agents"].as_array().unwrap().iter().find(|a| a["cwd_label"] == folder).cloned().unwrap_or_else(|| panic!("{body}"))
}

#[tokio::test]
async fn _7006_codex_忙碌超過十分鐘對話檔沒動_名單帶最後動的時間_剛動過或閒置的不帶() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![talk(CA, "proj-a", "inProgress"), talk(CB, "proj-b", "completed")], &[CA, CB], true, false, &[]);
    let at = written(d.path(), CA, 11 * MIN);
    written(d.path(), CB, 60 * MIN);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!((row(&h, "proj-a")["status"].as_str(), row(&h, "proj-a")["progress_at"].as_u64()), (Some("busy"), Some(at)));
    assert_eq!(row(&h, "proj-b").get("progress_at"), None, "閒置的不算卡住");

    written(d.path(), CA, 9 * MIN);
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(row(&h, "proj-a").get("progress_at"), None, "還沒滿十分鐘不帶，名單不會一直多報");
}
