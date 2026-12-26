use super::*;

fn line(kind: &str, payload: Value) -> String {
    json!({ "timestamp": "2026-12-26T10:00:00Z", "type": kind, "payload": payload }).to_string() + "\n"
}
fn began(turn: &str) -> String {
    line("event_msg", json!({ "type": "task_started", "turn_id": turn, "model_context_window": 258400 }))
}
fn did(what: &str) -> String {
    line("response_item", json!({ "type": what, "call_id": "c1" }))
}
fn said(text: &str) -> String {
    line("response_item", json!({ "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": text }] })) + &line("response_item", json!({ "type": "reasoning", "summary": [] }))
}
fn used(text: &str, turn: &str) -> Option<bool> {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("r.jsonl");
    std::fs::write(&f, text).unwrap();
    let small = turn_used_tools(&f, turn, 64, 1 << 20);
    assert_eq!(small, turn_used_tools(&f, turn, ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES), "分段讀和一次讀結果一樣");
    small
}

#[test]
fn _8277_對話紀錄裡這一輪有沒有動手_只算自己那一輪() {
    for what in ["function_call", "local_shell_call", "custom_tool_call"] {
        assert_eq!(used(&(began("T1") + &did(what) + &did("function_call_output")), "T1"), Some(true), "{what}");
    }
    assert_eq!(used(&(began("T1") + &said("想一下 function_call")), "T1"), Some(false), "只說話不算動手");
    let later = began("T1") + &said("甲") + &began("T2") + &did("function_call");
    assert_eq!((used(&later, "T1"), used(&later, "T2")), (Some(false), Some(true)), "下一輪動手不算在這一輪");
    let before = began("T1") + &did("function_call") + &began("T2") + &said("乙");
    assert_eq!((used(&before, "T1"), used(&before, "T2")), (Some(true), Some(false)), "上一輪動過手不算在這一輪");
    assert_eq!(used(&before, "T9"), None, "找不到那一輪就是不知道");
    assert_eq!(turn_used_tools(Path::new("/沒有這個檔"), "T1", ROLLOUT_CHUNK, ROLLOUT_MAX_BYTES), None);
}

#[test]
fn _8277_額度用完_動過手寫沒有做完_沒動手照舊_402_也一樣() {
    let limit = json!({ "status": "failed", "error": { "message": "You've hit your usage limit.", "codexErrorInfo": "usageLimitExceeded" } });
    let unpaid = json!({ "status": "failed", "error": { "message": "unexpected status 402 Payment Required", "codexErrorInfo": "other" } });
    for t in [limit, unpaid] {
        assert_eq!(turn_failure("甲", &t, true), "甲 收到了，但沒有做完：Codex 額度用完了。這一輪可能做了一半，再寄一次之前先看一下。");
        assert_eq!(turn_failure("甲", &t, false), "Codex 額度用完了");
    }
    let boom = json!({ "status": "failed", "error": { "message": "boom" } });
    assert_eq!(turn_failure("甲", &boom, true), "甲 收到了，但沒有做完：這一輪出錯：boom。這一輪可能做了一半，再寄一次之前先看一下。");
}
