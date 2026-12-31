use super::*;
use serde_json::json;

fn say(t: &mut Talk, prompt: &str, text: &str) {
    t.heard(&json!({ "update": { "content": { "text": text } }, "_meta": { "promptId": prompt } }));
}
fn running(t: &mut Talk, prompt: &str, text: &str) -> Vec<Aside> {
    t.note("_x.ai/queue/changed", &json!({ "runningPromptId": prompt, "runningText": text }))
}
fn event(t: &mut Talk, v: Value) -> Vec<Aside> {
    t.note("_x.ai/session_notification", &json!({ "update": v }))
}
fn done(t: &mut Talk, prompt: &str) -> Vec<Aside> {
    event(t, json!({ "sessionUpdate": "turn_completed", "prompt_id": prompt }))
}
fn started(task: &str, during: Option<&str>) -> Vec<Aside> {
    vec![Aside::Started { task: task.into(), during: during.map(String::from) }]
}

#[test]
fn 三種自己開的輪_都認得是哪件背景工作() {
    for (prompt, text) in [("task-completed-T1", ""), ("subagent-completed-T1", ""), ("notifications-x", "<monitor-event task_id=\"T1\">\n[盯] 第一行")] {
        let mut t = Talk::default();
        assert_eq!(running(&mut t, prompt, text), [Aside::Running(Some("T1".into()))]);
        assert_eq!(running(&mut t, prompt, text), [], "同一輪重複通知不算");
        say(&mut t, prompt, "做完");
        say(&mut t, prompt, "了");
        assert_eq!(done(&mut t, prompt), [Aside::Said { task: "T1".into(), text: "做完了".into() }, Aside::Running(None)]);
        assert_eq!(done(&mut t, prompt), []);
    }
}

#[test]
fn 自己送的那一輪只拿自己的字_插話的留給它結束時() {
    let mut t = Talk::default();
    running(&mut t, "task-completed-T1", "");
    say(&mut t, "task-completed-T1", "插話");
    t.begin();
    running(&mut t, "own", "問");
    say(&mut t, "own", "答");
    assert_eq!(done(&mut t, "own"), []);
    assert_eq!(t.take_own(Some("own")), "答");
    assert_eq!(done(&mut t, "task-completed-T1")[0], Aside::Said { task: "T1".into(), text: "插話".into() });
}

#[test]
fn 沒帶編號的程式_照舊整段拿_上一輪沒拿的不留到下一輪() {
    let mut t = Talk::default();
    say(&mut t, "", "前一輪");
    t.begin();
    say(&mut t, "", "甲");
    say(&mut t, "", "乙");
    assert_eq!(t.take_own(None), "甲乙");
    say(&mut t, "", "丙");
    assert_eq!(t.take_own(Some("own")), "丙");
}

