use super::acp_client::AcpClient;
use super::acp_models::valid_model;
use crate::i18n::text;
use serde_json::{json, Map, Value};
use std::sync::Arc;

pub const EFFORTS_FILE: &str = "acp-effort-choices.json";

const THOUGHT_LEVEL: &str = "thought_level";
const EFFORT_ID: &str = "reasoning_effort";
const MODELS_TOLD: usize = 20;
const LANG: &str = "zh-Hant";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Effort {
    pub option: String,
    pub now: String,
    pub levels: Vec<String>,
}

const LOW_TO_HIGH: [&str; 8] = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

pub fn no_effort() -> String {
    text(LANG, "acp.effort_none", &[])
}

fn valid_level(v: &str) -> bool {
    (1..=16).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_lowercase())
}

fn levels_of(rows: &Value) -> Vec<String> {
    let told = rows.as_array().into_iter().flatten().filter_map(|o| o.get("value")?.as_str());
    let mut levels: Vec<String> = told.filter(|v| valid_level(v)).map(String::from).collect();
    levels.sort_by_key(|v| LOW_TO_HIGH.iter().position(|k| k == v).unwrap_or(LOW_TO_HIGH.len()));
    levels
}

pub fn effort_of(options: &Value) -> Option<Effort> {
    let read = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(String::from);
    let rows = options.as_array()?;
    let unnamed = |o: &&Value| read(o, "category").is_none() && read(o, "id").as_deref() == Some(EFFORT_ID);
    let row = rows.iter().find(|o| read(o, "category").as_deref() == Some(THOUGHT_LEVEL)).or_else(|| rows.iter().find(unnamed))?;
    let option = read(row, "id").filter(|id| !id.is_empty())?;
    let levels = levels_of(row.get("options")?);
    (!levels.is_empty()).then(|| Effort { option, now: read(row, "currentValue").unwrap_or_default(), levels })
}

pub fn level_name(level: &str) -> String {
    match level {
        "off" => text(LANG, "model.effort_off", &[]),
        "minimal" => text(LANG, "model.effort_minimal", &[]),
        "low" => text(LANG, "model.effort_low", &[]),
        "medium" => text(LANG, "model.effort_medium", &[]),
        "high" => text(LANG, "model.effort_high", &[]),
        "xhigh" => text(LANG, "model.effort_xhigh", &[]),
        "max" => text(LANG, "model.effort_max", &[]),
        other => other.to_string(),
    }
}

impl Effort {
    pub fn has(&self, level: &str) -> bool {
        self.levels.iter().any(|id| id == level)
    }

    pub fn not_listed(&self, level: &str) -> String {
        let list: Vec<String> = self.levels.iter().map(|l| level_name(l)).collect();
        text(LANG, "acp.effort_not_listed", &[("level", &level_name(level)), ("list", &list.join("、"))])
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Told {
    pub known: bool,
    pub current: Option<Effort>,
    pub by_model: Vec<(String, Vec<String>)>,
}

impl Told {
    pub fn opened(&mut self, r: &Value) {
        let models = r.pointer("/models/availableModels").and_then(Value::as_array).into_iter().flatten();
        let rows = models.filter_map(|m| Some((m.get("modelId")?.as_str()?.to_string(), levels_of(m.pointer("/_meta/reasoningEfforts")?))));
        self.by_model = rows.filter(|(id, levels)| valid_model(id) && !levels.is_empty()).take(MODELS_TOLD).collect();
        self.current = r.get("configOptions").and_then(effort_of);
        self.known = true;
    }

    pub fn heard(&mut self, holder: &Value) {
        if let Some(options) = holder.get("configOptions") {
            self.current = effort_of(options);
        }
    }

    pub fn told_in(&self, mut info: Value) -> Value {
        if self.known && info["protocol"] == "acp" {
            info["efforts_by_model"] = self.by_model.iter().map(|(id, levels)| (id.clone(), json!(levels))).collect::<Map<_, _>>().into();
            if let Some(e) = &self.current {
                info["efforts"] = json!(e.levels);
                info["effort"] = if e.has(&e.now) { json!(e.now) } else { Value::Null };
            }
        }
        info
    }
}

pub async fn switch(client: Option<Arc<AcpClient>>, sid: String, level: String, log: Arc<dyn Fn(String) + Send + Sync>) -> Result<(), String> {
    let client = client.filter(|_| !sid.is_empty()).ok_or_else(|| text(LANG, "acp.effort_no_talk", &[]))?;
    let option = client.effort(&sid).current.ok_or_else(no_effort)?.option;
    client.set_effort(&sid, &option, &level).await.map_err(|e| {
        log(format!("thinking effort {level} refused: {}", e.message));
        text(LANG, "acp.effort_refused", &[])
    })?;
    let now = client.effort(&sid).current.map(|e| e.now);
    if now.as_deref() == Some(level.as_str()) {
        return Ok(());
    }
    log(format!("asked for thinking effort {level}, the agent says it is on {now:?}"));
    Err(text(LANG, "acp.effort_stuck", &[]))
}

#[cfg(test)]
mod tests;
