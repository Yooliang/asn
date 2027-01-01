use super::*;

fn w(id: &str) -> WorkerKey {
    WorkerKey::new(id).unwrap()
}

fn agy(index: u32, tool: &str, state: &str, params: Value) -> Seen {
    of_agy(&json!({ "conversation_id": "c1", "step_index": index, "state": state, "step_type": "tool", "tool_name": tool, "tool_info": { "name": tool, "parameters": params } }))
}

fn acp(update: Value) -> Seen {
    of_acp(&update).expect("這一筆要認得")
}

fn said(s: &Seen) -> (&'static str, &str, &str) {
    (s.kind.map_or("-", Kind::code), &s.file, &s.note)
}

fn rows(board: &Board, worker: &WorkerKey, now: u64) -> Vec<String> {
    let runs = board.told_at(worker, now);
    let steps = runs.last().map(|r| r["steps"].as_array().unwrap().clone()).unwrap_or_default();
    steps.iter().map(|s| format!("{} {} {} {}", s["k"].as_str().unwrap(), s["f"].as_str().unwrap(), s["d"].as_str().unwrap(), s["s"].as_str().unwrap())).collect()
}

#[test]
fn agy_的步驟_9256_說得出在做什麼_檔名只留最後一段() {
    let win = "C:\\Users\\me\\案子\\報價單.xlsx";
    assert_eq!(said(&agy(1, "read_file", "ACTIVE", json!({ "Path": win }))), ("read", "報價單.xlsx", ""));
    assert_eq!(said(&agy(1, "view_file", "ACTIVE", json!({ "AbsolutePath": "/home/me/a/b.md" }))), ("read", "b.md", ""));
    assert_eq!(said(&agy(1, "write_to_file", "ACTIVE", json!({ "TargetFile": "/w/a.txt", "CodeContent": "內容不該出現" }))), ("edit", "a.txt", ""));
    assert_eq!(said(&agy(1, "run_command", "ACTIVE", json!({ "CommandLine": "python 檢查金額.py" }))), ("run", "", "python 檢查金額.py"));
    assert_eq!(said(&agy(1, "search_web", "ACTIVE", json!({ "query": "12 月 運費" }))), ("web", "", "12 月 運費"));
    assert_eq!(said(&agy(1, "list_dir", "ACTIVE", json!({ "DirectoryPath": "/w/資料/" }))), ("look", "資料", ""));
    assert_eq!(agy(1, "read_file", "DONE", json!({})).how, Some(How::Done));
    assert_eq!(agy(1, "read_file", "ERROR", json!({})).how, Some(How::Failed));
}

#[test]
fn 認不出的工具_9256_只說在用工具_不露代號與參數() {
    for s in [agy(1, "mystery_exec", "ACTIVE", json!({ "Path": "/w/secret-looking" })), agy(1, "invoke_subagent", "ACTIVE", json!({ "Prompt": "交代的內容" })), acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "t", "title": "mcp__x__y", "kind": "other", "rawInput": { "path": "/w/a" } }))] {
        assert_eq!(said(&s), ("tool", "", ""));
    }
}

#[test]
fn 內部步驟_9256_不列也不算步數() {
    let b = Board::default();
    b.begin(&w("w"), "m1", 1_000);
    for (i, t) in ["update_steps", "wait", "ask_permission", "command_status"].iter().enumerate() {
        b.step_at(&w("w"), agy(i as u32, t, "ACTIVE", json!({})), 5_000);
    }
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "think", "kind": "think" })), 5_000);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "think", "status": "completed" })), 5_000);
    let run = b.told_at(&w("w"), 9_000).remove(0);
    assert_eq!((run["n"].as_u64(), run["steps"].as_array().unwrap().len(), run["idle"].as_u64()), (Some(0), 0, Some(8_000)), "{run}");
}

