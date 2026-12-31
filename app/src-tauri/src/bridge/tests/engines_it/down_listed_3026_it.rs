use super::*;

const WHY: &str = "Gemini 工作者目前沒有在跑：起不來：這台電腦找不到 asn-no-such-command-xyz";

fn folder_of(admin: &ByShown) -> (std::path::PathBuf, std::path::PathBuf) {
    let cwd = std::path::PathBuf::from(admin.info("Gemini").unwrap()["cwd"].as_str().unwrap());
    let away = cwd.with_file_name("搬走了");
    (cwd, away)
}

async fn reopen(h: &mut EH, admin: &ByShown) -> Result<(), String> {
    let (a, key) = (admin.0.clone(), admin.0.key_of("Gemini").unwrap());
    let r = tokio::task::spawn_blocking(move || a.restart(&key).and_then(|_| a.wait_started(&key, std::time::Duration::from_secs(10)))).await.unwrap();
    relist(h).await;
    r
}

async fn relist(h: &mut EH) {
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
}

fn sent_up(h: &EH) -> Vec<Value> {
    h.last_roster()["agents"].as_array().unwrap().iter().filter(|w| w["engine"] == "gemini").cloned().collect()
}

fn names(h: &EH, engine: &str) -> Vec<String> {
    h.last_roster()["agents"].as_array().unwrap().iter().filter(|w| w["engine"] == engine).map(|w| w["name"].as_str().unwrap().to_string()).collect()
}

fn row(h: &EH) -> (Value, Value) {
    let up = sent_up(h);
    assert_eq!(up.len(), 1, "{}", h.last_roster());
    (up[0]["status"].clone(), up[0]["partner_id"].clone())
}

async fn all_down(h: &EH) {
    for _ in 0..600 {
        h.set.refresh_all().await;
        if !h.set.windows().iter().any(|w| w.engine == "acp") {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("還沒標成起不來：{}", h.log_text());
}

fn new_bridge(h: &mut EH) {
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now());
    h.core.set_engines(h.set.clone());
}

fn never_seen(h: &mut EH) {
    std::fs::remove_file(h.work.path().join(crate::bridge::known::KNOWN_FILE)).unwrap();
    std::fs::remove_file(h.work.path().join(crate::partner::store::PARTNER_DIRECTORY_FILE)).unwrap();
    let mut st = h.fr.st.lock().unwrap();
    st.partner_resp = Some(json!({"ok": true, "partners": []}));
    st.partner_posts.clear();
    st.claims.posts.clear();
    drop(st);
    new_bridge(h);
}

async fn broken() -> EH {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"command": "asn-no-such-command-xyz", "args": []}))])), &[], "acp", &[]).await;
    all_down(&h).await;
    relist(&mut h).await;
    assert_eq!(h.core.roster.iter().filter(|w| w.engine == "acp").count(), 0);
    h
}

#[tokio::test]
async fn _3026_起不來時還是同一位_標已停止_看得到原因_重開成功就回來() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |_| true).await;
    relist(&mut h).await;
    let (_, who) = row(&h);
    assert!(who.is_string());
    assert_eq!(admin.info("Gemini").unwrap()["not_running_why"], Value::Null, "在跑的不寫原因");
    let (cwd, away) = folder_of(&admin);
    std::fs::rename(&cwd, &away).unwrap();
    assert!(reopen(&mut h, &admin).await.is_err());
    assert_eq!(row(&h), (json!("stopped"), who.clone()), "同一位留在名單上");
    let info = admin.info("Gemini").unwrap();
    assert_eq!((&info["status"], &info["process_running"]), (&json!("stopped"), &json!(false)));
    assert!(info["not_running_why"].as_str().unwrap().contains("工作資料夾不見了"), "{info}");
    assert!(reopen(&mut h, &admin).await.is_err(), "還是壞的：重開照實說沒有成功");
    assert_eq!(row(&h).0, json!("stopped"));
    std::fs::rename(&away, &cwd).unwrap();
    assert_eq!(reopen(&mut h, &admin).await, Ok(()));
    assert_eq!(row(&h), (json!("idle"), who), "同一位回來");
    h.put_pull(to_agent(1, "Gemini", "回來了")).await;
    h.wait("回覆", |h| h.fr.sent().iter().any(|s| s["reply_to"] == uid(1).as_str())).await;
}

