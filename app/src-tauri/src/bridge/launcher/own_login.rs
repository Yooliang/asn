use crate::launch::profiles::OWN_PROGRAMS;
use serde_json::{json, Value};

const STATES: [&str; 3] = ["in", "out", "unknown"];

pub(super) fn is_own(profile: &str) -> bool {
    OWN_PROGRAMS.iter().any(|(id, ..)| *id == profile)
}

fn told(tool: &str) -> &'static str {
    match tool {
        "mcode" => crate::agent_tools::mcode_login_told(),
        "muse" if crate::launch::profiles::muse_code_wanted() => crate::agent_tools::muse_login_told(),
        _ => "unknown",
    }
}

pub(super) fn of_this_computer() -> Vec<(String, &'static str)> {
    OWN_PROGRAMS.iter().map(|(profile, _, tool, _)| (profile.to_string(), told(tool))).collect()
}

pub(super) fn put(profiles: &mut Value, logins: &[(String, &'static str)]) {
    for p in profiles.as_array_mut().into_iter().flatten() {
        let told = logins.iter().find(|(id, state)| p["id"] == id.as_str() && STATES.contains(state));
        if let Some((_, state)) = told {
            p["login"] = json!(state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _1918_每一家自己的程式都回報登入狀態_沒有查法的照實說查不到() {
        assert_eq!(of_this_computer().iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["minimax", "muse"]);
        assert_eq!(told("沒有查法"), "unknown");
    }

    #[test]
    fn _1918_自己的程式登入了沒_寫在那個開法上_沒說的不寫() {
        let mut profiles = json!([{ "id": "claude" }, { "id": "grok" }, { "id": "minimax" }]);
        put(&mut profiles, &[("grok".into(), "in"), ("minimax".into(), "maybe"), ("muse".into(), "out")]);
        assert_eq!(profiles, json!([{ "id": "claude" }, { "id": "grok", "login": "in" }, { "id": "minimax" }]));
        put(&mut profiles, &[("minimax".into(), "unknown"), ("claude".into(), "out")]);
        assert_eq!(profiles, json!([{ "id": "claude", "login": "out" }, { "id": "grok", "login": "in" }, { "id": "minimax", "login": "unknown" }]));
        let mut none = Value::Null;
        put(&mut none, &[("claude".into(), "in")]);
        assert_eq!(none, Value::Null);
    }
}
