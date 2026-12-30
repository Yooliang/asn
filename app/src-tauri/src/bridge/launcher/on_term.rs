use super::*;

fn takes_model(tool: &str) -> bool {
    vendor_adapter::for_asn_terminal(tool).is_some_and(|v| v.terminal_model_flag().is_some())
}

pub(super) fn say_model(summary: &mut Value, v: &dyn vendor_adapter::VendorAdapter) {
    if let Some(a) = summary["launch_model_vendors"].as_array_mut().filter(|_| takes_model(v.program())) {
        a.push(json!(vendor_adapter::asn_terminal_id(v).chars().filter(char::is_ascii_lowercase).collect::<String>()));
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
