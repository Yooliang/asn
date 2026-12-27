use super::*;

fn real(case: &str) -> Vec<Value> {
    let v: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/grok-acp/background.json")).unwrap();
    v[case].as_array().unwrap().clone()
}

fn play(case: &str) -> Vec<(String, Vec<String>)> {
    let mut b = Board::default();
    real(case)
        .iter()
        .map(|p| {
            b.note(p);
            (text(p, "/update/sessionUpdate"), b.list().into_iter().map(|l| l.name).collect())
        })
        .collect()
}

fn names(case: &str, at: &str) -> Vec<Vec<String>> {
    play(case).into_iter().filter(|(k, _)| k == at).map(|(_, n)| n).collect()
}

#[test]
fn _7988_真的_grok_丟到背景的_在跑時列著_做完還沒說結果時還算_說完才拿掉() {
    assert_eq!(names("left_running", "background_tasks"), [vec!["建置".to_string()], vec!["建置".to_string()]]);
    assert_eq!(names("left_running", "turn_completed"), [vec!["建置".to_string()], vec![]], "交代那一輪結束時還在跑，說完結果那一輪結束才沒有");
}

#[test]
fn _7988_它自己等到結果的_做完就拿掉_不會再有一輪() {
    assert_eq!(names("waited", "task_completed"), [Vec::<String>::new()]);
    assert_eq!(names("subagent_waited", "subagent_finished"), [Vec::<String>::new()]);
}

#[test]
fn _7988_子代理也算_定時跑出來的標成定時() {
    assert_eq!(names("subagent", "subagent_spawned"), [vec!["查資料".to_string()]]);
    assert_eq!(play("subagent").last().unwrap().1, Vec::<String>::new());
    let mut b = Board::default();
    let mut timed = vec![];
    for p in real("timer") {
        b.note(&p);
        timed.extend(b.list().iter().map(|l| l.timed));
    }
    assert!(!timed.is_empty() && timed.iter().all(|t| *t) && b.list().is_empty());
}

#[test]
fn _7988_說明太長截短_換行收成一行_同一件不重複列_全部收走就空了() {
    let mut b = Board::default();
    let p = serde_json::json!({ "update": { "sessionUpdate": "background_tasks", "tasks": [{ "task_id": "t", "description": format!("第一行\n第二行{}", "長".repeat(99)), "kind": "bash", "status": "running" }] } });
    assert!(b.note(&p));
    assert!(!b.note(&p), "件數沒變就不用通知名單");
    assert!(b.list()[0].name.starts_with("第一行 第二行") && b.list()[0].name.chars().count() == NAME_MAX);
    assert_eq!((b.take().len(), b.list().len()), (1, 0));
}

#[test]
fn _1917_真的_mcode_開的子代理_照它回的名單列著_做完的拿掉() {
    let v: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/delegation-0.9.2.json")).unwrap();
    let mut b = Board::default();
    let shown: Vec<(bool, Vec<String>)> = v["snapshots"].as_array().unwrap().iter().map(|s| (b.children(s), b.list().into_iter().map(|l| l.name).collect())).collect();
    let (one, two) = (vec!["查設定檔".to_string()], vec!["查設定檔".to_string(), "改 README".to_string()]);
    let last = vec!["改 README".to_string()];
    assert_eq!(shown, [(false, vec![]), (true, one), (true, two.clone()), (false, two), (true, last.clone()), (false, last), (true, vec![]), (false, vec![])]);
    assert!(!b.children(&serde_json::json!({ "error": 1 })), "答不出來就照上次的");
}
