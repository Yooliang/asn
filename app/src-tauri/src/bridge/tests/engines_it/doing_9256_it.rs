use super::*;
use crate::bridge::engines::acp_config::WorkerKey;
use crate::bridge::engines::acp_doing::board;

fn last_run(id: &str) -> Value {
    board().told(&WorkerKey::new(id).unwrap()).pop().unwrap_or(Value::Null)
}

fn steps(id: &str) -> Vec<String> {
    let run = last_run(id);
    run["steps"].as_array().into_iter().flatten().map(|s| ["k", "f", "d", "s"].map(|k| s[k].as_str().unwrap_or("?")).join("|")).collect()
}

async fn one_round(protocol: &str, id: &str, lines: Value, go: &Path) {
    let mut h = eh(Some(json!([worker("Gemini", protocol, json!({ "worker_id": id }))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", &format!("@@STEPS {lines}"))).await;
    h.wait("看得到正在改檔", |_| steps(id).last().is_some_and(|s| s == "edit|報價單.xlsx||doing")).await;
    assert_eq!(steps(id), ["read|客戶.md||done", "run||python 檢查.py|failed", "edit|報價單.xlsx||doing"], "{protocol}");
    let mid = last_run(id);
    assert_eq!((mid["mail"].as_str(), mid["n"].as_u64()), (Some(uid(1).as_str()), Some(3)), "{mid}");
    assert!(mid["took"].is_null(), "還在做：{mid}");
    std::fs::write(go, "").unwrap();
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert!(last_run(id)["took"].is_u64(), "{protocol} 做完要收掉");
    assert_eq!(steps(id).last().map(String::as_str), Some("edit|報價單.xlsx||done"));
}

#[tokio::test]
async fn 兩種工作者各跑一輪_走同一份整理() {
    let dir = tempfile::tempdir().unwrap();
    let (go_a, go_b) = (dir.path().join("a"), dir.path().join("b"));
    let agy = |i: u32, state: &str, tool: &str, params: Value| json!({ "step_index": i, "state": state, "step_type": "tool", "tool_name": tool, "tool_info": { "name": tool, "parameters": params } });
    let file = dir.path().join("客戶.md").display().to_string();
    let sheet = "報價單.xlsx";
    let lines = json!([
        agy(1, "ACTIVE", "read_file", json!({ "Path": file })), agy(1, "DONE", "read_file", json!({ "Path": file })),
        agy(2, "ACTIVE", "update_steps", json!({ "steps": [] })),
        agy(3, "ERROR", "run_command", json!({ "CommandLine": "python 檢查.py" })),
        agy(4, "ACTIVE", "write_to_file", json!({ "TargetFile": sheet })),
        { "gate": go_a.display().to_string() },
    ]);
    one_round("agy-stream", "doing-agy", lines, &go_a).await;
    let lines = json!([
        { "sessionUpdate": "tool_call", "toolCallId": "1", "kind": "read", "locations": [{ "path": file }] },
        { "sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "completed" },
        { "from": "分身的對話", "sessionUpdate": "tool_call", "toolCallId": "9", "kind": "read", "locations": [{ "path": "/別段" }] },
        { "sessionUpdate": "tool_call", "toolCallId": "2", "kind": "think", "title": "想一想" },
        { "sessionUpdate": "tool_call", "toolCallId": "3", "kind": "execute", "rawInput": { "command": "python 檢查.py" } },
        { "sessionUpdate": "tool_call_update", "toolCallId": "3", "status": "failed" },
        { "sessionUpdate": "tool_call", "toolCallId": "4", "kind": "edit", "locations": [{ "path": sheet }], "status": "in_progress" },
        { "gate": go_b.display().to_string() },
    ]);
    one_round("acp", "doing-acp", lines, &go_b).await;
}

#[tokio::test]
async fn 出錯與被關掉_都會收掉() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({ "worker_id": "doing-stop" }))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@ERR 壞掉了")).await;
    h.wait("失敗通知", |h| !h.fr.sent().is_empty()).await;
    assert!(last_run("doing-stop")["took"].is_u64(), "{}", last_run("doing-stop"));
    h.put_pull(to_agent(2, "Gemini", "@@STEPS [{\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"1\",\"kind\":\"execute\"}] @@GATE /不會出現的檔")).await;
    h.wait("第二封在做", |_| steps("doing-stop") == ["run|||doing"]).await;
    h.set.stop();
    h.wait("關掉後收掉", |_| last_run("doing-stop")["took"].is_u64()).await;
    assert_eq!(steps("doing-stop"), ["run|||failed"]);
}

#[tokio::test]
async fn 排著兩封_前一封做完也送得到() {
    let me = WorkerKey::new("doing-two").unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({ "worker_id": "doing-two" }))])), &[], "acp", &[]).await;
    let one = "@@STEPS [{\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"1\",\"kind\":\"execute\"}]";
    h.put_pull(to_agent(1, "Gemini", one)).await;
    h.put_pull(to_agent(2, "Gemini", one)).await;
    let mut done: Vec<String> = vec![];
    for _ in 0..40 {
        done.extend(board().news(&me).iter().filter(|r| r["took"].is_u64()).filter_map(|r| r["mail"].as_str().map(String::from)));
        if done.len() > 1 {
            break;
        }
        tick_for(&mut h, 300).await;
    }
    assert_eq!(done, [uid(1), uid(2)], "每一封做完都要說一次");
}
