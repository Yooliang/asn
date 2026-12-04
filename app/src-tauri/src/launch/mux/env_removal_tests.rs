use super::*;
use crate::env_table::EnvVars;
use std::collections::BTreeMap;

#[test]
fn 只移除原生主控台也不給的名字_其他照舊_不分大小寫() {
    let names: Vec<String> = ["claude_x", "NO_COLOR", "ASN_RELAY_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CLAUDE_CONFIG_DIR", "Path"].iter().map(|s| s.to_string()).collect();
    assert_eq!(wrapper_removals(&names, &BTreeMap::new()), ["claude_x", "NO_COLOR", "ASN_RELAY_KEY"]);
    let own: EnvVars = [("CLAUDE_X".to_string(), "v".to_string())].into();
    assert_eq!(wrapper_removals(&names, &own), ["NO_COLOR", "ASN_RELAY_KEY"], "窗格自己要給的不動");
}

#[test]
fn 提示照實寫_claude_不會收到_pi_還會收到_只有名字() {
    let t = secret_notice(&["CLAUDE_X".to_string()]).unwrap();
    assert!(t.contains("CLAUDE_X") && t.contains("Claude 夥伴不會收到") && t.contains("pi"), "{t}");
    assert_eq!(secret_notice(&["ANTHROPIC_API_KEY".to_string()]), None, "原生也會傳的不提示");
}
