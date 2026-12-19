use super::Window;
use crate::presence_pace::States;

fn code_of(status: Option<&str>) -> Option<&'static str> {
    match status?.to_lowercase().as_str() {
        "busy" | "working" | "running" => Some("b"),
        "idle" => Some("i"),
        "waiting" => Some("w"),
        _ => None,
    }
}

pub fn presence_states(windows: &[Window], skip: &[String]) -> States {
    windows
        .iter()
        .filter_map(|w| {
            let id = w.partner_id.as_ref()?.to_string();
            let code = code_of(w.status.as_deref())?;
            (!skip.contains(&id)).then_some((id, code))
        })
        .collect()
}

#[cfg(test)]
#[path = "tests_presence_codes.rs"]
mod tests;
