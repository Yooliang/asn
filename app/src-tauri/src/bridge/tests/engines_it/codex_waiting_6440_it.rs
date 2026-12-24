use super::*;

fn screen(h: &EH, thread: &str, code: &str, at: u64) {
    let dir = h.home.path().join(".asn").join("screen");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{thread}.json")), json!({ "sessionId": thread, "code": code, "at": at }).to_string()).unwrap();
}

fn both_busy() -> Vec<Value> {
    let open = json!([{"id": "t", "status": "inProgress", "completedAt": null, "items": []}]);
    vec![
        json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000, "turns": open}),
        json!({"id": CB, "name": "視窗乙", "cwdName": "proj-b", "updatedAt": 2000, "turns": open}),
    ]
}

async fn roster(h: &mut EH) -> Vec<(String, String, Option<String>)> {
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    let mut out: Vec<_> = agents.iter().filter(|a| a["engine"] == "codex").map(|a| (a["cwd_label"].as_str().unwrap().to_string(), a["status"].as_str().unwrap().to_string(), a["detail"].as_str().map(String::from))).collect();
    out.sort();
    out
}

fn row(folder: &str, status: &str, detail: Option<&str>) -> (String, String, Option<String>) {
    (folder.into(), status.into(), detail.map(String::from))
}

#[tokio::test]
async fn codex_停在核准_名單是等你回應_另一位照舊忙碌_畫面往下走就回到忙碌_6440() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), both_busy(), &[CA, CB], true, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!(roster(&mut h).await, [row("proj-a", "busy", None), row("proj-b", "busy", None)], "沒有讀到畫面的照舊是忙碌");
    screen(&h, CA, "codex_approval", now());
    assert_eq!(roster(&mut h).await, [row("proj-a", "waiting", Some("等你回答：權限")), row("proj-b", "busy", None)]);
    std::fs::remove_file(h.home.path().join(".asn/screen").join(format!("{CA}.json"))).unwrap();
    assert_eq!(roster(&mut h).await, [row("proj-a", "busy", None), row("proj-b", "busy", None)]);
}

#[tokio::test]
async fn codex_舊的_別種的_讀不懂的畫面判斷不算_這一輪做完了也不算_6440() {
    let d = tempfile::tempdir().unwrap();
    let mut threads = both_busy();
    threads[1]["turns"] = json!([]);
    let cx = codex_fx(d.path(), threads, &[CA, CB], true, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    let calm = [row("proj-a", "busy", None), row("proj-b", "idle", None)];
    screen(&h, CB, "codex_approval", now());
    screen(&h, CA, "codex_approval", now() - 121_000);
    assert_eq!(roster(&mut h).await, calm, "兩分鐘前的判斷、這一輪已經做完");
    for code in ["permission", "login", "nope"] {
        screen(&h, CA, code, now());
        assert_eq!(roster(&mut h).await, calm, "{code}");
    }
    let dir = h.home.path().join(".asn/screen");
    std::fs::write(dir.join(format!("{CA}.json")), json!({ "sessionId": CB, "code": "codex_approval", "at": now() }).to_string()).unwrap();
    assert_eq!(roster(&mut h).await, calm, "檔案裡寫的是別條對話");
}

#[tokio::test]
async fn codex_要重新登入_額度用完蓋過停在核准_6440() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), both_busy(), &[CA], false, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    screen(&h, CA, "codex_approval", now());
    assert_eq!(roster(&mut h).await, [row("proj-a", "login-required", None)]);
    cx.set_state(|s| {
        s["login"] = json!(true);
        s["limit"] = json!(true);
    });
    assert_eq!(roster(&mut h).await, [row("proj-a", "limit", None)]);
    cx.set_state(|s| s["limit"] = json!(false));
    assert_eq!(roster(&mut h).await, [row("proj-a", "waiting", Some("等你回答：權限"))]);
}
