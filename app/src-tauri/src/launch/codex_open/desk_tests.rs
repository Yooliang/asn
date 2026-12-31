use super::desk::{codex_profile, labels_open_at, look_of, resume_args, Look};
use super::server::{AppServer, Server};
use super::tests::{launch_fake, node_ok};
use crate::launch::config::LaunchConfig;
use crate::launch::profiles::{LaunchMode, Profile};
use serde_json::json;

const T: &str = "01a2b5d4-c0c5-7192-893f-f8e5443265ff";

fn sv(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn _1917_真的_codex_0_180_回的對話_讀得出型號_強度_資料夾_時間() {
    let thread = json!({ "id": T, "ephemeral": false, "modelProvider": "lab", "model": "gpt-6-sol", "reasoningEffort": "high", "createdAt": 1798346948, "updatedAt": 1798347365, "status": { "type": "notLoaded" }, "path": "/h/sessions/r.jsonl", "cwd": "/root/lab/work", "cliVersion": "0.180.0", "name": "新寇", "turns": [] });
    let done = json!({ "data": [{ "id": "t", "status": "completed", "startedAt": 1798347365, "completedAt": 1798347365 }] });
    let want = Look { cwd: "/root/lab/work".into(), model: Some("gpt-6-sol".into()), effort: Some("high".into()), started_ms: Some(1_798_346_948_000), status: "idle", rollout: Some("/h/sessions/r.jsonl".into()) };
    assert_eq!(look_of(&thread, &Ok(done), Some(0)), want);
    let running = json!({ "data": [{ "id": "t", "status": "inProgress", "startedAt": 1798347365, "completedAt": null }] });
    assert_eq!(look_of(&thread, &Ok(running), Some(0)).status, "busy");
    let old = look_of(&json!({ "id": T, "cwd": "/w", "reasoningEffort": null }), &Err("讀不到".into()), None);
    assert_eq!((old.model, old.effort, old.started_ms, old.status), (None, None, None, "unknown"), "舊版沒給的欄位就是沒有，不編");
}

#[test]
fn _1917_接回的參數_一律用對話代號_兩種命令形狀都對_使用者自己指定的不硬接() {
    assert_eq!(resume_args(&sv(&["-s", "workspace-write"]), "codex.exe", "小寇", T).unwrap(), sv(&["-s", "workspace-write", "resume", T]));
    assert_eq!(resume_args(&sv(&["-s", "workspace-write", "resume", "小寇"]), "codex.exe", "小寇", T).unwrap(), sv(&["-s", "workspace-write", "resume", T]), "舊寫法照名字接的換成代號");
    assert_eq!(resume_args(&sv(&["-lc", "/usr/bin/codex -s workspace-write"]), "sh", "小寇", T).unwrap(), sv(&["-lc", &format!("/usr/bin/codex -s workspace-write resume {T}")]));
    assert!(resume_args(&sv(&["resume", "--last"]), "codex.exe", "小寇", T).unwrap_err().contains("自己指定"));
}

#[test]
fn _1917_開著的視窗叫什麼_只列鎖還在的_可以跳過自己那一段() {
    let d = tempfile::tempdir().unwrap();
    let row = |id: &str, shown: &str| json!({ "id": id, "thread_name": shown, "updated_at": "x" }).to_string() + "\n";
    let gone = "01a2b5d4-2222-7192-893f-f8e5443265ff";
    std::fs::write(d.path().join("session_index.jsonl"), row(T, "小寇") + &row(gone, "關掉的")).unwrap();
    let locks = d.path().join("thread-writer-locks");
    std::fs::create_dir_all(&locks).unwrap();
    std::fs::write(locks.join(format!("{T}.lock")), "").unwrap();
    assert_eq!(labels_open_at(d.path(), true, ""), ["小寇"]);
    assert!(labels_open_at(d.path(), true, T).is_empty());
}

#[test]
fn _1917_挑_codex_啟動設定_先挑叫_codex_的_停用的和別家的不算() {
    let p = |engine: &str, disabled: bool| Profile { label: String::new(), command: "x".into(), args: vec![], engine: engine.into(), mode: LaunchMode::Window, disabled, disabled_reason: String::new() };
    let cfg = |rows: Vec<(&str, Profile)>| LaunchConfig { profiles: rows.into_iter().map(|(k, v)| (k.to_string(), v)).collect(), cwd_allow: vec![], max_per_hour: 6 };
    assert_eq!(codex_profile(&cfg(vec![("a", p("codex", false)), ("codex", p("codex", false))])).as_deref(), Some("codex"));
    assert_eq!(codex_profile(&cfg(vec![("a", p("codex", false)), ("codex", p("codex", true))])).as_deref(), Some("a"));
    assert_eq!(codex_profile(&cfg(vec![("claude", p("claude", false)), ("codex", p("codex", true))])), None);
}

#[test]
fn _1917_讀對話_沒有這段或沒有紀錄檔都是沒有_真的錯誤不當成沒有() {
    if !node_ok() {
        return;
    }
    let d = tempfile::tempdir().unwrap();
    let mut s = AppServer::open(launch_fake(&d.path().join("calls.log"))).unwrap();
    assert_eq!(s.read_thread("missing"), Ok(None));
    assert_eq!(s.read_thread("norollout"), Ok(None));
    assert_eq!(s.read_thread("full").unwrap().unwrap().0["id"], "full");
    assert!(s.read_thread("weird").unwrap().unwrap().1.is_err(), "忙不忙讀不到：對話還是有，狀態不明");
    assert!(s.read_thread("bad").unwrap_err().contains("invalid thread id"));
    s.close();
}
