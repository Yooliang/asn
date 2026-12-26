use super::*;
use serde_json::json;

#[test]
fn 剛開的視窗先寫自動名字再換成指定的_換好之前不列() {
    let d = tempfile::tempdir().unwrap();
    let now = crate::heartbeat::now_ms();
    let put = |pid: u32, shown: &str, source: &str, started: u64| {
        let v = json!({"pid": pid, "sessionId": format!("s{pid}"), "name": shown, "nameSource": source, "startedAt": started, "cwd": "/p", "kind": "interactive", "entrypoint": "cli"});
        std::fs::write(d.path().join(format!("{pid}.json")), v.to_string()).unwrap();
    };
    put(1, "proj-73", "derived", now);
    put(2, "阿明", "user", now);
    put(3, "proj-f2", "derived", now - 60_000);
    let names = |d: &std::path::Path| -> Vec<String> { read_sessions(d, |_| true, 0, "").unwrap().into_iter().map(|w| w.name).collect() };
    assert_eq!(names(d.path()), ["proj-f2", "阿明"], "本人沒取名字的視窗照列，只是晚兩秒");
    put(1, "阿土伯", "user", now);
    assert_eq!(names(d.path()), ["proj-f2", "阿土伯", "阿明"]);
}

#[test]
fn 指紋_同名但換了一個視窗就算變() {
    let one = |pid: u32| vec![parse_session(&json!({"pid": pid, "sessionId": "s1", "name": "阿明", "cwd": "/p", "kind": "interactive", "entrypoint": "cli"})).unwrap()];
    assert_eq!(local_fingerprint(&one(1)), local_fingerprint(&one(1)));
    assert_ne!(local_fingerprint(&one(1)), local_fingerprint(&one(4242)));
}
