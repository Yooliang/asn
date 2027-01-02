use super::{ModelSource, Reads, Remote};
use crate::agent_tools::models::{collect, utf8_vars, Code, Efforts, ModelEntry, Vendor, VendorModels};
use crate::vendor_adapter::VendorAdapter;
use crate::vendor_codex::Codex;
use serde_json::Value;
use std::ffi::OsString;

pub const SOURCE: ModelSource = ModelSource { vendor: Vendor::Codex, id: "codex", program: "codex", reads: Reads::Command { ask: || Codex.model_list(), env: env_from }, from_text, report_max: None, slow_to_ask: false, on: || true, remote: Remote::Arg(crate::launch::codex_open::desk::manage_on) };

fn env_from(vars: &[(OsString, OsString)]) -> Vec<(String, String)> {
    crate::bridge::engines::codex_child_env(&utf8_vars(vars))
}

fn from_text(text: &str) -> VendorModels {
    let list = match parse_codex(text) {
        Ok(list) if list.is_empty() => return VendorModels::error(Vendor::Codex, Code::ParseFailed, "the JSON lists no model that can be picked"),
        Ok(list) => list,
        Err(e) => return VendorModels::error(Vendor::Codex, Code::ParseFailed, e),
    };
    let efforts = codex_efforts(text, &list);
    VendorModels { partial: true, efforts, ..VendorModels::from_list(Vendor::Codex, list) }
}

fn parse_codex(text: &str) -> Result<Vec<ModelEntry>, String> {
    Ok(collect(Codex.model_rows(text.trim().trim_start_matches('\u{feff}'))?))
}

const EFFORT_MAX_LEVELS: usize = 12;

fn effort_name(v: &Value) -> Option<&str> {
    v.as_str().filter(|e| (1..=16).contains(&e.len()) && e.bytes().all(|b| b.is_ascii_lowercase()))
}

fn codex_efforts(text: &str, listed: &[ModelEntry]) -> Efforts {
    let v: Value = serde_json::from_str(text.trim().trim_start_matches('\u{feff}')).unwrap_or(Value::Null);
    let mut out = Efforts::new();
    for m in v.get("models").and_then(Value::as_array).into_iter().flatten() {
        let Some(slug) = m.get("slug").and_then(Value::as_str).map(str::trim).filter(|s| listed.iter().any(|l| l.id == *s)) else { continue };
        let mut levels: Vec<String> = vec![];
        for e in m.get("supported_reasoning_levels").and_then(Value::as_array).into_iter().flatten().filter_map(|l| effort_name(l.get("effort")?)) {
            if levels.len() < EFFORT_MAX_LEVELS && !levels.iter().any(|l| l == e) {
                levels.push(e.to_string());
            }
        }
        if !levels.is_empty() {
            out.entry(slug.to_string()).or_insert(levels);
        }
    }
    out
}

#[cfg(test)]
#[path = "codex_efforts_tests.rs"]
mod efforts_tests;
#[cfg(test)]
mod tests {
    use super::*;

    const CODEX_REAL: &str = include_str!("../../../tests/fixtures/codex-models/debug-models.json");

    #[test]
    fn codex_真實輸出_只列_list_的_hide_的不列_依_priority() {
        let m = parse_codex(CODEX_REAL).unwrap();
        let ids: Vec<&str> = m.iter().map(|x| x.id.as_str()).collect();
        assert_eq!(ids, ["gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-luna"]);
        assert_eq!(m[0].name, "GPT-6-Luna");
        assert!(!ids.contains(&"gpt-reserve") && !ids.contains(&"codex-auto-review"));
    }

    #[test]
    fn codex_兩百多_kb_的原始輸出照樣解析得出來() {
        let filler = "x".repeat(5_000);
        let rows: Vec<String> = (0..52).map(|i| format!(r#"{{"slug":"m-{i}","display_name":"M {i}","visibility":"list","priority":{i},"base_instructions":"{filler}"}}"#)).collect();
        let raw = format!(r#"{{"models":[{}]}}"#, rows.join(","));
        assert!(raw.len() > 255 * 1024 && raw.len() < crate::agent_tools::models::run::STDOUT_CAP, "{}", raw.len());
        let m = parse_codex(&raw).unwrap();
        assert_eq!(m.len(), 52);
        assert_eq!(m[51].id, "m-51");
    }

    #[test]
    fn codex_壞輸出回原因_不丟例外() {
        assert!(parse_codex("").is_err());
        assert!(parse_codex("not json").unwrap_err().contains("JSON"));
        assert!(parse_codex("{}").unwrap_err().contains("models"));
        assert!(parse_codex(r#"{"models":[]}"#).unwrap().is_empty());
        let t = "\u{feff}{\"models\":[{\"slug\":\"b\",\"visibility\":\"list\"},{\"slug\":\"-x\",\"visibility\":\"list\",\"priority\":0},{\"slug\":\"a\",\"visibility\":\"list\",\"priority\":1,\"display_name\":\"A\\u0007\"},{\"visibility\":\"list\"},{\"slug\":\"c\"}]}";
        let m = parse_codex(t).unwrap();
        assert_eq!(m, vec![ModelEntry { id: "a".into(), name: "A".into() }, ModelEntry { id: "b".into(), name: "b".into() }]);
    }

    #[test]
    fn 輸出開頭有_bom_照樣讀得到第一筆() {
        let codex = parse_codex("\u{feff}{\"models\":[{\"slug\":\"a\",\"visibility\":\"list\"}]}").unwrap();
        assert_eq!(codex.len(), 1);
    }
}
