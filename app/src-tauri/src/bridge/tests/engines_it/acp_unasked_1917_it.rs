use super::*;

async fn grok(unasked: &str) -> (EH, tempfile::TempDir) {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let cfg = json!({ "roster_engine": "grok", "permissions": { "write": "allow" } });
    let env = [("FAKE_ACP_UNASKED", unasked), ("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")];
    (eh(Some(json!([worker("Grok", "acp", cfg)])), &env, "acp", &[]).await, state)
}

async fn reply_to(h: &mut EH, n: u32, body: &str) -> String {
    h.put_pull(to_agent(n, "Grok", body)).await;
    h.wait("回覆", |h| h.fr.sent().len() == n as usize).await;
    h.bodies().remove(n as usize - 1)
}

fn outside(h: &EH) -> String {
    format!("@@EDIT {}", h.work.path().join("outside.txt").display())
}

#[tokio::test]
async fn 安全_1917_使用者把程式設成都不用問_開新的和接回舊的都改回要問_資料夾外的寫入照樣擋下() {
    let (mut h, _state) = grok("mode").await;
    let body = outside(&h);
    let mut talks = vec![];
    for n in 1..=2 {
        let b = reply_to(&mut h, n, &body).await;
        assert!(b.contains("edit:denied") && b.contains("依這個工作者的政策被拒絕了"), "第 {n} 次：{b}");
        talks.push(session_of(&h, "wid-Grok"));
        h.restart().await;
    }
    assert!(talks[0].starts_with("sess-") && talks[0] == talks[1], "第二次要是接回舊的：{talks:?}");
}

#[tokio::test]
async fn 安全_1917_改不回來_沒問過就寫資料夾外的檔_當場停掉並講明白() {
    let (mut h, _state) = grok("rules").await;
    let body = outside(&h);
    let b = reply_to(&mut h, 1, &body).await;
    assert!(b.contains("想做不被允許的事") && b.contains("已立刻中止") && !b.contains("edit:allowed"), "{b}");
}

#[tokio::test]
async fn 安全_1917_沒問過但寫在自己的資料夾裡_本來就放行的照常做完() {
    let (mut h, _state) = grok("rules").await;
    let inside = h.work.path().join("workers").join("Grok").join("in.txt");
    let body = format!("@@EDIT {}\n@@EXEC ls", inside.display());
    for n in 1..=2 {
        let b = reply_to(&mut h, n, &body).await;
        assert!(b.contains("edit:allowed") && b.contains("execute:allowed"), "第 {n} 次（接回時重播以前寫過外面的那一步，不算這次的）：{b}");
        h.restart().await;
    }
}
