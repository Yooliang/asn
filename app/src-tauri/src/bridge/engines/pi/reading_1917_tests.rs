use super::*;

const NOW: u64 = 1_800_000_000_000;
const SID: &str = "11111111-1111-4111-8111-111111111111";

fn put(home: &Path, extra: Value) {
    let dir = windows_dir(home);
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": 7, "sessionId": SID, "name": "小丙", "pid": 7, "cwd": "D:/g/x", "state": "busy", "at": NOW });
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    std::fs::write(dir.join(format!("{SID}.json")), v.to_string()).unwrap();
}

#[test]
fn _1917_pi_忙超過十分鐘沒進展才帶最後進展的時間() {
    let h = tempfile::tempdir().unwrap();
    let told = |extra: Value| {
        put(h.path(), extra);
        read_windows(&windows_dir(h.path()), NOW, |_| true)[0].progress_at
    };
    let old = NOW - QUIET_MS - 1;
    assert_eq!(told(json!({ "progressAt": old })), Some(old));
    assert_eq!(told(json!({ "progressAt": NOW - QUIET_MS })), None, "剛好十分鐘還不算");
    assert_eq!(told(json!({ "progressAt": old, "state": "idle" })), None, "閒著的不算卡住");
    assert_eq!(told(json!({})), None, "舊擴充沒送就不猜");
}

#[test]
fn _1917_pi_子代理照擴充送的列出_舊擴充和別的對話回看不到() {
    let h = tempfile::tempdir().unwrap();
    let names = |sid: &str| running_tasks(h.path(), sid, NOW).map(|l| l.into_iter().map(|r| (r.id, r.description)).collect::<Vec<_>>());
    assert_eq!(names(SID), None, "沒有登記檔");
    put(h.path(), json!({ "subagents": [{ "id": "t1-0", "name": "scout：找\n檔案", "at": NOW }] }));
    assert_eq!(names(SID), Some(vec![("t1-0".into(), "scout：找 檔案".into())]));
    put(h.path(), json!({ "subagents": [] }));
    assert_eq!(names(SID), Some(vec![]), "看得到，只是現在沒有");
    put(h.path(), json!({ "subagents": [{ "id": "t1-0", "name": "scout" }], "at": NOW - WINDOW_MAX_AGE_MS - 1 }));
    assert_eq!(names(SID), None, "擴充很久沒更新了，不拿舊的當現在");
    put(h.path(), json!({ "ext": 5 }));
    assert_eq!(names(SID), None, "舊擴充沒送，不能說成沒有");
}