#[tokio::test]
async fn _3026_一開始就起不來的也在名單上_寄給它的信照舊回沒有在跑() {
    let mut h = broken().await;
    let (status, who) = row(&h);
    assert_eq!((status, who.is_string()), (json!("stopped"), true));
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    assert!(h.bodies().iter().any(|b| b.contains(WHY)), "{:?}", h.bodies());
}

#[tokio::test]
async fn _3026_本人寄給起不來的那位_照舊先留著_重開好了就送() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |_| true).await;
    relist(&mut h).await;
    let (cwd, away) = folder_of(&admin);
    std::fs::rename(&cwd, &away).unwrap();
    assert!(reopen(&mut h, &admin).await.is_err());
    h.put_pull(mail(1, json!({"trust": "owner", "from_node": "P", "from_agent": "u:3cda66252c34", "sender_display": "擁有者", "to_agent": "Gemini", "body": "等你回來再看", "created_at": crate::quota_core::iso_secs(now() as i64)}))).await;
    h.put_pull(to_agent(2, "Gemini", "在嗎")).await;
    assert!(h.fr.acked().contains(&uid(2)), "別的夥伴寄的照舊當場說明");
    assert!(!h.fr.acked().contains(&uid(1)), "本人的先留著：{:?}", h.bodies());
    std::fs::rename(&away, &cwd).unwrap();
    assert_eq!(reopen(&mut h, &admin).await, Ok(()));
    h.core.pull("test", now()).await;
    h.wait("本人收到回覆", |h| h.fr.acked().contains(&uid(1)) && h.fr.sent().iter().any(|s| s["reply_to"] == uid(1).as_str())).await;
}

#[tokio::test]
async fn _3026_起不來的和開著的視窗同名_名單只列收得到信的那一扇() {
    let mut h = broken().await;
    put_session(h.sessions.path(), 5000, "Gemini", "idle", 100);
    relist(&mut h).await;
    assert_eq!(sent_up(&h), Vec::<Value>::new(), "同名的兩筆一起送，後台會整批不收：{}", h.last_roster());
    assert_eq!(names(&h, "claude"), ["Gemini"]);
}

#[tokio::test]
async fn _3026_起不來的在別處封存_存檔記下來_下次開_asn_不建回() {
    let mut h = broken().await;
    never_seen(&mut h);
    relist(&mut h).await;
    relist(&mut h).await;
    let who = row(&h).1;
    h.core.cfg.archive_sync = true;
    h.fr.st.lock().unwrap().list_resp = Some(json!({"members": [{"id": h.core.cfg.node.clone(), "archived_keys": [who]}]}));
    h.core.archive_tick(now()).await;
    assert_eq!(crate::bridge::known::archived_workers_in(h.work.path()).unwrap().len(), 1, "{}", h.log_text());
}

#[tokio::test]
async fn _3026_預設收件人起不來_沒指定收件人的信照舊留給本人() {
    let mut h = broken().await;
    let data = tempfile::tempdir().unwrap();
    crate::bridge::write_settings(data.path(), crate::bridge::BridgeSettings { unaddressed_to: "Gemini".into(), ..Default::default() }).unwrap();
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    h.put_pull(mail(2, json!({ "to_agent": null, "body": "給本人的" }))).await;
    h.put_pull(to_agent(3, "Gemini", "再問一次")).await;
    assert!(h.fr.acked().contains(&uid(3)), "後一封處理完了");
    assert!(!h.fr.acked().contains(&uid(2)), "留在信箱給本人：{:?}", h.bodies());
}

