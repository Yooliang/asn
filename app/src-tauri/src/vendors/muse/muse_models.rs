use crate::agent_tools::models::sources::{ModelSource, Reads};
use crate::agent_tools::models::{clean_env_from, push_unique, strip_bom, ModelEntry, Vendor, VendorModels};
use crate::vendor_adapter::ModelList;

pub const SOURCE: ModelSource = ModelSource {
    vendor: Vendor::Muse,
    id: "muse",
    program: "muse",
    reads: Reads::Command { ask: || ModelList { args: &["exec", "--list-models"], with_stderr: false }, env: clean_env_from },
    from_text: |text| VendorModels::from_rows(Vendor::Muse, text, parse_muse(text)),
    report_max: None,
    slow_to_ask: false,
};

fn muse_model_id(word: &str) -> bool {
    crate::model_id::valid_model_id(word) && !word.contains(['/', ':', '@', '+', '[']) && !word.ends_with('.') && word.bytes().any(|b| b.is_ascii_digit())
}

fn parse_muse(text: &str) -> Vec<ModelEntry> {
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
