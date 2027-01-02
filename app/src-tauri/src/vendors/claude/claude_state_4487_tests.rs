use super::{state_source_of, CLAUDE_PLUGIN_SOURCE, CLAUDE_SESSION_SOURCE};
use crate::bridge::roster::{apply_mod_status, roster_body, Window, MOD_BUSY_MAX_AGE_MS, MOD_STATUS_MAX_AGE_MS, SCREEN_DIR};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const NOW: u64 = 10_000_000_000;

struct Dirs {
    _root: tempfile::TempDir,
    status: PathBuf,
    screen: PathBuf,
}

fn dirs() -> Dirs {
    let root = tempfile::tempdir().unwrap();
    let (status, screen) = (root.path().join("status"), root.path().join(SCREEN_DIR));
    std::fs::create_dir_all(&status).unwrap();
    std::fs::create_dir_all(&screen).unwrap();
    Dirs { _root: root, status, screen }
}

fn put(dir: &Path, sid: &str, v: Value) {
    std::fs::write(dir.join(format!("{sid}.json")), v.to_string()).unwrap();
}

fn listed(d: &Dirs, session_status: &str) -> Value {
    let mut ws = vec![Window::claude("T-甲", Some(session_status.into()), "/a/b", 1, 0, Some("s1".into()))];
    apply_mod_status(&mut ws, &d.status, NOW);
    roster_body(&ws, None, Value::Null)["agents"][0].clone()
}

#[test]
fn 外掛狀態檔被採用時_claude_條目帶_claude_plugin() {
    let d = dirs();
    for (state, status) in [("busy", "busy"), ("idle", "idle"), ("waiting_user", "waiting"), ("background", "busy"), ("scheduled", "busy")] {
        put(&d.status, "s1", json!({"sessionId":"s1","state":state,"at":NOW - 1000}));
        let a = listed(&d, "idle");
        assert_eq!((a["status"].as_str(), a["state_source"].as_str()), (Some(status), Some(CLAUDE_PLUGIN_SOURCE)), "{state} {a}");
        assert_eq!(a["mod_loaded"], json!(true), "{a}");
    }
}

#[test]
fn 外掛狀態檔過期_缺少_已結束_或不認得時_claude_條目帶_claude_session_狀態照_session_檔() {
    let d = dirs();
    let a = listed(&d, "busy");
    assert_eq!((a["status"].as_str(), a["state_source"].as_str()), (Some("busy"), Some(CLAUDE_SESSION_SOURCE)), "缺少：{a}");
    for stale in [
        json!({"sessionId":"s1","state":"busy","at":NOW - MOD_BUSY_MAX_AGE_MS - 1}),
        json!({"sessionId":"s1","state":"background","at":NOW - MOD_BUSY_MAX_AGE_MS - 1}),
        json!({"sessionId":"s1","state":"idle","at":NOW - MOD_STATUS_MAX_AGE_MS - 1}),
        json!({"sessionId":"s1","state":"idle","detail":"已結束","at":NOW}),
        json!({"sessionId":"s2","state":"busy","at":NOW}),
        json!({"sessionId":"s1","state":"thinking","at":NOW}),
    ] {
        put(&d.status, "s1", stale.clone());
        let a = listed(&d, "idle");
        assert_eq!((a["status"].as_str(), a["state_source"].as_str()), (Some("idle"), Some(CLAUDE_SESSION_SOURCE)), "{stale} {a}");
        assert!(a.get("mod_loaded").is_none(), "{a}");
    }
}

#[test]
fn 來源和名單用的是同一個採用判斷_忙碌心跳邊界前後一起換() {
    let d = dirs();
    put(&d.status, "s1", json!({"sessionId":"s1","state":"busy","at":NOW - MOD_BUSY_MAX_AGE_MS}));
    let a = listed(&d, "idle");
    assert_eq!((a["status"].as_str(), a["state_source"].as_str()), (Some("busy"), Some(CLAUDE_PLUGIN_SOURCE)), "{a}");
    put(&d.status, "s1", json!({"sessionId":"s1","state":"busy","at":NOW - MOD_BUSY_MAX_AGE_MS - 1}));
    let a = listed(&d, "idle");
    assert_eq!((a["status"].as_str(), a["state_source"].as_str()), (Some("idle"), Some(CLAUDE_SESSION_SOURCE)), "{a}");
}

