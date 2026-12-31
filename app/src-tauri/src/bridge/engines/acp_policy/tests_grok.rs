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

#[test]
fn _9185_換登入時斷網不是登入失效_伺服器退回才是() {
    let turned_down = "session/prompt: Internal error: Unauthorized (401) from https://example.test/v1/chat/completions: Unauthorized\n\n  Model:     grok-4.6\n  Auth:      Oidc\n  Version:   1.0.122\n  Available: (none)";
    let blip = format!("{turned_down}\n\nAuthentication is temporarily unavailable (often a network blip right after wake). Your session is still signed in and will recover automatically — retry in a few seconds; no need to run /login.");
    let google = r#"oauth2: cannot fetch token: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host"#;
    for cut in [blip.as_str(), google] {
        let e = WorkerError::classify(cut, "agent", "x");
        assert!(e.code == "auth" && !e.needs_login() && e.may_be_offline(), "{cut}");
    }
    for bad in [turned_down, "session/new: Authentication required", r#"oauth2: "invalid_grant" "Token has been expired or revoked.""#, "not logged in", r#"oauth2: "invalid_grant"; connection reset by peer"#] {
        assert!(WorkerError::classify(bad, "agent", "x").needs_login(), "{bad}");
    }
    assert!(!WorkerError::classify("quota exceeded", "agent", "x").needs_login());
}
