use super::*;

async fn restart_and_wait(admin: &ByShown, shown: &str) -> Result<(), String> {
    let (a, key) = (admin.0.clone(), admin.0.key_of(shown).unwrap());
    tokio::task::spawn_blocking(move || a.restart(&key).and_then(|_| a.wait_started(&key, std::time::Duration::from_secs(10)))).await.unwrap()
}

#[tokio::test]
async fn 工作資料夾不見了_重開說原因_寄件人也知道_放回來就恢復() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |_| true).await;
    let cwd = std::path::PathBuf::from(admin.info("Gemini").unwrap()["cwd"].as_str().unwrap());
    let away = cwd.with_file_name("搬走了");
    std::fs::rename(&cwd, &away).unwrap();
    let e = restart_and_wait(&admin, "Gemini").await.unwrap_err();
    assert!(e.contains("工作資料夾不見了") && !e.contains(cwd.to_str().unwrap()), "{e}");
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    assert!(h.bodies().iter().any(|b| b.contains("Gemini 工作者目前沒有在跑") && b.contains("工作資料夾不見了")), "{:?}", h.bodies());
    std::fs::rename(&away, &cwd).unwrap();
    assert_eq!(restart_and_wait(&admin, "Gemini").await, Ok(()));
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(2, "Gemini", "回來了")).await;
    h.wait("回覆", |h| h.fr.sent().iter().any(|s| s["reply_to"] == uid(2).as_str())).await;
}
