use crate::vendor_adapter::{ModelList, ModelRows, VendorAdapter};
use serde_json::Value;

pub struct Codex;

impl VendorAdapter for Codex {
    #[cfg(test)]
    fn id(&self) -> &'static str {
        "codex"
    }

    fn label(&self) -> &'static str {
        "Codex"
    }

    fn program(&self) -> &'static str {
        "codex"
    }

    fn launch_key(&self) -> &'static str {
        "codex"
    }

    fn in_asn_terminal(&self) -> bool {
        false
    }

    fn remote_background(&self) -> bool {
        false
    }

    fn model_list(&self) -> ModelList {
        ModelList { args: &["debug", "models"], with_stderr: false }
    }

    fn model_rows(&self, listed: &str) -> Result<ModelRows, String> {
        let v: Value = serde_json::from_str(listed).map_err(|e| format!("the output is not valid JSON: {e}"))?;
        let all = v.get("models").and_then(Value::as_array).ok_or_else(|| "the output has no models array".to_string())?;
        let text = |m: &Value, key: &str| m.get(key).and_then(Value::as_str).map(str::to_string);
        let mut shown: Vec<&Value> = all.iter().filter(|m| text(m, "visibility").as_deref() == Some("list")).collect();
        shown.sort_by_key(|m| m.get("priority").and_then(Value::as_i64).unwrap_or(i64::MAX));
        Ok(shown.into_iter().filter_map(|m| Some((text(m, "slug")?.trim().to_string(), text(m, "display_name").unwrap_or_default()))).collect())
    }
}
