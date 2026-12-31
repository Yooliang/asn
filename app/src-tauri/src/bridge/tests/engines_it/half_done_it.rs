use super::*;

const ASK_FIRST: &str = "這一輪可能做了一半，再寄一次之前先看一下。";

pub(super) fn failed_as(h: &EH) -> Option<u16> {
    h.core.log.recent().iter().filter(|l| l.contains("forward failed id=")).find_map(|l| crate::bridge::engines::acp_policy::upstream_5xx(l))
}

#[tokio::test]
async fn agy_收到信後中途死掉_寫收到了但沒有做完_不寫轉交失敗() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@CRASH")).await;
    h.wait("說明", |h| h.bodies().iter().any(|b| b.contains("沒有做完"))).await;
    assert_eq!(h.bodies().last().unwrap(), &format!("[收發室] Gemini 收到了，但沒有做完：它的程式中途結束了。{ASK_FIRST}"));
}

#[tokio::test]
async fn agy_出錯後還沒結束就來下一封信_開新的程式做_不送進快結束的那個() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_FAIL_EXIT_MS", "3000"), ("FAKE_AGY_ECHO_PID", "1")], "acp", &[]).await;
    let mut pids = vec![];
    for (n, body) in [(1, "在嗎"), (2, "@@ERR API Error: 402 Payment Required"), (3, "恢復了嗎")] {
        h.put_pull(to_agent(n, "Gemini", body)).await;
        h.wait("回信", |h| h.bodies().len() == n as usize).await;
        let got = h.bodies().pop().unwrap();
        if n != 2 {
            assert!(got.contains(&format!("收到：{body}")), "{got}");
            pids.push(got.split_once("(pid=").unwrap().1.split(')').next().unwrap().to_string());
        }
    }
    assert_ne!(pids[0], pids[1], "402 之後那個程式快結束了，下一封要換新的");
}

#[tokio::test]
async fn acp_收到信後太久沒動靜_寫收到了但沒有做完_開不起來和沒登入仍寫轉交失敗() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"turn_timeout_ms": 1500}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@SLEEP")).await;
    h.wait("說明", |h| h.bodies().iter().any(|b| b.contains("太久沒有動靜"))).await;
    let b = h.bodies().pop().unwrap();
    assert!(b.starts_with("[收發室] Gemini 收到了，但沒有做完：太久沒有動靜") && b.ends_with(ASK_FIRST), "{b}");

    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_AUTH", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "在嗎")).await;
    h.wait("要登入", |h| h.bodies().iter().any(|b| b.contains("需要登入"))).await;
    let b = h.bodies().pop().unwrap();
    assert!(b.starts_with("[收發室] 轉交給 Gemini 失敗：Gemini 需要登入") && !b.contains("做了一半"), "{b}");
}

#[tokio::test]
async fn 群組點名後中途死掉_群組寫收到了但沒有做完_不叫人直接重點名() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, "@@CRASH")]);
    h.core.pull_rooms(now()).await;
    h.wait("貼群組", |h| !h.fr.st.lock().unwrap().room_posts.is_empty()).await;
    let t = h.fr.st.lock().unwrap().room_posts[0].to_string();
    assert!(t.contains("Gemini 收到了，但沒有做完：它的程式中途結束了。這一輪可能做了一半，先看一下再重新點名。"), "{t}");
    assert!(!t.contains("boom") && !t.contains("沒有成功"), "{t}");
}
