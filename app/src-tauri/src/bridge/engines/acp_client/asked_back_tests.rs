use super::*;
use serde_json::json;

fn seen(case: &str) -> Value {
    let all: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/ask-0.9.4.json")).unwrap();
    all[case].clone()
}

fn told(case: &str) -> Vec<Question> {
    seen(case).as_array().unwrap().iter().find_map(|m| of_tool(&m["params"]["update"])).unwrap()
}

fn two(words: &str, about: &str, many: bool) -> Question {
    Question { words: words.into(), options: vec![("甲".into(), String::new()), ("乙".into(), about.into())], many }
}

#[test]
fn _9229_真的_mcode_送來的三種反問都讀得完整() {
    assert_eq!(told("single"), [two("要先修哪一個？", "比較快", false)]);
    assert_eq!(told("many"), [two("要改哪幾個？", "比較快", true)]);
    assert_eq!(told("several"), [two("先修哪一個？", "比較快", false), two("要不要順便測？", "比較久", false)]);
}

#[test]
fn _9229_舊版只給一題的選項_照樣讀得到_跳過它自己加的那一個() {
    let old: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap();
    assert!(is_question(&old["questionnaire"]["params"]));
    assert_eq!(of_request(&old["questionnaire"]["params"]), [two("要哪個？", "", false)]);
}

#[test]
fn _9229_一般的權限詢問不是反問_別的工具不當成問題() {
    let old: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap();
    for kind in ["permission_write", "permission_read", "permission_execute"] {
        assert!(!is_question(&old[kind]["params"]), "{kind}");
    }
    assert_eq!(of_tool(&json!({ "rawInput": { "steps": [{ "command": "ls" }] } })), None);
    assert_eq!(of_tool(&json!({ "rawInput": { "path": "a.txt" } })), None);
}

fn asks(id: &str, title: &str) -> Value {
    json!({ "toolCall": { "title": title }, "options": [{ "optionId": format!("questionnaire:{id}:x"), "name": "甲", "kind": "allow_once" }] })
}

fn step(status: &str, words: &str, mode: &str) -> Value {
    json!({ "status": status, "rawInput": { "steps": [{ "question": words, "selectionMode": mode, "options": [{ "label": "甲" }, { "label": "乙" }] }] } })
}

#[test]
fn _9229_同時問兩件_各拿各的_問完的不會留到下一次() {
    let mut asking = Asking::default();
    asking.note(&step("in_progress", "先做哪個？", "single"));
    asking.note(&step("in_progress", "要改哪些？", "multiple"));
    let words = |all: Vec<Question>| all.into_iter().map(|q| (q.words, q.many, q.options.len())).collect::<Vec<_>>();
    assert_eq!(words(asking.take(&asks("b", "要改哪些？"))), [("要改哪些？".to_string(), true, 2)]);
    assert_eq!(words(asking.take(&asks("a", "先做哪個？"))), [("先做哪個？".to_string(), false, 2)]);
    asking.note(&step("completed", "先做哪個？", "single"));
    assert_eq!(words(asking.take(&asks("c", "先做哪個？"))), [("先做哪個？".to_string(), false, 1)], "答完那次的不留，照請求裡的選項");
}

#[test]
fn _9229_只有看不見的字的選項和題目_當成沒有() {
    let seen = json!({ "rawInput": { "steps": [{ "question": "\u{feff}要哪個？", "options": [{ "label": "甲" }, { "label": "\u{200b}" }] }, { "question": "\u{200b}", "options": [] }] } });
    assert_eq!(of_tool(&seen), Some(vec![Question { words: "要哪個？".into(), options: vec![("甲".into(), String::new())], many: false }]));
}
