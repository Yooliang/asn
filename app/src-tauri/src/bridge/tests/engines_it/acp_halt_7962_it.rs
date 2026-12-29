use super::*;
use std::time::{Duration, Instant};

const HALTED: &str = "[收發室] Gemini 收到了，但沒有做完：中途被停止。這一輪可能做了一半，再寄一次之前先看一下。";

async fn halt(admin: &ByShown) -> (Result<Value, String>, Duration) {
    let (a, t0) = (admin.clone(), Instant::now());
    let r = tokio::task::spawn_blocking(move || a.halt_turn("Gemini")).await.unwrap();
    (r, t0.elapsed())
}

async fn busy_with(h: &mut EH, admin: &ByShown, n: u32, body: &str) {
    h.put_pull(to_agent(n, "Gemini", body)).await;
    let a = admin.clone();
    h.wait("開始做", move |_| a.info("Gemini").unwrap()["status"] == "busy").await;
    tokio::time::sleep(Duration::from_millis(400)).await;
}

fn reply_to(h: &EH, n: u32) -> Option<String> {
    h.fr.sent().iter().find(|s| s["reply_to"] == uid(n).as_str()).map(|s| s["body"].as_str().unwrap().to_string())
}

fn stops(h: &EH) -> usize {
    h.bodies().iter().filter(|b| *b == HALTED).count()
}

async fn idle(admin: &ByShown) {
    for _ in 0..100 {
        if admin.info("Gemini").unwrap()["status"] != "busy" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("沒有回到閒置：{}", admin.info("Gemini").unwrap());
}

#[tokio::test]
async fn _7962_acp_停止這一輪_五秒內停_程式不關_排著的信接著做_不重做() {
    let state = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "Gemini", |p| p > 0).await;
    busy_with(&mut h, &admin, 1, "@@HOLD").await;
    h.put_pull(to_agent(2, "Gemini", "排著的")).await;
    let (r, took) = halt(&admin).await;
    assert_eq!(r.unwrap()["halted"], true);
    assert!(took < Duration::from_secs(5), "{took:?}");
    h.wait("排著的做完", |h| reply_to(h, 2).is_some()).await;
    assert_eq!(stops(&h), 1, "{:?}", h.bodies());
    assert!(reply_to(&h, 2).unwrap().contains("排著的") && reply_to(&h, 2).unwrap().contains("第1輪"), "停下的那封沒有重做：{:?}", h.bodies());
    assert!(!h.bodies().iter().any(|b| b.contains("轉交給")), "{:?}", h.bodies());
    assert_eq!(wait_pid(&admin, "Gemini", |p| p > 0).await, pid);
    idle(&admin).await;
}

#[tokio::test]
async fn _7962_acp_叫停沒反應_五秒內結束程式_下一封接回同一段對話() {
    let state = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "Gemini", |p| p > 0).await;
    h.put_pull(to_agent(1, "Gemini", "先聊一句")).await;
    h.wait("第一輪", |h| reply_to(h, 1).is_some()).await;
    busy_with(&mut h, &admin, 2, "@@SLEEP").await;
    let (r, took) = halt(&admin).await;
    assert!(r.is_ok() && took < Duration::from_secs(5), "{r:?} {took:?}");
    h.put_pull(to_agent(3, "Gemini", "接著做")).await;
    h.wait("下一封", |h| reply_to(h, 3).is_some()).await;
    assert!(reply_to(&h, 3).unwrap().contains("第2輪"), "同一段對話：{:?}", h.bodies());
    assert_eq!(stops(&h), 1);
    assert_ne!(wait_pid(&admin, "Gemini", |p| p > 0).await, pid);
}

#[tokio::test]
async fn _7962_agy_停止這一輪_下一封接回同一段對話() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Gemini", "先聊一句")).await;
    h.wait("第一輪", |h| reply_to(h, 1).is_some()).await;
    busy_with(&mut h, &admin, 2, "@@SLEEP").await;
    let (r, took) = halt(&admin).await;
    assert!(r.is_ok() && took < Duration::from_secs(5), "{r:?} {took:?}");
    h.put_pull(to_agent(3, "Gemini", "接著做")).await;
    h.wait("下一封", |h| reply_to(h, 3).is_some()).await;
    assert!(reply_to(&h, 3).unwrap().contains("第3輪"), "停下的那輪也算在同一段對話裡：{:?}", h.bodies());
    assert_eq!(stops(&h), 1, "{:?}", h.bodies());
}

#[tokio::test]
async fn _7962_正在問要不要放行時也停得掉_之後才到的允許不算() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 60000}}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    h.put_pull(to_agent(1, "Gemini", "@@EXEC rm -rf x")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let (r, took) = halt(&admin).await;
    assert!(r.is_ok() && took < Duration::from_secs(5), "{r:?} {took:?}");
    h.wait("說明", |h| stops(h) == 1).await;
    assert!(reply_to(&h, 1).is_none_or(|b| b == HALTED), "{:?}", h.bodies());
    assert_eq!(h.notices.lock().unwrap().len(), 1, "停下以後不再問");
    let asked = h.notices.lock().unwrap()[0].body.clone();
    let id: String = asked.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    h.put_pull(to_agent(2, "Gemini", &format!("允許 {id}"))).await;
    h.wait("遲到的允許有回音", |h| reply_to(h, 2).is_some()).await;
    assert!(reply_to(&h, 2).unwrap().contains("已經結束了"), "{:?}", h.bodies());
    assert_eq!(stops(&h), 1, "停下的那封沒有再做：{:?}", h.bodies());
}

#[tokio::test]
async fn _7962_沒在做信時按停止_說不用停_下一封照常() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert_eq!(halt(&admin).await.0.unwrap()["halted"], false);
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    h.wait("回覆", |h| reply_to(h, 1).is_some()).await;
    assert!(reply_to(&h, 1).unwrap().contains("在嗎"));
    assert_eq!(stops(&h), 0);
}
