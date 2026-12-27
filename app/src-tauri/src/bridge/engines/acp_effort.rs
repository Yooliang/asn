use super::acp_client::AcpClient;
use serde_json::Value;
use std::sync::Arc;

const THOUGHT_LEVEL: &str = "thought_level";
const EFFORT_ID: &str = "reasoning_effort";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Effort {
    pub option: String,
    pub now: String,
    pub levels: Vec<String>,
}

const LOW_TO_HIGH: [&str; 8] = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

fn valid_level(v: &str) -> bool {
    (1..=16).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_lowercase())
}

pub fn effort_of(options: &Value) -> Option<Effort> {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(String::from);
    let rows = options.as_array()?;
    let unnamed = |o: &&Value| text(o, "category").is_none() && text(o, "id").as_deref() == Some(EFFORT_ID);
    let row = rows.iter().find(|o| text(o, "category").as_deref() == Some(THOUGHT_LEVEL)).or_else(|| rows.iter().find(unnamed))?;
    let option = text(row, "id").filter(|id| !id.is_empty())?;
    let mut levels: Vec<String> = row.get("options")?.as_array()?.iter().filter_map(|o| text(o, "value").filter(|v| valid_level(v))).collect();
    levels.sort_by_key(|v| LOW_TO_HIGH.iter().position(|k| k == v).unwrap_or(LOW_TO_HIGH.len()));
    (!levels.is_empty()).then(|| Effort { option, now: text(row, "currentValue").unwrap_or_default(), levels })
}

impl Effort {
    pub fn has(&self, level: &str) -> bool {
        self.levels.iter().any(|id| id == level)
    }

    pub fn not_listed(&self, level: &str) -> String {
        format!("目前的型號沒有「{level}」這一檔思考強度。可選：{}", self.levels.join("、"))
    }
}

pub fn ready(client: Option<Arc<AcpClient>>, sid: String) -> Result<(Arc<AcpClient>, String), String> {
    let client = client.ok_or("工作者沒有在跑")?;
    if sid.is_empty() {
        return Err("工作者還沒有對話，稍後再試".into());
    }
    Ok((client, sid))
}

pub async fn switch(client: Option<Arc<AcpClient>>, sid: String, level: String, log: Arc<dyn Fn(String) + Send + Sync>) -> Result<(), String> {
    let (client, sid) = ready(client, sid)?;
    client.set_effort(&sid, &level).await.map_err(|e| {
        log(format!("調思考強度 {level} 被拒絕：{}", e.message));
        "工作者拒絕調整思考強度".to_string()
    })?;
    match client.effort(&sid) {
        Some(e) if e.now == level => Ok(()),
        other => {
            log(format!("調思考強度 {level} 之後，工作者說目前是 {}", other.map(|e| e.now).unwrap_or_else(|| "沒有這一項".into())));
            Err("思考強度沒有換成，請再試一次".into())
        }
    }
}

pub const EFFORTS_FILE: &str = "acp-effort-choices.json";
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
        assert_eq!(e, Effort { option: "reasoning_effort".into(), now: "high".into(), levels: vec!["low".into(), "high".into()] });
        assert_eq!(effort_of(&r["set_low"]["configOptions"]).unwrap().now, "low");
        assert!(e.has("low") && !e.has("max"));
        assert!(e.not_listed("max").ends_with("可選：low、high"));
    }

    #[test]
    fn _6998_真的_grok_由高到低列_交出去的由低到高() {
        let told = &real()["session_new"]["models"]["availableModels"][0]["_meta"]["reasoningEfforts"];
        assert_eq!(told[0]["value"], "xhigh");
        let e = effort_of(&json!([{ "id": "reasoning_effort", "category": "thought_level", "currentValue": "high", "options": told }])).unwrap();
        assert_eq!(e.levels, ["low", "medium", "high", "xhigh"]);
    }

    #[test]
    fn _1917_看它自己標的類別_不看叫什麼名字_沒標類別才認名字() {
        let row = |id: &str, category: Value| json!([{ "id": "model", "category": "model", "options": [{ "value": "high" }] }, { "id": id, "category": category, "currentValue": "high", "options": [{ "value": "high" }, { "value": "low" }] }]);
        let e = effort_of(&row("thinking", json!("thought_level"))).unwrap();
        assert_eq!((e.option.as_str(), e.levels), ("thinking", vec!["low".to_string(), "high".to_string()]));
        assert_eq!(effort_of(&row("reasoning_effort", json!(null))).unwrap().option, "reasoning_effort");
        assert_eq!(effort_of(&row("thinking", json!(null))), None);
        assert_eq!(effort_of(&row("reasoning_effort", json!("other"))), None, "標了別的類別就不是");
    }

    #[test]
    fn _6998_沒有思考強度這一項_或內容不對_就是沒有() {
        let r = real();
        let only_model: Vec<Value> = r["session_new"]["configOptions"].as_array().unwrap().iter().filter(|o| o["id"] == "model").cloned().collect();
        assert_eq!(effort_of(&json!(only_model)), None);
        for bad in [json!(null), json!({}), json!([]), json!([{ "id": "x", "category": "thought_level" }]), json!([{ "id": "x", "category": "thought_level", "options": [] }]), json!([{ "category": "thought_level", "options": [{ "value": "low" }] }]), json!([{ "id": "x", "category": "model", "options": [{ "value": "low" }] }]), json!([{ "id": "x", "category": "thought_level", "options": [{ "value": "a b" }, { "value": 3 }] }])] {
            assert_eq!(effort_of(&bad), None, "{bad}");
        }
    }
}
