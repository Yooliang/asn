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
