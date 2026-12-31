use super::*;

const REAL: &str = include_str!("../../../tests/fixtures/subagents/claude-background-agents.jsonl");

fn listed(lines: usize, since_ms: i64) -> Vec<String> {
    let text = REAL.lines().take(lines).collect::<Vec<_>>().join("\n");
    running_subagents(&text, since_ms).into_iter().map(|r| r.description).collect()
}

fn line_of(part: &str, nth: usize) -> usize {
    REAL.lines().enumerate().filter(|(_, l)| l.contains(part)).nth(nth).map(|(i, _)| i + 1).expect(part)
}

#[test]
fn _7846_在背景跑的子代理也列出來_做完一個收一個() {
    let third = line_of("a2493d8a9e2e6edcf", 0);
    assert_eq!(listed(third, 0), ["Check part 1", "Check part 2", "Check part 3"]);
    assert_eq!(listed(line_of("<task-id>a81988d88491499c0", 0), 0), ["Check part 2", "Check part 3"]);
    assert_eq!(listed(line_of("<task-id>a2493d8a9e2e6edcf", 0), 0), Vec::<String>::new());
}

#[test]
fn _7846_被停掉就收掉_做完又被叫起來就再列出來() {
    let killed = line_of("<status>killed</status>", 0);
    assert_eq!(listed(killed - 1, 0), ["Check part 1", "Check part 2"]);
    assert_eq!(listed(killed, 0), ["Check part 2"]);
    let resumed = line_of("resumedAgentId", 0);
    assert_eq!(listed(resumed - 1, 0), Vec::<String>::new());
    assert_eq!(listed(resumed, 0), ["Check part 2"]);
    assert_eq!(listed(REAL.lines().count(), 0), Vec::<String>::new());
}

#[test]
fn _7846_重開之前派的不列_重開之後派的照列() {
    let third = line_of("a2493d8a9e2e6edcf", 0);
    let second_ms = parse_iso_secs("2026-12-25T00:13:10Z").unwrap() + 955;
    assert_eq!(listed(third, second_ms), ["Check part 3"]);
    assert_eq!(listed(third, second_ms + 60_000), Vec::<String>::new());
}

#[test]
fn _7846_本人打的字裡有一樣的標記不算做完() {
    let third = line_of("a2493d8a9e2e6edcf", 0);
    let typed = json!({ "type": "user", "origin": { "kind": "human" }, "message": { "content": "<task-notification>\n<task-id>a81988d88491499c0</task-id>" } });
    let text = REAL.lines().take(third).map(str::to_string).chain([typed.to_string()]).collect::<Vec<_>>().join("\n");
    assert_eq!(running_subagents(&text, 0).len(), 3);
}

#[test]
fn _7846_同一行記了兩次_同一個只列一次() {
    let third = line_of("a2493d8a9e2e6edcf", 0);
    let once: Vec<&str> = REAL.lines().take(third).collect();
    let started: Vec<&str> = once.iter().copied().filter(|l| l.contains("\"tool_use\"")).collect();
    assert!(!started.is_empty());
    let twice = started.iter().copied().chain(once.iter().copied()).collect::<Vec<_>>().join("\n");
    assert_eq!(running_subagents(&twice, 0).len(), 3);
    let resumed = line_of("resumedAgentId", 0);
    let again = REAL.lines().take(resumed).chain(REAL.lines().nth(resumed - 1)).collect::<Vec<_>>().join("\n");
    assert_eq!(running_subagents(&again, 0).len(), 1);
}

#[test]
fn _7846_做完的通知直接記成一則訊息也算做完() {
    let third = line_of("a2493d8a9e2e6edcf", 0);
    let told = json!({ "type": "user", "origin": { "kind": "task-notification" }, "message": { "content": "<task-notification>\n<task-id>a81988d88491499c0</task-id>" } });
    let text = REAL.lines().take(third).map(str::to_string).chain([told.to_string()]).collect::<Vec<_>>().join("\n");
    assert_eq!(running_subagents(&text, 0).into_iter().map(|r| r.description).collect::<Vec<_>>(), ["Check part 2", "Check part 3"]);
}
