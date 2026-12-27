use serde_json::{json, Value};

const STATES: [&str; 3] = ["in", "out", "unknown"];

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
    fn _1917_自己的程式登入了沒_寫在那個開法上_沒說的不寫() {
        let mut profiles = json!([{ "id": "claude" }, { "id": "deepseek" }, { "id": "minimax" }]);
        put(&mut profiles, &[("deepseek".into(), "in"), ("minimax".into(), "maybe"), ("muse".into(), "out")]);
        assert_eq!(profiles, json!([{ "id": "claude" }, { "id": "deepseek", "login": "in" }, { "id": "minimax" }]));
        put(&mut profiles, &[("minimax".into(), "unknown"), ("claude".into(), "out")]);
        assert_eq!(profiles, json!([{ "id": "claude", "login": "out" }, { "id": "deepseek", "login": "in" }, { "id": "minimax", "login": "unknown" }]));
        let mut none = Value::Null;
        put(&mut none, &[("claude".into(), "in")]);
        assert_eq!(none, Value::Null);
    }
}
