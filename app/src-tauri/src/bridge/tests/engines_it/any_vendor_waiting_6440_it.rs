use super::*;

fn screen(h: &EH, thread: &str, code: &str, at: u64) {
    screen_of(h, thread, thread, code, at);
}

fn screen_of(h: &EH, file: &str, thread: &str, code: &str, at: u64) {
    let dir = h.core.cfg.status_dir.with_file_name(crate::bridge::roster::SCREEN_DIR);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{file}.json")), json!({ "sessionId": thread, "code": code, "at": at }).to_string()).unwrap();
}

fn both_busy() -> Vec<Value> {
    let open = json!([{"id": "t", "status": "inProgress", "completedAt": null, "items": []}]);
    vec![
        json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000, "turns": open}),
        json!({"id": CB, "name": "視窗乙", "cwdName": "proj-b", "updatedAt": 2000, "turns": open}),
    ]
}

fn listed(h: &EH) -> Vec<(String, String, Option<String>)> {
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    let mut out: Vec<_> = agents.iter().filter(|a| a["engine"] == "codex").map(|a| (a["cwd_label"].as_str().unwrap().to_string(), a["status"].as_str().unwrap().to_string(), a["detail"].as_str().map(String::from))).collect();
    out.sort();
    out
}

async fn roster(h: &mut EH) -> Vec<(String, String, Option<String>)> {
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    listed(h)
}

fn row(folder: &str, status: &str, detail: Option<&str>) -> (String, String, Option<String>) {
    (folder.into(), status.into(), detail.map(String::from))
}

#[tokio::test]
async fn 忙到一半停在選項框_名單帶上那句說明_另一位照舊_走了就拿掉_6440() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), both_busy(), &[CA, CB], true, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    let calm = [row("proj-a", "busy", None), row("proj-b", "busy", None)];
    assert_eq!(roster(&mut h).await, calm);
    screen(&h, CA, "permission", now());
    assert_eq!(roster(&mut h).await, [row("proj-a", "busy", Some("等你回答：權限")), row("proj-b", "busy", None)]);
    screen(&h, CA, "permission", now() - 121_000);
    assert_eq!(roster(&mut h).await, calm, "兩分鐘前的判斷不算");
    screen_of(&h, CA, CB, "permission", now());
    assert_eq!(roster(&mut h).await, calm, "寫的是別條對話");
}

#[tokio::test]
async fn 這一輪做完了_要重新登入_都不帶_6440() {
    let d = tempfile::tempdir().unwrap();
    let mut threads = both_busy();
    threads[1]["turns"] = json!([]);
    let cx = codex_fx(d.path(), threads, &[CA, CB], true, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    screen(&h, CB, "permission", now());
    assert_eq!(roster(&mut h).await, [row("proj-a", "busy", None), row("proj-b", "idle", None)]);
    screen(&h, CA, "permission", now());
    cx.set_state(|s| s["login"] = json!(false));
    assert_eq!(roster(&mut h).await[0], row("proj-a", "login-required", None));
}

#[tokio::test]
async fn 停在框上馬上補報名單_不等下一輪_同一個框不重報_6440() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), both_busy(), &[CA, CB], true, false, &[]);
    let mut h = codex_eh(&cx, &[("T-甲", "idle")]).await;
    roster(&mut h).await;
    let later = now() + 60_000;
    assert!(!h.core.watch_local(later).await, "什麼都沒變就不報");
    screen(&h, CB, "permission", later);
    assert!(h.core.watch_local(later + 1_000).await);
    assert_eq!(listed(&h)[1], row("proj-b", "busy", Some("等你回答：權限")));
    assert!(!h.core.watch_local(later + 62_000).await, "還是同一個框");
}
