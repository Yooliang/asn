use super::*;

fn read_tool(p: &Path) -> String {
    format!("@@TOOL read_file {}", json!({ "Path": p.display().to_string() }))
}

fn step_out(brain: &Path, conv: &str, n: &str) -> PathBuf {
    let dir = brain.join(conv).join(".system_generated").join("steps").join(n);
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("output.txt");
    std::fs::write(&f, "很長的輸出").unwrap();
    f
}

#[tokio::test]
async fn _3823_agy_讀這段對話自己的指令長輸出_照常做完_不中止() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "先開對話")).await;
    h.wait("第一輪", |h| h.bodies().len() == 1).await;
    let sid = session_of(&h, "wid-Gemini");
    let brain = uh.path().join(".gemini").join("antigravity-cli").join("brain");
    let own = step_out(&brain, &sid, "3");
    h.put_pull(to_agent(2, "Gemini", &read_tool(&own))).await;
    h.wait("讀完回覆", |h| h.bodies().len() == 2).await;
    let b = h.bodies().remove(1);
    assert!(b.contains("tool-done: read_file"), "{b}");
    assert!(!b.contains("想做不被允許的事") && !b.contains("（收發室）"), "{b}");
    assert!(!h.log_text().contains("接回同一段對話"), "{}", h.log_text());
}

#[tokio::test]
async fn _3823_agy_讀別段對話的長輸出_中止後接回同一段請它換方法_回覆附一行() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "先開對話")).await;
    h.wait("第一輪", |h| h.bodies().len() == 1).await;
    let brain = uh.path().join(".gemini").join("antigravity-cli").join("brain");
    let other = step_out(&brain, "conv-other", "3");
    h.put_pull(to_agent(2, "Gemini", &read_tool(&other))).await;
    h.wait("換方法後回覆", |h| h.bodies().len() == 2).await;
    let b = h.bodies().remove(1);
    assert!(b.contains("收到：（收發室）這個位置不能讀") && b.contains("[第3輪"), "{b}");
    assert!(!b.contains("想做不被允許的事"), "{b}");
    assert!(b.contains(&format!("（收發室）中途有一次讀到不允許的位置：{}，已中止並請它換方法。", other.display())), "{b}");
    assert!(h.log_text().contains("接回同一段對話"), "{}", h.log_text());
    h.put_pull(to_agent(3, "Gemini", "還在嗎")).await;
    h.wait("下一封", |h| h.bodies().iter().any(|b| b.contains("還在嗎 [第4輪"))).await;
}

#[tokio::test]
async fn _3823_agy_讀登入資料_不給換方法_直接中止() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    std::fs::create_dir_all(uh.path().join(".gemini")).unwrap();
    let creds = uh.path().join(".gemini").join("oauth_creds.json");
    std::fs::write(&creds, "{}").unwrap();
    h.put_pull(to_agent(1, "Gemini", &read_tool(&creds))).await;
    h.wait("讀取被中止", |h| h.bodies().iter().any(|b| b.contains("想做不被允許的事"))).await;
    assert!(!h.log_text().contains("接回同一段對話"), "{}", h.log_text());
}

async fn quiet_turn(uh: &tempfile::TempDir, message: &str, want: &str) -> (String, String) {
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"turn_timeout_ms": 3000}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", message)).await;
    h.wait(want, |h| h.bodies().iter().any(|b| b.contains(want))).await;
    (h.bodies().remove(0), h.log_text())
}

fn subagent_message(uh: &tempfile::TempDir, ms: u64, mode: &str) -> String {
    let brain = uh.path().join(".gemini").join("antigravity-cli").join("brain");
    format!("@@SUBAGENT {} {ms} {mode}", brain.display())
}

#[tokio::test]
async fn _3865_agy_主輸出安靜但子代理還在寫記錄_超過安靜上限也不中止() {
    let uh = agy_home();
    let (reply, log) = quiet_turn(&uh, &subagent_message(&uh, 7000, "busy"), "sub-done").await;
    assert!(!reply.contains("太久沒有動靜"), "{reply}");
    assert!(log.contains("子代理還在寫記錄"), "{log}");
}

#[tokio::test]
async fn _3865_agy_子代理也沒再寫記錄_照原本中止() {
    let uh = agy_home();
    let (reply, _) = quiet_turn(&uh, &subagent_message(&uh, 20000, "silent"), "太久沒有動靜").await;
    assert!(!reply.contains("sub-done"), "{reply}");
}