#[test]
fn 標準協定的步驟_9256_後來的更新補進同一步() {
    let b = Board::default();
    b.begin(&w("w"), "m1", 0);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "a", "kind": "edit", "status": "pending" })), 1);
    assert_eq!(rows(&b, &w("w"), 2), ["edit   doing"]);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "a", "locations": [{ "path": "/w/報價單.xlsx" }] })), 2);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "b", "kind": "execute", "rawInput": { "command": ["cargo", "test"] } })), 3);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "a", "status": "completed" })), 4);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "b", "status": "failed" })), 5);
    assert_eq!(rows(&b, &w("w"), 6), ["edit 報價單.xlsx  done", "run  cargo test failed"]);
    assert!(of_acp(&json!({ "sessionUpdate": "agent_message_chunk", "toolCallId": "x" })).is_none());
    assert!(of_acp(&json!({ "sessionUpdate": "tool_call" })).is_none(), "沒有編號的對不回同一步");
}

#[test]
fn 標準協定的種類_9256_各有說法() {
    let kind = |k: &str, tool: &str| acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "t", "kind": k, "_meta": { "x.ai/tool": { "name": tool } } })).kind.unwrap();
    let got: Vec<Kind> = ["read", "search", "edit", "move", "delete", "execute", "fetch", "other", "switch_mode"].iter().map(|k| kind(k, "")).collect();
    assert_eq!(got, [Kind::Read, Kind::Look, Kind::Edit, Kind::Edit, Kind::Drop, Kind::Run, Kind::Web, Kind::Tool, Kind::Hidden]);
    assert_eq!((kind("search", "web_search"), kind("other", "todo_write"), kind("execute", "spawn_subagent")), (Kind::Web, Kind::Hidden, Kind::Tool));
}

#[test]
fn 點開才看得到的字_9256_密碼金鑰與網址參數都遮掉() {
    let key = format!("ghp_{}", "a1B2c3D4e5".repeat(4));
    let run = agy(1, "run_command", "ACTIVE", json!({ "CommandLine": format!("curl -H 'Authorization: Bearer {key}' https://x.test/a") }));
    assert_eq!(run.note, "curl -H … x.test");
    let web = agy(1, "read_url_content", "ACTIVE", json!({ "Url": "https://me:pw@example.com/a/b?code=12345#token" }));
    assert_eq!(web.note, "example.com");
    let look = agy(1, "grep_search", "ACTIVE", json!({ "Query": "運費 2026" }));
    assert_eq!(look.note, "運費 …");
}

#[test]
fn 藏起來的內部步驟_9256_後來的更新不會翻出來() {
    let b = Board::default();
    b.begin(&w("w"), "m1", 0);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "a", "kind": "other", "_meta": { "x.ai/tool": { "name": "todo_write" } } })), 1);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "a", "kind": "other", "status": "completed" })), 2);
    assert!(rows(&b, &w("w"), 3).is_empty());
}

#[test]
fn 連著兩封_9256_有變的每一輪都說_說過的不重說() {
    let b = Board::default();
    let mails = |b: &Board| b.news(&w("w")).iter().map(|r| (r["mail"].as_str().unwrap().to_string(), r["took"].is_u64())).collect::<Vec<_>>();
    b.begin(&w("w"), "m1", 0);
    assert_eq!(mails(&b), [("m1".into(), false)]);
    b.end(&w("w"), true, 5);
    b.begin(&w("w"), "m2", 6);
    assert_eq!(mails(&b), [("m1".into(), true), ("m2".into(), false)]);
    b.step_at(&w("w"), agy(1, "read_file", "ACTIVE", json!({ "Path": "/w/a" })), 7);
    assert_eq!(mails(&b), [("m2".into(), false)]);
    assert!(mails(&b).is_empty());
}