#[tokio::test]
async fn _3026_開著的視窗要換成後台能用的名字_避開起不來那位的名字_兩位都看得到() {
    let mut h = eh(Some(json!([worker("Gemini-2", "acp", json!({"command": "asn-no-such-command-xyz", "args": []}))])), &[], "acp", &[]).await;
    all_down(&h).await;
    never_seen(&mut h);
    put_session(h.sessions.path(), 5000, "Gemini 2", "idle", 100);
    relist(&mut h).await;
    relist(&mut h).await;
    assert_eq!(names(&h, "gemini"), ["Gemini-2"]);
    let open = names(&h, "claude");
    assert!(open.len() == 1 && open[0] != "Gemini-2" && !open[0].contains(' '), "{open:?}");
}

#[tokio::test]
async fn _3026_同名的視窗重開_asn_後還沒接回來_信照舊先留著_不因為起不來那位退回() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"command": "asn-no-such-command-xyz", "args": []}))])), &[], "acp", &[("Gemini", "idle")]).await;
    all_down(&h).await;
    relist(&mut h).await;
    relist(&mut h).await;
    assert_eq!(names(&h, "claude"), ["Gemini"]);
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    new_bridge(&mut h);
    relist(&mut h).await;
    assert_eq!((names(&h, "gemini"), names(&h, "claude").len()), (vec!["Gemini".to_string()], 0));
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    assert!(!h.fr.acked().contains(&uid(1)), "{:?}", h.bodies());
}

#[tokio::test]
async fn _3026_從沒開成過的那位_第一輪就拿到編號_同步給後台() {
    let mut h = broken().await;
    never_seen(&mut h);
    relist(&mut h).await;
    let st = h.fr.st.lock().unwrap();
    let asked = st.claims.posts.iter().find(|p| p["engine"] == "gemini").unwrap_or_else(|| panic!("{:?}", st.claims.posts));
    let given = format!("p_{}", &asked["claim_key"].as_str().unwrap()[..20]);
    let synced = st.partner_posts.last().unwrap()["windows"].as_array().unwrap();
    assert!(synced.iter().any(|w| w["engine"] == "gemini" && w["partner_id"] == given.as_str()), "{synced:?}");
}

#[tokio::test]
async fn _3026_後台要把別的視窗併進起不來那位_略過_兩位各自的編號都沒動() {
    let mut h = broken().await;
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    put_session(h.sessions.path(), 5000, "T-乙", "idle", 100);
    relist(&mut h).await;
    relist(&mut h).await;
    let ids = |h: &EH| h.last_roster()["agents"].as_array().unwrap().iter().filter(|w| w["engine"] != "asn").map(|w| w["partner_id"].clone()).collect::<Vec<_>>();
    let before = ids(&h);
    assert!(before.len() == 2 && before.iter().all(Value::is_string), "{before:?}");
    h.fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": [{"name": "T-乙", "partner_id": before[1], "replaced": before[0]}]}));
    relist(&mut h).await;
    relist(&mut h).await;
    assert_eq!(ids(&h), before);
}

#[tokio::test]
async fn _3026_剛改名就起不來_名單還沒重讀那一輪_不會新舊名字各列一筆() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |_| true).await;
    relist(&mut h).await;
    h.put_pull(to_agent(1, "Gemini", "先說一句")).await;
    h.wait("回覆", |h| h.fr.sent().iter().any(|s| s["reply_to"] == uid(1).as_str())).await;
    relist(&mut h).await;
    let (cwd, away) = folder_of(&admin);
    let (a, key) = (admin.0.clone(), admin.0.key_of("Gemini").unwrap());
    tokio::task::spawn_blocking(move || {
        a.rename(&key, "Gemini-3").unwrap();
        a.wait_started(&key, std::time::Duration::from_secs(60)).unwrap();
        std::fs::rename(&cwd, &away).unwrap();
        a.restart(&key).unwrap();
        a.wait_started(&key, std::time::Duration::from_secs(10)).unwrap_err()
    })
    .await
    .unwrap();
    h.core.refresh_roster(now()).await;
    assert_eq!(sent_up(&h).len(), 1, "{}", h.last_roster());
    relist(&mut h).await;
    assert_eq!((names(&h, "gemini"), row(&h).0), (vec!["Gemini-3".to_string()], json!("stopped")));
}
