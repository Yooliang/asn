use super::*;
use crate::clock_set_back_tests::{alone, set_back};

async fn cut_off(options: Value, protocol: &str, message: &str, home: Option<&Path>) -> String {
    let home = home.map(|p| p.display().to_string());
    let vars: Vec<(&str, &str)> = home.iter().map(|p| ("USERPROFILE", p.as_str())).collect();
    let mut h = eh(Some(json!([worker("Gemini", protocol, options)])), &vars, "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", message)).await;
    h.wait("這一輪開始", |h| h.core.pending.iter().any(|p| p.state == State::Waiting)).await;
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    set_back();
    let done = tokio::time::timeout(std::time::Duration::from_secs(20), h.wait("中止", |h| !h.bodies().is_empty())).await;
    assert!(done.is_ok(), "時鐘往回撥之後要照時間停下：{}", h.log_text());
    h.bodies().remove(0)
}

#[tokio::test]
async fn _8809_這一輪跑到一半電腦時鐘往回撥_沒動靜和超過上限都照時間停() {
    if !alone(module_path!(), "_8809_這一輪跑到一半電腦時鐘往回撥_沒動靜和超過上限都照時間停") {
        return;
    }
    for protocol in ["acp", "agy-stream"] {
        let quiet = cut_off(json!({ "turn_timeout_ms": 3000 }), protocol, "@@SLEEP", None).await;
        assert!(quiet.contains("太久沒有動靜"), "{protocol}：{quiet}");
        let long = cut_off(json!({ "turn_timeout_ms": 60_000, "turn_max_ms": 3000 }), protocol, "@@SLEEP", None).await;
        assert!(long.contains("超過整輪上限"), "{protocol}：{long}");
    }
}

#[tokio::test]
async fn _8809_子代理早就停了_時鐘往回撥之後不當成還在寫() {
    if !alone(module_path!(), "_8809_子代理早就停了_時鐘往回撥之後不當成還在寫") {
        return;
    }
    let home = agy_home();
    let brain = home.path().join(".gemini").join("antigravity-cli").join("brain");
    let quiet = cut_off(json!({ "turn_timeout_ms": 3000 }), "agy-stream", &format!("@@SUBAGENT {} 60000 silent", brain.display()), Some(home.path())).await;
    assert!(quiet.contains("太久沒有動靜"), "{quiet}");
}

#[tokio::test]
async fn _8809_子代理在時鐘往回撥之後還在寫_繼續等它做完() {
    if !alone(module_path!(), "_8809_子代理在時鐘往回撥之後還在寫_繼續等它做完") {
        return;
    }
    let home = agy_home();
    let brain = home.path().join(".gemini").join("antigravity-cli").join("brain");
    let user = home.path().display().to_string();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({ "turn_timeout_ms": 3000 }))])), &[("USERPROFILE", &user)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", &format!("@@SUBAGENT {} 7000 silent", brain.display()))).await;
    set_back();
    let writing = tokio::spawn(async move {
        loop {
            if let Ok(f) = std::fs::File::options().append(true).open(brain.join("sub-b/.system_generated/logs/transcript.jsonl")) {
                f.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(now())).unwrap();
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    });
    h.wait("回覆", |h| !h.bodies().is_empty()).await;
    writing.abort();
    assert!(h.bodies()[0].contains("sub-done"), "{:?}", h.bodies());
    let waits = h.log_text().matches("子代理還在寫記錄").count();
    assert!((1..=5).contains(&waits), "{waits}");
}

#[tokio::test]
async fn _8809_codex_登入狀態_時鐘往回撥之後照樣重新查() {
    if !alone(module_path!(), "_8809_codex_登入狀態_時鐘往回撥之後照樣重新查") {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &[CA], false, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    let status = |h: &EH| h.last_roster()["agents"].as_array().unwrap().iter().find(|a| a["engine"] == "codex").unwrap()["status"].clone();
    assert_eq!(status(&h), "login-required");
    cx.set_state(|s| s["login"] = json!(true));
    set_back();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(status(&h), "idle");
}

#[tokio::test]
async fn _8809_時鐘往回撥之後才開始的_還在動就不中止() {
    if !alone(module_path!(), "_8809_時鐘往回撥之後才開始的_還在動就不中止") {
        return;
    }
    for protocol in ["acp", "agy-stream"] {
        let gates = tempfile::tempdir().unwrap();
        let [first, second] = ["1", "2"].map(|n| gates.path().join(n));
        let step = |protocol: &str| if protocol == "acp" { json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "z" } }) } else { json!({ "state": "ACTIVE", "step_type": "agent_response", "text_delta": "z" }) };
        let steps = json!([step(protocol), { "gate": first }, step(protocol), { "gate": second }, step(protocol)]);
        let mut h = eh(Some(json!([worker("Gemini", protocol, json!({ "turn_timeout_ms": 3000 }))])), &[], "acp", &[]).await;
        set_back();
        h.put_pull(to_agent(1, "Gemini", &format!("@@STEPS {steps}"))).await;
        h.wait("這一輪開始", |h| h.core.pending.iter().any(|p| p.state == State::Waiting)).await;
        for gate in [&first, &second] {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            std::fs::write(gate, "").unwrap();
        }
        h.wait("回覆", |h| !h.bodies().is_empty()).await;
        assert!(!h.bodies()[0].contains("太久沒有動靜") && !h.bodies()[0].contains("超過整輪上限"), "{protocol}：{:?}\n{}", h.bodies(), h.log_text());
    }
}

#[tokio::test]
async fn _8809_agy_時鐘往回撥之後排的定時器_等它響的這段不中止() {
    if !alone(module_path!(), "_8809_agy_時鐘往回撥之後排的定時器_等它響的這段不中止") {
        return;
    }
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({ "turn_timeout_ms": 3000 }))])), &[], "acp", &[]).await;
    set_back();
    h.put_pull(to_agent(1, "Gemini", "@@TIMER 5 5000")).await;
    h.wait("回覆", |h| !h.bodies().is_empty()).await;
    assert!(h.bodies()[0].contains("timer-done"), "{:?}", h.bodies());
}

#[tokio::test]
async fn _8809_codex_登入狀態_時鐘往回撥之後問過的_間隔內不重問() {
    if !alone(module_path!(), "_8809_codex_登入狀態_時鐘往回撥之後問過的_間隔內不重問") {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let mut cx = codex_fx(d.path(), threads(), &[CA], true, false, &[]);
    cx.env.retain(|(k, _)| k != "IRORI_CODEX_HEALTH_TTL_MS");
    crate::bridge::clock_step::steady_ms();
    set_back();
    let h = codex_eh(&cx, &[]).await;
    let asked = || cx.calls().iter().filter(|c| c["method"] == "account/read").count();
    let first = asked();
    h.set.refresh_all().await;
    h.set.refresh_all().await;
    assert_eq!(asked(), first);
}
