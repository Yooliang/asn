use super::*;

const TAIL: &str = "這一輪可能做了一半，再寄一次之前先看一下。";
const ROOM_TAIL: &str = "這一輪可能做了一半，先看一下再重新點名。";

async fn told(h: &mut EH, n: u32, to: &str, body: &str) -> String {
    let had = h.bodies().len();
    h.put_pull(to_agent(n, to, body)).await;
    h.wait("說明", |h| h.bodies().len() > had).await;
    h.bodies().pop().unwrap()
}

async fn told_room(h: &mut EH, body: &str) -> String {
    room_for(h, vec![(2, body)]);
    h.core.pull_rooms(now()).await;
    h.wait("貼群組", |h| !h.fr.st.lock().unwrap().room_posts.is_empty()).await;
    let t = h.fr.st.lock().unwrap().room_posts[0].to_string();
    t
}

async fn status(h: &mut EH) -> String {
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.last_roster()["agents"][0]["status"].as_str().unwrap().to_string()
}

async fn gem(protocol: &str, extra: Value, env: &[(&str, &str)]) -> (EH, std::path::PathBuf) {
    let h = eh(Some(json!([worker("Gemini", protocol, extra)])), env, "acp", &[]).await;
    let made = h.work.path().join("workers").join("Gemini").join("made.txt");
    (h, made)
}

#[tokio::test]
async fn gemini_寫了檔才用完額度_寫沒有做完_沒動手照舊寫轉交失敗() {
    let (mut h, made) = gem("agy-stream", json!({"ask": {"notify": [{"node": "PC1"}]}}), &[]).await;
    let half = told(&mut h, 1, "Gemini", &format!("@@THEN_QUOTA {}", made.display())).await;
    assert!(made.exists(), "前提：真的寫了檔");
    assert_eq!(half, format!("[收發室] Gemini 收到了，但沒有做完：額度用完了（或被限流）。{TAIL}"));
    assert_eq!(status(&mut h).await, "quota", "名單照樣標額度用完");
    let owner = h.notices.lock().unwrap()[0].body.clone();
    assert!(owner.starts_with("［工作者狀態］Gemini 的額度用完了（或被限流），請稍後再試。"), "通知主人的那則不變：{owner}");
    let idle = told(&mut h, 2, "Gemini", "@@QUOTA").await;
    assert!(idle.starts_with("[收發室] 轉交給 Gemini 失敗：Gemini 的額度用完了（或被限流），請稍後再試。") && !idle.contains("做了一半"), "{idle}");
    let half = told(&mut h, 3, "Gemini", &format!("@@THEN_402 {}", made.display())).await;
    assert_eq!(half, format!("[收發室] Gemini 收到了，但沒有做完：額度用完了（API 402）。{TAIL}"));
    let idle = told(&mut h, 4, "Gemini", "@@402").await;
    assert_eq!(idle, "[收發室] 轉交給 Gemini 失敗：額度用完了（API 402）");
}

#[tokio::test]
async fn gemini_群組點名_寫了檔才用完額度叫人先看_沒動手照舊() {
    for (n, code) in ["QUOTA", "402"].into_iter().enumerate() {
        let (mut h, made) = gem("agy-stream", json!({}), &[]).await;
        let t = told_room(&mut h, &format!("@@THEN_{code} {}", made.display())).await;
        assert!(made.exists() && t.contains(&format!("Gemini 收到了，但沒有做完：額度用完了。{ROOM_TAIL}")), "{n} {t}");
        let (mut h, _) = gem("agy-stream", json!({}), &[]).await;
        let t = told_room(&mut h, &format!("@@{code}")).await;
        assert!(t.contains("轉交給 Gemini 沒有成功：額度用完了。") && !t.contains("做了一半"), "{t}");
    }
}

#[tokio::test]
async fn gemini_同一封信前一段動過手_換位置或同意之後才用完額度_也寫沒有做完() {
    let (mut h, _) = gem("agy-stream", json!({}), &[]).await;
    let outside = h.home.path().join("@@QUOTA").join("x.txt");
    let t = told(&mut h, 1, "Gemini", &format!("@@WRITE {}", outside.display())).await;
    assert!(h.log_text().contains("換位置後仍然失敗"), "前提：第二段才用完：{}", h.log_text());
    assert_eq!(t, format!("[收發室] Gemini 收到了，但沒有做完：額度用完了（或被限流）。{TAIL}"));

    let (mut h, _) = gem("agy-stream", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 20000}}), &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@RUN make @@QUOTA")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let id: String = h.notices.lock().unwrap()[0].body.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "body": format!("允許 {id}")}))).await;
    h.wait("說明", |h| h.bodies().iter().any(|b| b.contains("額度用完了"))).await;
    assert_eq!(h.bodies().pop().unwrap(), format!("[收發室] Gemini 收到了，但沒有做完：額度用完了（或被限流）。{TAIL}"));
}

#[tokio::test]
async fn grok_這類不知道動過手沒有的_信交出去才用完寫可能做了一半_還沒開好就用完照舊() {
    let (mut h, made) = gem("acp", json!({}), &[]).await;
    let half = told(&mut h, 1, "Gemini", &format!("@@OUT {}", made.display())).await;
    assert!(made.exists(), "前提：真的寫了檔");
    assert_eq!(half, format!("[收發室] Gemini 收到了，但沒有做完：額度用完了（或被限流）。{TAIL}"));
    assert_eq!(status(&mut h).await, "quota");
    let half = told(&mut h, 2, "Gemini", "@@402").await;
    assert_eq!(half, format!("[收發室] Gemini 收到了，但沒有做完：額度用完了（API 402）。{TAIL}"));

    let (mut h, _) = gem("acp", json!({}), &[("FAKE_ACP_AUTH", "429 Too Many Requests")]).await;
    let idle = told(&mut h, 1, "Gemini", "在嗎").await;
    assert!(idle.starts_with("[收發室] 轉交給 Gemini 失敗：Gemini 的額度用完了（或被限流），請稍後再試。") && !idle.contains("做了一半"), "{idle}");
}

#[tokio::test]
async fn codex_跑過指令才用完額度_寫沒有做完_沒動手照舊_讀不到紀錄當作可能做了一半() {
    let d = tempfile::tempdir().unwrap();
    let made = d.path().join("made.txt");
    let path = made.display().to_string();
    let half = format!("[收發室] 視窗甲 收到了，但沒有做完：Codex 額度用完了。{TAIL}");
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "work-fail"), ("FAKE_CODEX_WORK", &path)]);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!(told(&mut h, 1, "視窗甲", "x").await, half);
    assert!(made.exists(), "前提：替身真的跑過指令");

    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "fail")]);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!(told(&mut h, 1, "視窗甲", "x").await, "[收發室] 轉交給 視窗甲 失敗：Codex 額度用完了");

    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    cx.set_state(|s| {
        let t = s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap();
        t["id"] = json!("紀錄裡沒有的一輪");
        t["status"] = json!("failed");
        t["completedAt"] = json!(9);
        t["error"] = json!({"message": "limit", "codexErrorInfo": "usageLimitExceeded"});
    });
    h.wait("說明", |h| !h.bodies().is_empty()).await;
    assert_eq!(h.bodies(), [half]);
    assert!(h.log_text().contains("codex 讀不到這一輪做過什麼"), "{}", h.log_text());
}
