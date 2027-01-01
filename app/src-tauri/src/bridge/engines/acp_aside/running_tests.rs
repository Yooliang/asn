use super::*;
use serde_json::json;

fn real(case: &str) -> Vec<Value> {
    let v: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/grok-acp/background.json")).unwrap();
    v[case].as_array().unwrap().clone()
}

fn told(t: &mut Talk, v: Value) {
    t.note("_x.ai/session_notification", &json!({ "update": v }));
}

fn names(t: &Talk) -> Vec<(String, String)> {
    t.running().into_iter().map(|w| (w.name, w.kind)).collect()
}

#[test]
fn _1918_真的_grok_報的名稱_對到正在跑的那一件_做完就沒有() {
    let mut t = Talk::default();
    let all = real("left_running");
    let id = str_at(&all[0], "/update/tasks/0/task_id").to_string();
    told(&mut t, json!({ "sessionUpdate": "task_backgrounded", "task_id": id }));
    assert_eq!(names(&t), [(String::new(), String::new())], "名稱還沒到也算一件");
    t.note("_x.ai/session_notification", &all[0]);
    assert_eq!(names(&t), [("建置".to_string(), "bash".to_string())]);
    all[1..].iter().for_each(|p| {
        t.note("_x.ai/session_notification", p);
    });
    assert!(t.running().is_empty(), "{:?}", t.running());
}

#[test]
fn _1918_子代理也列_名稱收成一行切短_清單換一份時還在跑的子代理留著名稱() {
    let mut t = Talk::default();
    told(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": "S1", "parent_prompt_id": "P", "description": format!("查\n資料{}", "長".repeat(99)) }));
    told(&mut t, json!({ "sessionUpdate": "background_tasks", "tasks": [] }));
    let one = t.running().pop().unwrap();
    assert!(one.name.starts_with("查 資料") && one.name.chars().count() <= NAME_MAX, "{one:?}");
    assert_eq!((one.id.as_str(), one.kind.as_str()), ("S1", "subagent"));
    told(&mut t, json!({ "sessionUpdate": "subagent_finished", "subagent_id": "S1" }));
    assert!(t.running().is_empty());
}

#[test]
fn _1918_記名稱的清單有上限() {
    let mut t = Talk::default();
    for i in 0..LIVE_MAX + 5 {
        t.name(&format!("T{i}"), "做事", "bash");
    }
    assert_eq!(t.named.len(), LIVE_MAX);
}
