use super::*;

fn roster_agents(h: &EH) -> Vec<Value> {
    let mut agents = h.last_roster()["agents"].as_array().cloned().unwrap_or_default();
    for a in &mut agents {
        if let Some(o) = a.as_object_mut() {
            o.remove("partner_id");
            o.remove("active_at");
        }
    }
    agents
}

#[tokio::test]
async fn acp_名單帶內容用量_2760_usage_update_進共用欄位() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_USAGE", "262144,1048576")], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆寄回", |h| !h.fr.sent().is_empty()).await;
    let want = json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini","state_source":"acp-worker","context_pct":25,"context_used":262144,"context_limit":1048576});
    for _ in 0..100 {
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
        if roster_agents(&h).contains(&want) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(roster_agents(&h).contains(&want), "{}", h.last_roster());
}

#[tokio::test]
async fn acp_沒送用量_2760_名單不放零() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆寄回", |h| !h.fr.sent().is_empty()).await;
    let want = json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini","state_source":"acp-worker"});
    for _ in 0..100 {
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
        if roster_agents(&h).contains(&want) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(roster_agents(&h).contains(&want), "{}", h.last_roster());
}

#[tokio::test]
async fn acp_用量百分比_2760_跟其他引擎一樣四捨五入() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_USAGE", "199,400")], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆寄回", |h| !h.fr.sent().is_empty()).await;
    let want = json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini","state_source":"acp-worker","context_pct":50,"context_used":199,"context_limit":400});
    for _ in 0..100 {
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
        if roster_agents(&h).contains(&want) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(roster_agents(&h).contains(&want), "{}", h.last_roster());
}

#[tokio::test]
async fn agy_只有已用_6492_名單帶已用_不帶上限與百分比() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    let steps = json!([
        {"state": "DONE", "step_type": "agent_response", "usage": {"input_tokens": 2954, "cache_read_tokens": 8608, "output_tokens": 300, "total_tokens": 3254}},
        {"state": "DONE", "step_type": "checkpoint", "usage": {"input_tokens": 2407, "cache_read_tokens": 10119, "output_tokens": 1726}},
        {"state": "DONE", "step_type": "agent_response", "usage": {"input_tokens": 11886, "cache_read_tokens": 0}}
    ]);
    h.put_pull(to_agent(1, "Gemini", &format!("@@STEPS {steps}"))).await;
    h.wait("回覆寄回", |h| !h.fr.sent().is_empty()).await;
    let want = json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini","state_source":"acp-worker","context_used":11886});
    for _ in 0..100 {
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
        if roster_agents(&h).contains(&want) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(roster_agents(&h).contains(&want), "{}", h.last_roster());
}
