use super::*;

fn takes_model(tool: &str) -> bool {
    tool == "agy"
}

pub(super) fn say_model(summary: &mut Value, id: &str, tool: &str) {
    if let Some(a) = summary["launch_model_vendors"].as_array_mut().filter(|_| takes_model(tool)) {
        a.push(json!(id.chars().filter(char::is_ascii_lowercase).collect::<String>()));
    }
}

pub(crate) fn term_model(env: &dyn LaunchEnv, tool: &str, model: Option<&str>) -> Result<Option<String>, String> {
    let Some(m) = model else { return Ok(None) };
    if !takes_model(tool) {
        return Err(MODEL_TERM.into());
    }
    if !crate::model_id::valid_model_id(m) {
        return Err(crate::launch::local::MODEL_BAD.into());
    }
    match env.agy_model_listed(m)? {
        true => Ok(Some(m.to_string())),
        false => Err(agy_not_listed(m)),
    }
}
