use super::link_core::{LinkConfig, LinkCore};
use serde_json::Value;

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
    for case in vectors["cases"].as_array().expect("cases") {
        let mut core = LinkCore::new(LinkConfig::from_json(&case["config"]));
        for (i, event) in case["events"].as_array().expect("events").iter().enumerate() {
            assert_eq!(Value::Array(core.handle(event)), case["expect"][i], "{} step {}", case["name"], i + 1);
        }
        assert_eq!(core.snapshot(), case["final"], "{}", case["name"]);
    }
}