#[test]
fn 新鮮的畫面代號只換說明_名單狀態與來源不變() {
    let d = dirs();
    put(&d.status, "s1", json!({"sessionId":"s1","state":"busy","at":NOW - 1000}));
    for code in ["permission", "login", "usage_limit", "attention"] {
        put(&d.screen, "s1", json!({"sessionId":"s1","code":code,"at":NOW}));
        let a = listed(&d, "idle");
        let label = crate::launch::screen_catalog::label_of(code).unwrap();
        assert_eq!((a["status"].as_str(), a["state_source"].as_str(), a["detail"].as_str()), (Some("busy"), Some(CLAUDE_PLUGIN_SOURCE), Some(label)), "{code} {a}");
    }
    std::fs::remove_file(d.status.join("s1.json")).unwrap();
    put(&d.screen, "s1", json!({"sessionId":"s1","code":"usage_limit","at":NOW}));
    let a = listed(&d, "idle");
    assert_eq!((a["status"].as_str(), a["state_source"].as_str(), a["detail"].as_str()), (Some("idle"), Some(CLAUDE_SESSION_SOURCE), Some("額度用完")), "{a}");
}

#[test]
fn 不是從_session_檔讀出的_claude_列不帶來源_收件匣視窗照舊() {
    let mut inbox = Window::claude("T", Some("idle".into()), "", 0, NOW, None);
    assert_eq!(state_source_of(&inbox), None);
    inbox.mod_loaded = true;
    assert_eq!(state_source_of(&inbox), None);
    let d = dirs();
    let w = crate::inbox_mode::roster_windows("T", "claude", d.screen.as_path(), &d.status, |_| true, NOW, None, &Default::default());
    assert!(roster_body(&w, None, Value::Null)["agents"][0].get("state_source").is_none());
}

#[test]
fn 其他引擎不帶_claude_的來源_pi_有載入外掛也不帶() {
    let mut w = Window::claude("x", Some("busy".into()), "", 1, 0, None);
    assert_eq!(state_source_of(&w), Some(CLAUDE_SESSION_SOURCE));
    w.mod_loaded = true;
    assert_eq!(state_source_of(&w), Some(CLAUDE_PLUGIN_SOURCE));
    for (engine, source) in [("pi", "pi-registry"), ("acp", "acp-worker")] {
        w.engine = engine.into();
        assert_eq!(state_source_of(&w), Some(source), "{engine}");
    }
    for engine in ["agy", "asn", "Claude", ""] {
        w.engine = engine.into();
        assert_eq!(state_source_of(&w), None, "{engine}");
        assert!(roster_body(&[w.clone()], None, Value::Null)["agents"][0].get("state_source").is_none(), "{engine}");
    }
}

#[test]
fn 視窗停在自己打開的畫面_外掛說閒置_名單照樣說在等人() {
    let d = dirs();
    put(&d.status, "s1", json!({"sessionId":"s1","state":"idle","at":NOW - 1000}));
    let a = listed(&d, "waiting");
    assert_eq!((a["status"].as_str(), a["detail"].as_str()), (Some("waiting"), Some("開著一個畫面，關掉才會處理來信")), "{a}");
    assert_eq!(a["state_source"].as_str(), Some(CLAUDE_PLUGIN_SOURCE), "{a}");
    let a = listed(&d, "idle");
    assert_eq!((a["status"].as_str(), a["detail"].as_str()), (Some("idle"), None), "關掉就回閒置：{a}");
    for (state, status) in [("busy", "busy"), ("waiting_user", "waiting")] {
        put(&d.status, "s1", json!({"sessionId":"s1","state":state,"at":NOW - 1000}));
        let a = listed(&d, "waiting");
        assert_eq!(a["status"].as_str(), Some(status), "{a}");
        assert_ne!(a["detail"].as_str(), Some("開著一個畫面，關掉才會處理來信"), "{a}");
    }
}