#[test]
fn 背景裡再開背景_算在原來那件上_分身的父輪認得出來() {
    let mut t = Talk::default();
    running(&mut t, "own", "問");
    assert_eq!(t.note("_x.ai/task_backgrounded", &json!({ "update": { "sessionUpdate": "task_backgrounded", "task_id": "T1" } })), started("T1", None));
    assert_eq!(event(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": "S1", "parent_prompt_id": "own" })), started("S1", None));
    assert_eq!(event(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": "S2" })), []);
    running(&mut t, "task-completed-T1", "");
    assert_eq!(t.note("_x.ai/task_backgrounded", &json!({ "update": { "sessionUpdate": "task_backgrounded", "task_id": "T2" } })), started("T2", Some("T1")));
    assert_eq!(event(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": "S3", "parent_prompt_id": "task-completed-T1" })), started("S3", Some("T1")));
    assert_eq!(t.note("_x.ai/scheduled_task_fired", &json!({ "update": { "sessionUpdate": "scheduled_task_fired", "task_id": "D1", "subagent_id": "S4" } })), started("S4", Some("D1")));
}

#[test]
fn 接回對話時重報的定時_不算在剛好來的那封信上() {
    let mut t = Talk::default();
    let created = json!({ "update": { "sessionUpdate": "scheduled_task_created", "task_id": "D1" } });
    running(&mut t, "own", "別人的信");
    assert_eq!(t.note("_x.ai/scheduled_task_created", &created), []);
    t.acted(&json!({ "sessionUpdate": "tool_call_update", "rawInput": { "variant": "SchedulerCreate" } }));
    assert_eq!(t.note("_x.ai/scheduled_task_created", &created), [started("D1", None), timer(true)].concat());
    assert_eq!(t.note("_x.ai/scheduled_task_created", &created), []);
    assert_eq!(event(&mut t, json!({ "sessionUpdate": "scheduled_task_deleted", "task_id": "D1" })), timer(false));
}

fn timer(on: bool) -> Vec<Aside> {
    vec![Aside::Timer { task: "D1".into(), on }]
}

fn backgrounded(t: &mut Talk, task: &str) {
    t.note("_x.ai/task_backgrounded", &json!({ "update": { "sessionUpdate": "task_backgrounded", "task_id": task } }));
}
fn completed(t: &mut Talk, task: &str, will_wake: bool) {
    let snapshot = json!({ "task_id": task, "command": "npm test", "exit_code": 0 });
    t.note("_x.ai/task_completed", &json!({ "update": { "sessionUpdate": "task_completed", "task_snapshot": snapshot, "will_wake": will_wake } }));
}

#[test]
fn _7988_程式停掉時_還在跑的與結果還沒說的算沒做完() {
    let mut t = Talk::default();
    t.begin();
    running(&mut t, "own", "問");
    for task in ["在跑", "等到了", "做完等著說"] {
        backgrounded(&mut t, task);
    }
    for s in ["分身在跑", "分身做完"] {
        event(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": s, "parent_prompt_id": "own" }));
    }
    completed(&mut t, "等到了", false);
    completed(&mut t, "做完等著說", true);
    event(&mut t, json!({ "sessionUpdate": "subagent_finished", "subagent_id": "分身做完", "status": "completed" }));
    assert_eq!(t.lost(), ["在跑", "做完等著說", "分身在跑"]);
    assert!(t.lost().is_empty(), "只說一次");
}

#[test]
fn _7988_結果說到一半停掉也算沒做完_說完就不算_盯著的說了一句還在盯() {
    let telling = |finish: bool| {
        let mut t = Talk::default();
        backgrounded(&mut t, "T1");
        completed(&mut t, "T1", true);
        running(&mut t, "task-completed-T1", "");
        if finish {
            done(&mut t, "task-completed-T1");
        }
        t.lost()
    };
    assert_eq!((telling(false), telling(true)), (vec!["T1".to_string()], vec![]));
    let mut t = Talk::default();
    backgrounded(&mut t, "T1");
    running(&mut t, "notifications-x", "<monitor-event task_id=\"T1\">");
    done(&mut t, "notifications-x");
    assert_eq!(t.lost(), ["T1"]);
}

#[test]
fn _7988_分身的結果當輪就讀過_排好的那一輪被丟掉_閒下來就不算沒做完() {
    let read_in_turn = || {
        let mut t = Talk::default();
        t.begin();
        running(&mut t, "own", "問");
        event(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": "S1", "parent_prompt_id": "own" }));
        event(&mut t, json!({ "sessionUpdate": "subagent_finished", "subagent_id": "S1", "status": "completed", "will_wake": true }));
        t.over();
        t
    };
    assert!(read_in_turn().left().is_empty() && read_in_turn().lost().is_empty(), "閒著時重開");
    let mut t = read_in_turn();
    t.begin();
    backgrounded(&mut t, "T1");
    assert_eq!(t.lost(), ["T1"], "處理下一封時當掉");
}

#[test]
fn _7988_定時開的那一次_停掉不算() {
    let mut t = Talk::default();
    t.acted(&json!({ "sessionUpdate": "tool_call_update", "rawInput": { "variant": "SchedulerCreate" } }));
    event(&mut t, json!({ "sessionUpdate": "scheduled_task_created", "task_id": "D1" }));
    event(&mut t, json!({ "sessionUpdate": "subagent_spawned", "subagent_id": "S1" }));
    event(&mut t, json!({ "sessionUpdate": "scheduled_task_fired", "task_id": "D1", "subagent_id": "S1" }));
    running(&mut t, "subagent-completed-S1", "");
    assert!(t.lost().is_empty());
}
