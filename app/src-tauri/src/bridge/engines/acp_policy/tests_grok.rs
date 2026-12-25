use super::*;
use serde_json::json;

fn call(tool: &str, raw: Value) -> Req {
    describe_acp_request(&json!({ "toolCall": { "kind": "other", "title": "x", "rawInput": raw, "_meta": { "x.ai/tool": { "name": tool } } } }))
}

#[test]
fn _7983_分身_定時_盯著看_跟著執行指令的設定_詢問寫得出是哪一種() {
    let cases = [
        ("spawn_subagent", json!({ "prompt": "把每個檔看一遍", "description": "找錯字", "run_in_background": true }), "執行指令：派分身：找錯字"),
        ("spawn_subagent", json!({ "prompt": "把每個檔看一遍" }), "執行指令：派分身：把每個檔看一遍"),
        ("scheduler_create", json!({ "interval": "10m", "prompt": "看一次結果" }), "執行指令：定時（10m）：看一次結果"),
        ("scheduler_delete", json!({ "task_id": "T1" }), "執行指令：取消定時"),
        ("monitor", json!({ "command": "tail -f a.log", "description": "盯" }), "執行指令：盯著看：tail -f a.log"),
    ];
    for (name, raw, says) in cases {
        let req = call(name, raw);
        assert_eq!((req.category.as_str(), req.summary.as_str()), ("execute", says));
    }
}

#[test]
fn _7983_沒登記的照舊算其他動作_長的和敏感字照樣遮() {
    assert_eq!(call("brand_new_tool", json!({ "prompt": "x" })).category, "other");
    assert_eq!(describe_acp_request(&json!({ "toolCall": { "kind": "other", "title": "x" } })).category, "other");
    let long = call("spawn_subagent", json!({ "prompt": format!("Authorization: Bearer abc.def {}", "長".repeat(400)) })).summary;
    assert!(long.chars().count() < 200 && !long.contains("abc.def"), "{long}");
}
