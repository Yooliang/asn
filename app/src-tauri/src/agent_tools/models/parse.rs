use super::ModelEntry;
use crate::vendor_adapter::{ModelRows, VendorAdapter};
use crate::vendor_agy::Agy;
use crate::vendor_codex::Codex;
use serde_json::Value;
use std::collections::BTreeMap;

pub const MAX_MODELS: usize = 300;
pub const REPORT_MAX_MODELS: usize = 50;
pub const REPORT_MAX_BYTES: usize = 24_000;
pub const REPORT_FLOOR_BYTES: usize = 3_000;
const NAME_MAX_CHARS: usize = 80;

use crate::model_id::valid_model_id;

pub fn is_format_char(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x180E
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB
        | 0x110BD | 0x110CD | 0x13430..=0x1343F | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

pub(crate) fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

fn clean_name(raw: &str, id: &str) -> String {
    let n: String = raw.chars().filter(|c| !c.is_control() && !is_format_char(*c)).collect::<String>().trim().chars().take(NAME_MAX_CHARS).collect();
    if n.is_empty() {
        id.to_string()
    } else {
        n
    }
}

pub(crate) fn push_unique(out: &mut Vec<ModelEntry>, id: &str, name: &str) -> bool {
    if out.len() >= MAX_MODELS {
        return false;
    }
    if valid_model_id(id) && !out.iter().any(|m| m.id == id) {
        out.push(ModelEntry { id: id.to_string(), name: clean_name(name, id) });
    }
    true
}

pub fn parse_agy(stdout: &str) -> Vec<ModelEntry> {
    collect(Agy.model_rows(strip_bom(stdout)).unwrap_or_default())
}

pub(crate) fn collect(rows: ModelRows) -> Vec<ModelEntry> {
    let mut out = Vec::new();
    rows.iter().all(|(id, name)| push_unique(&mut out, id, name));
    out
}

/// `pi --list-models` 的表格：代號寫成「提供者/型號」（不同提供者可能有同名型號），顯示名＝型號
pub fn parse_pi(text: &str) -> Vec<ModelEntry> {
    let mut out = Vec::new();
    for m in crate::launch::pi_models::parse_models(text) {
        if !push_unique(&mut out, &format!("{}/{}", m.provider, m.model), &m.model) {
            break;
        }
    }
    out
}

pub fn parse_codex(text: &str) -> Result<Vec<ModelEntry>, String> {
    Ok(collect(Codex.model_rows(text.trim().trim_start_matches('\u{feff}'))?))
}

const EFFORT_MAX_LEVELS: usize = 12;

fn effort_name(v: &Value) -> Option<&str> {
    v.as_str().filter(|e| (1..=16).contains(&e.len()) && e.bytes().all(|b| b.is_ascii_lowercase()))
}

pub fn codex_efforts(text: &str, listed: &[ModelEntry]) -> BTreeMap<String, Vec<String>> {
    let v: Value = serde_json::from_str(text.trim().trim_start_matches('\u{feff}')).unwrap_or(Value::Null);
    let mut out = BTreeMap::new();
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
        // 真實原始輸出約 262 KB，大半是每個型號的 base_instructions；用合成的同等大小資料驗解析不受大小影響
        let filler = "x".repeat(5_000);
        let rows: Vec<String> = (0..52).map(|i| format!(r#"{{"slug":"m-{i}","display_name":"M {i}","visibility":"list","priority":{i},"base_instructions":"{filler}"}}"#)).collect();
        let raw = format!(r#"{{"models":[{}]}}"#, rows.join(","));
        assert!(raw.len() > 255 * 1024 && raw.len() < super::super::run::STDOUT_CAP, "{}", raw.len());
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
        // BOM、priority 缺的排最後、代號不合法的丟掉、顯示名缺就用代號
        let t = "\u{feff}{\"models\":[{\"slug\":\"b\",\"visibility\":\"list\"},{\"slug\":\"-x\",\"visibility\":\"list\",\"priority\":0},{\"slug\":\"a\",\"visibility\":\"list\",\"priority\":1,\"display_name\":\"A\\u0007\"},{\"visibility\":\"list\"},{\"slug\":\"c\"}]}";
        let m = parse_codex(t).unwrap();
        assert_eq!(m, vec![ModelEntry { id: "a".into(), name: "A".into() }, ModelEntry { id: "b".into(), name: "b".into() }]);
    }

    #[test]
    fn agy_取代號與顯示名_略過空行說明與重複() {
        // 實機樣本（2026-11-26 在 w02 跑 `agy models` 的 stdout，27 行，與原始輸出逐位元組相同）
        let sample = include_str!("../../../tests/fixtures/agy-models/sample.txt");
        let m = parse_agy(sample);
        assert_eq!(m.len(), 27, "27 行都要列");
        assert_eq!(m[0], ModelEntry { id: "gemini-4-neon-high".into(), name: "Gemini 4 Neon (High)".into() });
        assert!(m.iter().any(|x| x.id == "gemini-pro-orchestrator" && x.name == "Orchestrator (Carbon)"));
        // R7：不用前綴過濾，CLI 自己列的 claude-*、gpt-oss-* 都要在
        assert!(m.iter().any(|x| x.id == "claude-opus-5-5-low") && m.iter().any(|x| x.id == "claude-sonnet-5-5-high"));
        assert_eq!(m[26], ModelEntry { id: "gpt-oss-120b-medium".into(), name: "GPT-OSS 120B (Medium)".into() });
        // 換成 CRLF 也一樣
        assert_eq!(parse_agy(&sample.replace('\n', "\r\n")), m);
        let out = "a-1\tName A\r\n\nb-2\tName B\ta-1\tdup\na-1\tdup\nno-tab-line\nbad id\tX\n-x\tY\nc-3\t\n";
        assert_eq!(parse_agy(out), vec![ModelEntry { id: "a-1".into(), name: "Name A".into() }, ModelEntry { id: "b-2".into(), name: "Name B".into() }, ModelEntry { id: "c-3".into(), name: "c-3".into() }]);
        assert!(parse_agy("Fetching available models...\n").is_empty());
    }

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
    fn 輸出開頭有_bom_三家解析器都照樣讀得到第一筆() {
        let agy = parse_agy("\u{feff}a-1\tName A\nb-2\tName B\n");
        assert_eq!(agy.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a-1", "b-2"], "agy 第一筆的代號不能帶著 BOM 被丟掉");
        // pi：BOM 後面直接是資料列（沒有標題行）也要讀到
        let pi = parse_pi("\u{feff}anthropic     claude-sonnet-5-5           1M       128K     yes       yes   \n");
        assert_eq!(pi.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["anthropic/claude-sonnet-5-5"]);
        // pi：BOM 在標題行前面也一樣
        let pi2 = parse_pi("\u{feff}provider      model                       context  max-out  thinking  images\nanthropic     m1           1M       128K     yes       yes   \n");
        assert_eq!(pi2.len(), 1);
        let codex = parse_codex("\u{feff}{\"models\":[{\"slug\":\"a\",\"visibility\":\"list\"}]}").unwrap();
        assert_eq!(codex.len(), 1);
    }

    #[test]
    fn 顯示名拿掉格式字元_雙向_零寬_bom_軟連字號() {
        let raw = "A\u{202e}B\u{200b}C\u{200f}D\u{2066}E\u{feff}F\u{00ad}G\u{2060}H\u{e0041}I";
        let m = parse_agy(&format!("x-1\t{raw}\n"));
        assert_eq!(m[0].name, "ABCDEFGHI");
        // 全是格式字元的顯示名＝空，改用代號
        assert_eq!(parse_agy("x-2\t\u{200b}\u{202e}\n")[0].name, "x-2");
        // 一般文字（含中日文、emoji）不受影響
        assert_eq!(parse_agy("x-3\t繁體 モデル 🚀\n")[0].name, "繁體 モデル 🚀");
        assert!(is_format_char('\u{200d}') && !is_format_char('a') && !is_format_char('中'));
    }

    #[test]
    fn 筆數有上限() {
        let big: String = (0..500).map(|i| format!("m{i}\tN{i}\n")).collect();
        assert_eq!(parse_agy(&big).len(), MAX_MODELS);
    }
}
