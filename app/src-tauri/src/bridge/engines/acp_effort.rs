use serde_json::Value;

pub const EFFORT_OPTION: &str = "reasoning_effort";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Effort {
    pub now: String,
    pub levels: Vec<(String, String)>,
}

pub fn effort_of(options: &Value) -> Option<Effort> {
    let row = options.as_array()?.iter().find(|o| o.get("id").and_then(Value::as_str) == Some(EFFORT_OPTION))?;
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(String::from);
    let levels: Vec<(String, String)> = row
        .get("options")?
        .as_array()?
        .iter()
        .filter_map(|o| {
            let id = text(o, "value").filter(|v| super::acp_models::valid_model(v))?;
            let name = text(o, "name").filter(|n| !n.trim().is_empty()).unwrap_or_else(|| id.clone());
            Some((id, name))
        })
        .collect();
    (!levels.is_empty()).then(|| Effort { now: text(row, "currentValue").unwrap_or_default(), levels })
}

impl Effort {
    pub fn has(&self, level: &str) -> bool {
        self.levels.iter().any(|(id, _)| id == level)
    }

    pub fn not_listed(&self, level: &str) -> String {
        format!("目前的型號沒有「{level}」這一檔思考強度。可選：{}", self.levels.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>().join("、"))
    }
}

pub const NO_EFFORT: &str = "目前的型號不能調思考強度";

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn real() -> Value {
        serde_json::from_str(include_str!("../../../tests/fixtures/grok-acp/effort.json")).unwrap()
    }

    #[test]
    fn _6998_真的_grok_開場回應_讀得出檔位與目前的值() {
        let r = real();
        let e = effort_of(&r["session_new"]["configOptions"]).unwrap();
        assert_eq!(e, Effort { now: "high".into(), levels: vec![("low".into(), "Low".into()), ("high".into(), "High".into())] });
        assert_eq!(effort_of(&r["set_low"]["configOptions"]).unwrap().now, "low");
        assert!(e.has("low") && !e.has("max"));
        assert!(e.not_listed("max").ends_with("可選：low、high"));
    }

    #[test]
    fn _6998_沒有思考強度這一項_或內容不對_就是沒有() {
        let r = real();
        let only_model: Vec<Value> = r["session_new"]["configOptions"].as_array().unwrap().iter().filter(|o| o["id"] == "model").cloned().collect();
        assert_eq!(effort_of(&json!(only_model)), None);
        for bad in [json!(null), json!({}), json!([]), json!([{ "id": "reasoning_effort" }]), json!([{ "id": "reasoning_effort", "options": [] }]), json!([{ "id": "reasoning_effort", "options": [{ "value": "a b" }, { "value": 3 }] }])] {
            assert_eq!(effort_of(&bad), None, "{bad}");
        }
    }
}
