use super::acp_client::AcpClient;
use super::BoxFut;
use crate::i18n::text;
use crate::model_id::valid_model_id;
use serde_json::{json, Map, Value};
use std::sync::Arc;

pub const EFFORTS_FILE: &str = "acp-effort-choices.json";

const THOUGHT_LEVEL: &str = "thought_level";
const EFFORT_ID: &str = "reasoning_effort";
const MODELS_TOLD: usize = 20;
const LOW_TO_HIGH: [&str; 9] = ["default", "off", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Effort {
    pub option: String,
    pub now: String,
    pub levels: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelLevels {
    pub model: String,
    pub levels: Vec<String>,
}

pub trait Thinking: Send + Sync {
    fn effort(&self) -> Option<Effort>;
    fn model_efforts(&self) -> Vec<ModelLevels>;
    fn set_effort(&self, level: String) -> BoxFut<'_, Result<(), String>>;
}

pub fn told(all: &[ModelLevels]) -> Value {
    Value::Object(all.iter().take(MODELS_TOLD).map(|m| (m.model.clone(), json!(m.levels))).collect::<Map<_, _>>())
}

pub fn no_effort() -> String {
    text("zh-Hant", "acp.effort_none", &[])
}

fn valid_level(v: &str) -> bool {
    (1..=16).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_lowercase())
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

pub(crate) fn levels_of(rows: &Value) -> Vec<String> {
    let flat = rows.as_array().into_iter().flatten().flat_map(|o| o.get("options").and_then(Value::as_array).cloned().unwrap_or_else(|| vec![o.clone()]));
    let mut levels: Vec<String> = flat.filter_map(|o| o.as_str().or_else(|| str_of(&o, "value")).filter(|v| valid_level(v)).map(String::from)).collect();
    levels.sort_by_key(|v| LOW_TO_HIGH.iter().position(|k| k == v).unwrap_or(LOW_TO_HIGH.len()));
    levels.dedup();
    levels
}

pub fn effort_of(options: &Value) -> Option<Effort> {
    let rows = options.as_array()?;
    let unnamed = |o: &&Value| str_of(o, "category").is_none() && str_of(o, "id") == Some(EFFORT_ID);
    let row = rows.iter().find(|o| str_of(o, "category") == Some(THOUGHT_LEVEL)).or_else(|| rows.iter().find(unnamed))?;
    let option = str_of(row, "id").filter(|id| !id.is_empty())?.to_string();
    let levels = levels_of(row.get("options")?);
    (!levels.is_empty()).then(|| Effort { option, now: str_of(row, "currentValue").unwrap_or_default().to_string(), levels })
}

pub fn model_efforts(resp: &Value) -> Option<Vec<ModelLevels>> {
    let models = resp.pointer("/models/availableModels")?.as_array()?;
    let of = |m: &Value| {
        let model = str_of(m, "modelId").filter(|id| !id.contains('/') && valid_model_id(id))?.to_string();
        let levels = levels_of(m.pointer("/_meta/reasoningEfforts")?);
        (!levels.is_empty()).then_some(ModelLevels { model, levels })
    };
    Some(models.iter().filter_map(of).collect())
}

impl Effort {
    pub fn unnamed() -> Effort {
        Effort { option: EFFORT_ID.into(), ..Effort::default() }
    }

    pub fn offer(&mut self, levels: &[String]) {
        self.levels = levels.to_vec();
        if !self.has(&self.now) {
            self.now.clear();
        }
    }

    pub fn has(&self, level: &str) -> bool {
        self.levels.iter().any(|id| id == level)
    }

    pub fn not_listed(&self, level: &str) -> String {
        text("zh-Hant", "acp.effort_unknown", &[("level", level), ("levels", &self.levels.join("、"))])
    }
}

pub async fn switch(client: &AcpClient, sid: &str, level: &str, log: &Arc<dyn Fn(String) + Send + Sync>) -> Result<(), String> {
    client.set_effort(sid, level).await.map_err(|e| {
        log(format!("thinking effort {level} refused: {}", e.message));
        text("zh-Hant", "acp.effort_refused", &[("level", level)])
    })?;
    let now = client.effort(sid).map(|e| e.now).unwrap_or_default();
    if now == level {
        return Ok(());
    }
    log(format!("thinking effort {level} sent, the agent says it is {now:?}"));
    Err(text("zh-Hant", "acp.effort_not_taken", &[]))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(e.not_listed("max"), "這個型號沒有「max」這一檔思考強度，可以選的是：low、high");
    }

    #[test]
    fn _6998_真的_grok_每個型號各有哪幾檔_由低到高_沒有檔位的不列() {
        let all = model_efforts(&real()["session_new"]).unwrap();
        let want = json!({ "grok-4.6": ["low", "medium", "high", "xhigh"], "grok-4.5": ["low", "medium", "high"], "loc-a": ["low", "high"] });
        assert_eq!(told(&all), want);
        assert_eq!(model_efforts(&json!({ "configOptions": [] })), None, "回應沒帶型號清單時，留著先前那份");
    }

    #[test]
    fn _6998_檔位分了組也讀得到_型號太多只帶前二十個_免得整份詳情送不出去() {
        let grouped = json!([{ "id": "x", "category": "thought_level", "options": [{ "name": "g", "options": [{ "value": "high" }, { "value": "low" }] }, { "value": "max" }] }]);
        assert_eq!(effort_of(&grouped).unwrap().levels, ["low", "high", "max"]);
        let many: Vec<ModelLevels> = (0..80).map(|i| ModelLevels { model: format!("{i:060}"), levels: LOW_TO_HIGH.map(String::from).to_vec() }).collect();
        let sent = told(&many);
        assert_eq!(sent.as_object().unwrap().len(), 20);
        assert!(sent.to_string().len() < 3000, "後台一份結果最多收 4096 位元組");
    }

    #[test]
    fn _6998_看它自己標的類別_不看叫什麼名字_沒標類別才認名字() {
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
        let row = |id: Value, options: Value| json!([{ "id": id, "category": "thought_level", "options": options }]);
        for bad in [json!(null), json!({}), json!([]), json!([{ "id": "x", "category": "thought_level" }]), row(json!("x"), json!([])), row(json!(null), json!([{ "value": "low" }])), row(json!("x"), json!([{ "value": "a b" }, { "value": 3 }]))] {
            assert_eq!(effort_of(&bad), None, "{bad}");
        }
    }
}
