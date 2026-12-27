use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub struct ModelOption {
    pub id: String,
    pub models: Vec<String>,
    pub current: Option<String>,
}

pub fn read(r: &Value) -> Option<ModelOption> {
    let options = r.get("configOptions")?.as_array()?;
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let found = options.iter().find(|o| text(o, "category") == "model").or_else(|| options.iter().find(|o| text(o, "category").is_empty() && text(o, "id") == "model"))?;
    let id = text(found, "id");
    if id.is_empty() {
        return None;
    }
    let mut models: Vec<String> = Vec::new();
    for entry in found.get("options").and_then(Value::as_array).into_iter().flatten() {
        let group = entry.get("options").and_then(Value::as_array);
        for one in group.map(|g| g.iter().collect::<Vec<_>>()).unwrap_or_else(|| vec![entry]) {
            let value = text(one, "value");
            if super::acp_models::valid_model(&value) && !models.contains(&value) {
                models.push(value);
            }
        }
    }
    Some(ModelOption { id, models, current: Some(text(found, "currentValue")).filter(|c| !c.is_empty()) })
}

#[cfg(test)]
mod tests;
