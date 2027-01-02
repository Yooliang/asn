use super::{ModelSource, Reads, Remote};
use crate::agent_tools::models::{clean_env_from, collect, strip_bom, ModelEntry, Vendor, VendorModels};
use crate::vendor_adapter::VendorAdapter;
use crate::vendor_agy::Agy;

pub const SOURCE: ModelSource = ModelSource {
    vendor: Vendor::Gemini,
    id: "gemini",
    program: "agy",
    reads: Reads::Command { ask: || Agy.model_list(), env: clean_env_from },
    from_text: |text| VendorModels::from_rows(Vendor::Gemini, text, parse_agy(text)),
    report_max: None,
    slow_to_ask: false,
    on: || true,
    remote: Remote::Listed { profile: "gemini", label: "agy" },
};

fn parse_agy(stdout: &str) -> Vec<ModelEntry> {
    collect(Agy.model_rows(strip_bom(stdout)).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agy_取代號與顯示名_略過空行說明與重複() {
        let sample = include_str!("../../../tests/fixtures/agy-models/sample.txt");
        let m = parse_agy(sample);
        assert_eq!(m.len(), 27, "27 行都要列");
        assert_eq!(m[0], ModelEntry { id: "gemini-4-neon-high".into(), name: "Gemini 4 Neon (High)".into() });
        assert!(m.contains(&ModelEntry { id: "gemini-pro-orchestrator".into(), name: "Orchestrator (Carbon)".into() }));
        assert!(m.iter().any(|x| x.id == "claude-opus-5-5-low") && m.iter().any(|x| x.id == "claude-sonnet-5-5-high"));
        assert_eq!(m[26], ModelEntry { id: "gpt-oss-120b-medium".into(), name: "GPT-OSS 120B (Medium)".into() });
        assert_eq!(parse_agy(&sample.replace('\n', "\r\n")), m);
        let out = "a-1\tName A\r\n\nb-2\tName B\ta-1\tdup\na-1\tdup\nno-tab-line\nbad id\tX\n-x\tY\nc-3\t\n";
        assert_eq!(parse_agy(out), vec![ModelEntry { id: "a-1".into(), name: "Name A".into() }, ModelEntry { id: "b-2".into(), name: "Name B".into() }, ModelEntry { id: "c-3".into(), name: "c-3".into() }]);
        assert!(parse_agy("Fetching available models...\n").is_empty());
    }

    #[test]
    fn 輸出開頭有_bom_照樣讀得到第一筆() {
        let agy = parse_agy("\u{feff}a-1\tName A\nb-2\tName B\n");
        assert_eq!(agy.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a-1", "b-2"], "agy 第一筆的代號不能帶著 BOM 被丟掉");
    }
}
