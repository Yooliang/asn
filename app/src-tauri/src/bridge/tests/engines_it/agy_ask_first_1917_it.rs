use super::*;

const NO_ASK: &str = r#"{"toolPermission":"always-proceed"}"#;
const AUTO: &str = r#"{"agentMode":"auto"}"#;

async fn run(perms: Value, env: &[(&str, &str)]) -> EH {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({ "permissions": perms }))])), env, "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@RUN dir")).await;
    h.wait("第一封有結果", |h| !h.bodies().is_empty()).await;
    h
}

#[tokio::test]
async fn _1917_agy_開對話時核對權限設定_不准執行的照政策() {
    for own in [NO_ASK, AUTO] {
        let h = run(json!({ "execute": "deny" }), &[("FAKE_AGY_SETTINGS", own)]).await;
        let b = h.bodies().remove(0);
        assert!(b.contains("沒有產出回覆文字") && b.contains("被政策拒絕") && b.contains("指令：dir"), "{own}：{b}");
        assert!(!h.log_text().contains("policy violation"), "{own}：{}", h.log_text());
    }
}

#[tokio::test]
async fn _1917_agy_開對話時核對權限設定_要先問的照樣問人() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 20000}}))])), &[("FAKE_AGY_SETTINGS", NO_ASK)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@RUN make")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    assert!(h.notices.lock().unwrap()[0].body.contains("指令：make"));
}

#[tokio::test]
async fn _1917_agy_權限設定核對不過_不開始_下一封也一樣() {
    for (managed, init) in [(NO_ASK, ""), (NO_ASK, "start"), ("{}", "old"), (r#"{"toolPermission":"proceed-in-sandbox"}"#, "")] {
        let mut h = run(json!({ "execute": "deny" }), &[("FAKE_AGY_MANAGED", managed), ("FAKE_AGY_INIT", init)]).await;
        h.put_pull(to_agent(2, "Gemini", "@@RUN del")).await;
        h.wait("第二封也有結果", |h| h.bodies().len() >= 2).await;
        for b in h.bodies() {
            assert!(b.contains("沒有動手做") && b.contains("核對不了 agy 這次的權限設定"), "{managed} {init}：{b}");
        }
    }
}

#[tokio::test]
async fn _1917_agy_沒回報權限設定_中止() {
    let h = run(json!({ "execute": "deny" }), &[("FAKE_AGY_INIT", "none"), ("FAKE_AGY_SETTINGS", NO_ASK)]).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("想做不被允許的事") && b.contains("沒有回報這次的權限設定"), "{b}");
}

#[tokio::test]
async fn _1917_agy_准許執行的照舊_資料夾限制照舊() {
    let h = run(json!({}), &[("FAKE_AGY_SETTINGS", NO_ASK)]).await;
    assert!(h.bodies()[0].contains("ran: dir (full)"), "{:?}", h.bodies());
    let out = tempfile::tempdir().unwrap();
    let target = out.path().join("outside.txt");
    for perms in [json!({}), json!({ "execute": "deny" })] {
        let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({ "permissions": perms }))])), &[("FAKE_AGY_SETTINGS", NO_ASK), ("FAKE_AGY_WRITE_MS", "5000")], "acp", &[]).await;
        h.put_pull(to_agent(1, "Gemini", &format!("@@WRITE {}", target.display()))).await;
        h.wait("寫到外面被中止", |h| h.log_text().contains("policy violation")).await;
        h.wait("有結果", |h| !h.bodies().is_empty()).await;
        assert!(!target.exists(), "{perms}");
    }
}