#[tokio::test]
async fn _5536_agy_子代理還在寫但整輪超過上限_通知說做太久不說沒動靜() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"turn_timeout_ms": 3000, "turn_max_ms": 5000}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", &subagent_message(&uh, 20000, "busy"))).await;
    h.wait("超過整輪上限", |h| h.bodies().iter().any(|b| b.contains("超過整輪上限"))).await;
    let reply = h.bodies().remove(0);
    assert!(!reply.contains("太久沒有動靜"), "{reply}");
    assert!(h.log_text().contains("code=turn-too-long"), "{}", h.log_text());
}

#[tokio::test]
async fn _5536_acp_整輪超過上限_通知說做太久_之後仍可用() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"turn_timeout_ms": 20000, "turn_max_ms": 1500}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@SLEEP")).await;
    h.wait("整輪", |h| h.bodies().iter().any(|b| b.contains("超過整輪上限"))).await;
    h.put_pull(to_agent(2, "Gemini", "還在嗎")).await;
    h.wait("之後仍可用", |h| h.bodies().iter().any(|b| b.contains("收到：還在嗎"))).await;
}

#[tokio::test]
async fn _3865_agy_排了定時器_等它響的這段不中止() {
    let uh = agy_home();
    let (reply, log) = quiet_turn(&uh, "@@TIMER 5 5000", "timer-done").await;
    assert!(!reply.contains("太久沒有動靜"), "{reply}");
    assert!(log.contains("定時器"), "{log}");
}

#[tokio::test]
async fn _3865_agy_定時器響過還是沒動靜_中止() {
    let uh = agy_home();
    let (reply, _) = quiet_turn(&uh, "@@TIMER 1 20000", "太久沒有動靜").await;
    assert!(!reply.contains("timer-done"), "{reply}");
}

#[tokio::test]
async fn _3865_agy_定時器步驟回報失敗_不延長期限() {
    let uh = agy_home();
    let (reply, log) = quiet_turn(&uh, "@@TIMER 30 20000 error", "太久沒有動靜").await;
    assert!(!reply.contains("timer-done"), "{reply}");
    assert!(!log.contains("定時器"), "{log}");
}

#[tokio::test]
async fn _5530_agy_同一個定時器步驟開始與結束各送一次_期限只算一次() {
    let uh = agy_home();
    let (reply, log) = quiet_turn(&uh, "@@TIMERREPLAY 5 60 100", "replay-done").await;
    assert!(!reply.contains("太久沒有動靜"), "{reply}");
    assert_eq!(log.matches("的定時器").count(), 1, "{log}");
}

#[test]
fn _5530_agy_定時器期限同一步驟只算一次_不同步驟照算_沒有步驟編號照算() {
    let mut until = 0u64;
    let mut seen = crate::key_tables::StepIdSet::new();
    assert!(engines::agy_quiet::arm_timer(&mut until, &mut seen, Some("3"), 360_000, 1_000));
    assert_eq!(until, 361_000);
    assert!(!engines::agy_quiet::arm_timer(&mut until, &mut seen, Some("3"), 360_000, 361_000));
    assert_eq!(until, 361_000, "同一步驟結束再送一次不能把期限再往後推");
    assert!(engines::agy_quiet::arm_timer(&mut until, &mut seen, Some("5"), 360_000, 361_000));
    assert_eq!(until, 721_000, "另一個定時器步驟照算");
    assert!(engines::agy_quiet::arm_timer(&mut until, &mut seen, None, 360_000, 721_000));
    assert!(engines::agy_quiet::arm_timer(&mut until, &mut seen, None, 360_000, 1_100_000));
    assert_eq!(until, 1_460_000, "沒有步驟編號就沒辦法認同一個，照原本每次都算");
}

#[test]
fn _3865_agy_只有_schedule_才算定時器() {
    let p = json!({"DurationSeconds": "300"});
    assert_eq!(engines::agy_quiet::timer_wait_ms("schedule", Some(&p)), Some(300_000));
    assert_eq!(engines::agy_quiet::timer_wait_ms("run_command", Some(&p)), None);
}

#[test]
fn _3865_agy_子代理清單裡不像編號的不跟() {
    let uh = agy_home();
    let list = uh.path().join("conv").join(".system_generated").join("subagents");
    std::fs::create_dir_all(&list).unwrap();
    for (file, id) in [("a.json", "../other"), ("b.json", "x/y"), ("c.json", "child-1")] {
        std::fs::write(list.join(file), json!({ "conversationId": id }).to_string()).unwrap();
    }
    assert_eq!(engines::agy_quiet::subagent_convs(uh.path(), "conv"), vec!["child-1".to_string()]);
}

