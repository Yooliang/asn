use super::*;

async fn boot(account_read: Value) -> (EH, Cx, tempfile::TempDir) {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, false, false, &[("FAKE_CODEX_REPLY", "收到")]);
    cx.set_state(|s| s["accountRead"] = account_read);
    let h = codex_eh(&cx, &[]).await;
    (h, cx, d)
}

fn needs_login(h: &EH) -> Vec<bool> {
    h.last_roster()["agents"].as_array().unwrap().iter().filter(|a| a["engine"] == "codex").map(|a| a["status"] == "login-required").collect()
}

#[tokio::test]
async fn _9174_codex_說不用登入的_改接自己的供應商_名單就不寫要登入_寄信有回() {
    let (mut h, cx, _d) = boot(json!({ "account": null, "userId": null, "requiresOpenaiAuth": true, "workspaceRouting": null })).await;
    assert!(needs_login(&h).contains(&true), "先是沒登入");
    cx.set_state(|s| s["accountRead"]["requiresOpenaiAuth"] = json!(false));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let marked = needs_login(&h);
    assert!(!marked.is_empty() && !marked.contains(&true), "{marked:?}");
    h.put_pull(to_agent(1, "視窗甲", "請回")).await;
    h.wait("有回覆", |h| h.bodies().iter().any(|b| b == "收到")).await;
    assert_eq!(cx.queues().len(), 1);
    assert!(!cx.calls().iter().any(|c| c["method"] == "account/rateLimits/read"), "沒有 ChatGPT 帳號，不問它的額度");
}

#[tokio::test]
async fn _9174_沒說不用登入的_照舊當成沒登入_信照舊退回() {
    for account_read in [json!({ "account": null, "requiresOpenaiAuth": true }), json!({ "account": null }), json!({})] {
        let (mut h, cx, _d) = boot(account_read.clone()).await;
        let marked = needs_login(&h);
        assert!(!marked.is_empty() && !marked.contains(&false), "{account_read}：{marked:?}");
        h.put_pull(to_agent(1, "視窗甲", "請回")).await;
        h.wait("退回並說明", |h| h.bodies().iter().any(|b| b.contains("還沒登入 ChatGPT"))).await;
        assert!(cx.queues().is_empty());
    }
}
