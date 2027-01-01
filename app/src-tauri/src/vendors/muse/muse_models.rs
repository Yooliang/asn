use crate::agent_tools::models::parse::{push_unique, strip_bom};
use crate::agent_tools::models::ModelEntry;

fn muse_model_id(word: &str) -> bool {
    crate::model_id::valid_model_id(word) && !word.contains(['/', ':', '@', '+', '[']) && !word.ends_with('.') && word.bytes().any(|b| b.is_ascii_digit())
}

pub fn parse_muse(text: &str) -> Vec<ModelEntry> {
    let mut out = Vec::new();
    for line in strip_bom(text).lines().map(str::trim) {
        let mut words = line.split_whitespace();
        let Some(id) = words.next().filter(|w| muse_model_id(w)) else { continue };
        if words.next().is_some_and(|w| w != "(default)") {
            continue;
        }
        if !push_unique(&mut out, id, id) {
            break;
        }
    }
    out
}
