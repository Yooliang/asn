use super::{resolve_codex, CodexBin};
use std::path::PathBuf;

pub fn codex_here(env: &[(String, String)]) -> Option<CodexBin> {
    codex_or_detected(resolve_codex(env), || crate::agent_tools::resolve_binary("codex"), cfg!(windows), || std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".into()))
}

fn codex_or_detected(named: CodexBin, detect: impl FnOnce() -> Option<PathBuf>, windows: bool, comspec: impl FnOnce() -> String) -> Option<CodexBin> {
    if named != (CodexBin { command: "codex".into(), pre: vec![] }) {
        return Some(named);
    }
    let path = detect()?.to_string_lossy().into_owned();
    let low = path.to_lowercase();
    if windows && (low.ends_with(".cmd") || low.ends_with(".bat")) {
        return Some(CodexBin { command: comspec(), pre: vec!["/c".into(), path] });
    }
    Some(CodexBin { command: path, pre: vec![] })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t7004_path_上沒有_codex_時用偵測到的那一份_收信引擎與開窗同一個出口() {
        let bare = || resolve_codex(&[("PATH".to_string(), String::new())]);
        let asn = r"C:\Users\a\AppData\Local\ASN\tools\codex\0.167.0\bin\codex.exe";
        let pick = |named: CodexBin, found: Option<&str>, windows: bool| codex_or_detected(named, || found.map(PathBuf::from), windows, || "cmd.exe".into());
        assert_eq!(pick(bare(), Some(asn), true), Some(CodexBin { command: asn.into(), pre: vec![] }));
        assert_eq!(pick(bare(), Some(r"C:\npm\codex.CMD"), true), Some(CodexBin { command: "cmd.exe".into(), pre: vec!["/c".into(), r"C:\npm\codex.CMD".into()] }));
        assert_eq!(pick(bare(), Some("/usr/bin/codex"), false), Some(CodexBin { command: "/usr/bin/codex".into(), pre: vec![] }));
        assert_eq!(pick(bare(), None, true), None);
        let named = CodexBin { command: "node".into(), pre: vec!["codex.js".into()] };
        assert_eq!(codex_or_detected(named.clone(), || panic!("指定了就不再偵測"), true, || panic!()), Some(named));
        let prod = crate::settings::src_scan::prod_source(include_str!("../../bridge/engines/codex.rs"));
        assert!(prod.contains("Box::new(move || codex_here(&env))"), "收信引擎要用偵測到的那一份");
        assert!(crate::settings::src_scan::prod_source(include_str!("../../launch/codex_open.rs")).contains("codex_here(env)"), "開窗要走同一個出口");
    }
}