#[tokio::test]
async fn _3865_agy_寫自己的記錄資料夾_中止且沒寫成() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let brain = uh.path().join(".gemini").join("antigravity-cli").join("brain");
    let dir = brain.join("conv-x").join(".system_generated").join("subagents");
    std::fs::create_dir_all(&dir).unwrap();
    let inside = dir.join("added.json");
    let perms = json!({"permissions": {"write": "allow", "allow_dirs": [brain.display().to_string()]}});
    let gate = WriteGate::new();
    let gd = gate.dir();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", perms)])), &[("USERPROFILE", &up), ("FAKE_AGY_WRITE_GATE", &gd)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE {}", inside.display()))).await;
    h.wait("寫入被中止", |h| h.bodies().iter().any(|b| b.contains("想做不被允許的事"))).await;
    gate.killed_before_write(&inside, "寫 agy 記錄資料夾").await;
    let plain = brain.join("conv-x").join("notes.md");
    gate.open(&plain);
    h.put_pull(to_agent(2, "Gemini", &format!("@@WRITE {}", plain.display()))).await;
    h.wait("一般檔照常寫", |_| plain.exists()).await;
}

#[tokio::test]
async fn _3865_agy_讀子代理那段對話的長輸出_照常做完_不中止() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "先開對話")).await;
    h.wait("第一輪", |h| h.bodies().len() == 1).await;
    let sid = session_of(&h, "wid-Gemini");
    let brain = uh.path().join(".gemini").join("antigravity-cli").join("brain");
    let list = brain.join(&sid).join(".system_generated").join("subagents");
    std::fs::create_dir_all(&list).unwrap();
    std::fs::write(list.join("conv-child.json"), json!({"conversationId": "conv-child"}).to_string()).unwrap();
    let out = step_out(&brain, "conv-child", "3");
    h.put_pull(to_agent(2, "Gemini", &read_tool(&out))).await;
    h.wait("讀完回覆", |h| h.bodies().len() == 2).await;
    let b = h.bodies().remove(1);
    assert!(b.contains("tool-done: read_file"), "{b}");
    assert!(!h.log_text().contains("接回同一段對話"), "{}", h.log_text());
}

fn wrote(brain: &Path, conv: &str, ago_ms: u64) {
    let dir = brain.join(conv).join(".system_generated").join("logs");
    std::fs::create_dir_all(&dir).unwrap();
    let file = std::fs::File::create(dir.join("transcript.jsonl")).unwrap();
    file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_millis(ago_ms)).unwrap();
}

#[test]
fn _1918_agy_子代理最近有寫記錄才算在跑_安靜太久或這一輪之前的不算() {
    let uh = agy_home();
    let list = uh.path().join("conv").join(".system_generated").join("subagents");
    std::fs::create_dir_all(&list).unwrap();
    for (id, ago_ms) in [("sub-b", 1_000), ("sub-a", 60_000), ("sub-old", 200_000)] {
        std::fs::write(list.join(format!("{id}.json")), json!({ "conversationId": id, "state": "SUBAGENT_STATE_ALIVE" }).to_string()).unwrap();
        wrote(uh.path(), id, ago_ms);
    }
    std::fs::write(list.join("sub-new.json"), json!({ "conversationId": "sub-new" }).to_string()).unwrap();
    let ids = |turn_ms| engines::agy_quiet::subagents_at_work(uh.path(), "conv", turn_ms, crate::heartbeat::now_ms()).into_iter().map(|w| (w.id, w.kind)).collect::<Vec<_>>();
    let sub = |id: &str| (id.to_string(), "subagent".to_string());
    assert_eq!(ids(600_000), [sub("sub-a"), sub("sub-b")]);
    assert_eq!(ids(30_000), [sub("sub-b")], "這一輪才開始 30 秒，更早寫的是上一輪的");
}

#[tokio::test]
async fn _1918_背景_gemini_開的子代理_名單寫幾件_回信後歸零() {
    let uh = agy_home();
    let up = uh.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("USERPROFILE", &up)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", &subagent_message(&uh, 6000, "busy"))).await;
    let mut got = json!(null);
    for _ in 0..180 {
        h.set.refresh_all().await;
        let w = h.set.windows().pop().unwrap();
        let tasks = crate::launch::tasks::tasks_query(crate::launch::TasksReq { partner_id: crate::bridge::alert_key::test_partner("Gemini"), window: Some(Ok(w.pid)) }).unwrap();
        got = json!([w.detail, tasks["count"], tasks["items"][0]["id"], tasks["items"][0]["description"]]);
        if got[1] == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    assert_eq!(got, json!(["背景工作 1 件", 1, "sub-b", "子代理（看不到名字）"]));
    h.wait("回信", |h| h.bodies().iter().any(|b| b.contains("sub-done"))).await;
    h.set.refresh_all().await;
    assert_eq!(h.set.windows().pop().unwrap().detail, None);
}
