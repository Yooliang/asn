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
async fn _1917_agy_本人設成都不用問_不准執行的夥伴照樣先被擋下_不是做完才中止() {
    for own in [NO_ASK, AUTO] {
        let h = run(json!({ "execute": "deny" }), &[("FAKE_AGY_SETTINGS", own)]).await;
        let b = h.bodies().remove(0);
        assert!(b.contains("沒有產出回覆文字") && b.contains("被政策拒絕") && b.contains("指令：dir"), "{own}：{b}");
        assert!(!h.log_text().contains("policy violation"), "{own}：{}", h.log_text());
    }
}

#[tokio::test]
async fn _1917_agy_本人設成都不用問_設成先問的夥伴照樣先問人() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({"permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 20000}}))])), &[("FAKE_AGY_SETTINGS", NO_ASK)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@RUN make")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    assert!(h.notices.lock().unwrap()[0].body.contains("指令：make"));
}

#[tokio::test]
async fn _1917_agy_改不回先問_或沒回報_就不讓它開始_下一封也一樣() {
    for (managed, init) in [(NO_ASK, ""), (NO_ASK, "start"), ("{}", "old"), (r#"{"toolPermission":"proceed-in-sandbox"}"#, "")] {
        let mut h = run(json!({ "execute": "deny" }), &[("FAKE_AGY_MANAGED", managed), ("FAKE_AGY_INIT", init)]).await;
        h.put_pull(to_agent(2, "Gemini", "@@RUN del")).await;
        h.wait("第二封也有結果", |h| h.bodies().len() >= 2).await;
        for b in h.bodies() {
            assert!(b.contains("沒有動手做") && b.contains("確認不了 agy 動手前會先問"), "{managed} {init}：{b}");
        }
    }
}

#[tokio::test]
async fn _1917_agy_完全沒回報會不會先問_一動手就中止() {
    let h = run(json!({ "execute": "deny" }), &[("FAKE_AGY_INIT", "none"), ("FAKE_AGY_SETTINGS", NO_ASK)]).await;
    let b = h.bodies().remove(0);
    assert!(b.contains("想做不被允許的事") && b.contains("沒有回報動手前會不會先問"), "{b}");
}

#[tokio::test]
async fn _1917_agy_准許執行的夥伴照舊放行_寫到資料夾外照舊中止() {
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
