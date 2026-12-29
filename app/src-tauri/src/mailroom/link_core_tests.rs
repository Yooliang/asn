use super::link_core::{version_note, LinkConfig, LinkCore, LINK_CLOSE_VERSION};
use serde_json::{json, Value};

#[test]
fn link_core_6202_vectors() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/link-core.json")).expect("vectors parse");
    let defaults = LinkConfig::default();
    assert_eq!(vectors["defaults"]["timeoutMs"].as_i64(), Some(defaults.timeout_ms));
    assert_eq!(vectors["defaults"]["pingMs"].as_i64(), Some(defaults.ping_ms));
    assert_eq!(vectors["defaults"]["pingMisses"].as_i64(), Some(defaults.ping_misses));
    assert_eq!(vectors["defaults"]["connectFails"].as_i64(), Some(defaults.connect_fails));
    assert_eq!(vectors["defaults"]["backoffMs"].as_i64(), Some(defaults.backoff_ms));
    assert_eq!(vectors["defaults"]["backoffMaxMs"].as_i64(), Some(defaults.backoff_max_ms));
    assert_eq!(vectors["defaults"]["replacedMs"].as_i64(), Some(defaults.replaced_ms));
    assert_eq!(vectors["defaults"]["versionMs"].as_i64(), Some(defaults.version_ms));
    for case in vectors["cases"].as_array().expect("cases") {
        let mut core = LinkCore::new(LinkConfig::from_json(&case["config"]));
        if let Some(hello) = case["config"].get("hello") {
            core = core.with_hello(hello["kind"].as_str().expect("kind"), hello["ver"].as_str().expect("ver")).with_news(hello["news"].as_i64().unwrap_or(0));
        }
        for (i, event) in case["events"].as_array().expect("events").iter().enumerate() {
            assert_eq!(Value::Array(core.handle(event)), case["expect"][i], "{} step {}", case["name"], i + 1);
        }
        assert_eq!(core.snapshot(), case["final"], "{}", case["name"]);
    }
}

#[test]
fn link_core_6211_heartbeat_bytes_match_auto_response() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/link-core.json")).expect("vectors parse");
    let ping = vectors["heartbeat"]["ping"].as_str().expect("ping text");
    let pong: Value = serde_json::from_str(vectors["heartbeat"]["pong"].as_str().expect("pong text")).expect("pong json");
    let mut core = LinkCore::new(LinkConfig::default());
    core.handle(&json!({"t": "start", "now": 0}));
    core.handle(&json!({"t": "opened", "now": 0}));
    for round in 1..=5 {
        let out = core.handle(&json!({"t": "tick", "now": round * 30000}));
        assert_eq!(out.len(), 1, "round {round}");
        assert_eq!(out[0]["frame"].to_string(), ping, "round {round}");
        assert!(core.handle(&json!({"t": "frame", "now": round * 30000 + 1, "frame": pong})).is_empty());
        assert_eq!(core.snapshot()["misses"], 0);
        assert_eq!(core.state(), "connected");
    }
}

#[test]
fn link_core_6219_version_words_and_close_code_match_shared_vectors() {
    let vectors: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/link-core.json")).expect("vectors parse");
    assert_eq!(vectors["hello"]["closeVersion"].as_i64(), Some(LINK_CLOSE_VERSION));
    let notes = vectors["versionNotes"].as_object().expect("notes");
    assert_eq!(notes.len(), 3);
    for (why, note) in notes {
        assert_eq!(note, version_note(why), "{why}");
    }
}