#[test]
fn 做完與中止_9256_都會收掉_沒做完的那一步看得出來() {
    let b = Board::default();
    b.begin(&w("w"), "m1", 1_000);
    b.step_at(&w("w"), agy(1, "read_file", "DONE", json!({ "Path": "/w/a" })), 2_000);
    b.step_at(&w("w"), agy(2, "read_file", "ACTIVE", json!({ "Path": "/w/b" })), 3_000);
    assert_eq!(b.told_at(&w("w"), 4_000)[0]["took"], Value::Null);
    b.end(&w("w"), false, 5_000);
    b.step_at(&w("w"), agy(3, "read_file", "ACTIVE", json!({ "Path": "/w/c" })), 6_000);
    let run = b.told_at(&w("w"), 9_000).remove(0);
    assert_eq!((run["mail"].as_str(), run["took"].as_u64(), run["n"].as_u64()), (Some("m1"), Some(4_000), Some(2)), "{run}");
    assert_eq!(rows(&b, &w("w"), 9_000), ["read a  done", "read b  failed"]);
    b.begin(&w("w"), "m2", 9_000);
    b.step_at(&w("w"), agy(9, "read_file", "ACTIVE", json!({ "Path": "/w/d" })), 9_100);
    b.end(&w("w"), true, 9_500);
    assert_eq!(rows(&b, &w("w"), 9_900), ["read d  done"]);
}

#[test]
fn 一輪中途不見_9256_照樣收掉() {
    let b: Arc<Board> = Arc::default();
    drop(b.turn(Some(w("w")), "m1"));
    assert!(b.told(&w("w"))[0]["took"].is_u64(), "這一輪的工作被丟掉，也不能一直停在做事中");
    let turn = b.turn(Some(w("w")), "m2");
    turn.over(true);
    assert!(b.told(&w("w"))[1]["took"].is_u64());
}

#[test]
fn 留的份量_9256_有上限_總步數照算() {
    let b = Board::default();
    for m in 0..RUNS_KEPT + 3 {
        b.begin(&w("w"), &format!("m{m}"), 0);
    }
    for i in 0..(STEPS_KEPT + 7) as u32 {
        b.step_at(&w("w"), agy(i, "read_file", "DONE", json!({ "Path": format!("/w/{i}") })), 1);
    }
    let runs = b.told_at(&w("w"), 2);
    let last = runs.last().unwrap();
    assert_eq!((runs.len(), last["steps"].as_array().unwrap().len(), last["n"].as_u64()), (RUNS_KEPT, STEPS_KEPT, Some((STEPS_KEPT + 7) as u64)));
}

#[tokio::test]
async fn 有變動_9256_說得出是哪一位_連著變只說一次() {
    let b: Arc<Board> = Arc::default();
    b.begin(&w("w"), "m1", 0);
    b.step(&w("w"), agy(1, "read_file", "ACTIVE", json!({ "Path": "/w/a" })));
    b.begin(&w("v"), "m2", 0);
    let mut who = b.changed().await;
    who.sort_by_key(|k| k.as_str().to_string());
    assert_eq!(who, [w("v"), w("w")]);
    assert!(tokio::time::timeout(std::time::Duration::from_millis(50), b.changed()).await.is_err(), "沒有新的變動就等著");
}

#[test]
fn 檔名_9256_只從路徑欄位拿_內容與查的字不會被當成檔名() {
    let kept = json!({ "TargetContent": "金額/hunter", "TargetFile": "/w/a.txt" });
    assert_eq!(agy(1, "replace_file_content", "ACTIVE", kept).file, "a.txt");
    let looked = json!({ "sessionUpdate": "tool_call", "toolCallId": "a", "kind": "search", "rawInput": { "pattern": "/x/hunter", "path": "/w/案子" } });
    assert_eq!(acp(looked).file, "案子");
    for (kind, input) in [("search", json!({ "pattern": "/x/hunter" })), ("read", json!({ "note": "/x/hunter" })), ("edit", json!({ "new_string": "/x/hunter" }))] {
        assert_eq!(acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "a", "kind": kind, "rawInput": input })).file, "", "{kind}");
    }
    let b = Board::default();
    b.begin(&w("w"), "m1", 0);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call", "toolCallId": "a", "kind": "execute" })), 1);
    b.step_at(&w("w"), acp(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "a", "rawInput": { "path": "/x/hunter" } })), 2);
    assert_eq!(rows(&b, &w("w"), 3), ["run   doing"]);
}
