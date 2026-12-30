use super::*;

const UNDONE: &str = "這封信沒有做完：它想做的事沒有放行";

fn grok(permissions: Value, ask_ms: u64) -> Option<Value> {
    Some(json!([worker("小格", "acp", json!({"permissions": permissions, "ask": {"notify": ["sender"], "timeout_ms": ask_ms}}))]))
}

fn told_plainly(b: &str) {
    assert!(b.starts_with("先看一下資料夾。"), "拒絕之前講的話留著：{b}");
    assert!(b.contains(UNDONE) && b.contains("指令：rm -rf x"), "寫出沒做完和哪個動作：{b}");
    assert!(!b.contains("轉交") && !b.contains("agent"), "{b}");
}

#[tokio::test]
async fn _7748_回拒絕以後_寄信的人看到沒放行_不是轉交失敗_下一封照常() {
    let mut h = eh(grok(json!({"execute": "ask"}), 20_000), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "小格", "@@EXEC rm -rf x\n@@STOP")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let id: String = h.notices.lock().unwrap()[0].body.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    h.put_pull(mail(2, json!({"to_agent": "小格", "body": format!("拒絕 {id}"), "expects_reply": true}))).await;
    h.wait("兩封回信", |h| h.fr.sent().len() == 2).await;
    let answer = h.fr.sent().iter().find(|m| m["reply_to"] == uid(1).as_str()).unwrap()["body"].as_str().unwrap().to_string();
    told_plainly(&answer);
    h.put_pull(to_agent(3, "小格", "換個做法")).await;
    h.wait("下一封", |h| h.bodies().iter().any(|b| b.contains("收到：換個做法"))).await;
}

#[tokio::test]
async fn _7748_沒人回自動拒絕_或設定就不准做_說法一樣() {
    for (rule, ms) in [("ask", 200), ("deny", 20_000)] {
        let mut h = eh(grok(json!({"execute": rule}), ms), &[], "acp", &[]).await;
        h.put_pull(to_agent(1, "小格", "@@EXEC rm -rf x\n@@STOP")).await;
        h.wait("回信", |h| !h.fr.sent().is_empty()).await;
        told_plainly(&h.bodies()[0]);
    }
}

#[tokio::test]
async fn _7748_沒有動作被拒絕_它自己取消的_照舊說這一輪出錯() {
    let mut h = eh(grok(json!({}), 20_000), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "小格", "@@STOP")).await;
    h.wait("回信", |h| !h.fr.sent().is_empty()).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("取消了這一輪") && !b.contains(UNDONE), "{b}");
}

#[tokio::test]
async fn _7748_群組裡被拒絕_不再說對方還沒看到_講過的話照舊貼() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "deny"}}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, "@@EXEC rm -rf x\n@@STOP")]);
    h.core.pull_rooms(now()).await;
    h.wait("貼進群組", |h| !room_bodies(h).is_empty()).await;
    let b = room_bodies(&h).remove(0);
    assert!(b.starts_with("先看一下資料夾。") && !b.contains(UNDONE) && !b.contains("還沒看到"), "{b}");
}
