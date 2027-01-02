use crate::agent_tools::models::sources::{ModelSource, Reads, Remote};
use crate::agent_tools::models::{os_vars, push_unique, run_blocking, spawn_for, whole_env_from, ModelEntry, RunFail, Vendor, VendorModels, PI_REPORT_MAX_MODELS, PROBE_TIMEOUT};
use crate::vendor_adapter::ModelList;

pub const SOURCE: ModelSource = ModelSource {
    vendor: Vendor::Pi,
    id: "pi",
    program: "pi",
    reads: Reads::Command { ask: model_list, env: whole_env_from },
    from_text: |text| VendorModels::from_rows(Vendor::Pi, text, parse_pi(text)),
    report_max: Some(PI_REPORT_MAX_MODELS),
    slow_to_ask: false,
    on: || true,
    remote: Remote::No,
};

fn model_list() -> ModelList {
    ModelList { args: &["--list-models"], with_stderr: true }
}

pub fn list_text_blocking() -> Result<String, RunFail> {
    let ask = model_list();
    let spec = spawn_for(Vendor::Pi, ask.args, whole_env_from(&os_vars()), ask.with_stderr).ok_or_else(|| RunFail::Spawn("no pi on this computer".into()))?;
    run_blocking(spec, PROBE_TIMEOUT)
}

fn parse_pi(text: &str) -> Vec<ModelEntry> {
    let mut out = Vec::new();
    for m in crate::launch::pi_models::parse_models(text) {
        if !push_unique(&mut out, &format!("{}/{}", m.provider, m.model), &m.model) {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pi_表格_代號帶提供者_不同提供者的同名型號不衝突() {
        let t = "provider      model                       context  max-out  thinking  images\n\
aegis         aegis                       131.1K   8.2K     no        no    \n\
anthropic     claude-sonnet-5-5           1M       128K     yes       yes   \n\
aegis         claude-sonnet-5-5           1M       128K     yes       yes   \n";
        let m = parse_pi(t);
        let ids: Vec<&str> = m.iter().map(|x| x.id.as_str()).collect();
        assert_eq!(ids, ["aegis/aegis", "anthropic/claude-sonnet-5-5", "aegis/claude-sonnet-5-5"]);
        assert_eq!(m[1].name, "claude-sonnet-5-5");
        assert!(parse_pi("").is_empty() && parse_pi("No models matching \"x\"").is_empty());
    }

    #[test]
    fn pi_輸出開頭有_bom_照樣讀得到第一筆() {
        let pi = parse_pi("\u{feff}anthropic     claude-sonnet-5-5           1M       128K     yes       yes   \n");
        assert_eq!(pi.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["anthropic/claude-sonnet-5-5"]);
        let pi2 = parse_pi("\u{feff}provider      model                       context  max-out  thinking  images\nanthropic     m1           1M       128K     yes       yes   \n");
        assert_eq!(pi2.len(), 1);
    }
}
