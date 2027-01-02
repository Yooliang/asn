use super::{ask_installed, Door, Newest, PLAIN};
use crate::agent_tools::status::{Login, UNKNOWN};
use serde_json::Value;

pub const DOOR: Door = Door { program: "pi", package_managed: true, newest: Some(Newest::Npm), login, ..PLAIN };

fn login(force: bool) -> Login {
    ask_installed("pi", |_| login_view(&crate::launch::pi_models::providers_real(force)))
}

fn login_view(providers: &Value) -> Login {
    let states: Vec<&str> = providers.as_array().map(|a| a.iter().filter_map(|r| r["state"].as_str()).collect()).unwrap_or_default();
    let ready = states.iter().filter(|s| **s == "ready").count() as u32;
    if ready > 0 {
        ("in", ready)
    } else if states.iter().any(|s| matches!(*s, "not_ready" | "missing")) {
        ("out", 0)
    } else {
        UNKNOWN
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 登入狀態對照() {
        let p = |a: &[&str]| json!(a.iter().map(|s| json!({ "provider": "p", "state": s })).collect::<Vec<_>>());
        assert_eq!(login_view(&p(&["ready", "not_ready", "ready", "missing"])), ("in", 2));
        assert_eq!(login_view(&p(&["not_ready", "missing"])), ("out", 0));
        assert_eq!(login_view(&p(&["unknown", "unknown"])), ("unknown", 0));
        assert_eq!(login_view(&json!([])), ("unknown", 0));
        assert_eq!(login_view(&json!("garbage")), ("unknown", 0));
    }
}
