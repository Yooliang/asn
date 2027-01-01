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
    h.wait("寄件人收到原因", |h| h.bodies().iter().any(|b| b.contains("Gemini 目前沒有在跑") && b.contains("工作資料夾不見了"))).await;
    std::fs::rename(&away, &cwd).unwrap();
    assert_eq!(restart_and_wait(&admin, "Gemini").await, Ok(()));
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(2, "Gemini", "回來了")).await;
    h.wait("回覆", |h| h.fr.sent().iter().any(|s| s["reply_to"] == uid(2).as_str())).await;
}

#[tokio::test]
async fn _7940_沒在跑的每一種真的送出的說法_群組都認得出是沒在跑() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Gemini", |_| true).await;
    h.put_pull(to_agent(1, "Gemini", "@@CRASH")).await;
    h.wait("程式結束", |h| h.bodies().len() == 1).await;
    let cwd = std::path::PathBuf::from(admin.info("Gemini").unwrap()["cwd"].as_str().unwrap());
    std::fs::rename(&cwd, cwd.with_file_name("搬走了")).unwrap();
    let mut says = vec![];
    for n in 2..6 {
        match n {
            4 => {
                let a = admin.clone();
                tokio::task::spawn_blocking(move || a.stop("Gemini")).await.unwrap().unwrap();
            }
            5 => {
                restart_and_wait(&admin, "Gemini").await.unwrap_err();
                h.set.stop();
            }
            _ => {}
        }
        h.put_pull(to_agent(n, "Gemini", "在嗎")).await;
        h.wait("寄件人收到原因", |h| h.bodies().len() == n as usize).await;
        says.push(h.bodies().pop().unwrap());
    }
    for (said, kind) in says.iter().zip(["起不來", "目前沒有在跑", "已被關閉", "正在關閉"]) {
        assert!(said.contains(kind), "{kind}：{says:#?}");
        assert_eq!(crate::bridge::core::room_why(said), Some("它沒在跑"), "{said}");
    }
}
