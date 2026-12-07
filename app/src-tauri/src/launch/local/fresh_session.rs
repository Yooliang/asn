//! 遠端開新夥伴時預先指定新對話編號（#2903）：命令列恰好帶一個 `--session-id <對話編號>`。
//! 沿用換班開新對話（#2898）的 `rewrite_args_fresh_session`，不另寫一份；profile 自己寫的 `--resume`／`--session-id` 等都會被清掉，
//! 自己寫的 `--model` 與 `--` 後面的內容照舊保留（遠端另外指定的型號之後由 `final_remote_args` 再套）。
use super::super::switch;

/// 開新視窗的啟動參數（不含程式本身）換成帶 `--session-id` 的版本。`command`＝程式本身，只用來讓改寫認得哪一段是程式
pub(crate) fn with_fresh_session(command: &str, args: &[String], session: &str, label: &str) -> Vec<String> {
    let mut full = Vec::with_capacity(args.len() + 1);
    full.push(command.to_string());
    full.extend(args.iter().cloned());
    let model = switch::current_model(&full);
    switch::rewrite_args_fresh_session(&full, session, label, model.as_deref(), None).split_off(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn _2903_命令列恰好一個_session_id_舊的接續全清掉_名字與自己寫的型號照舊() {
        let args = v(&["--dangerously-skip-permissions", "--resume", "舊", "--session-id=舊2", "-n", "甲", "--model", "opus", "--remote-control", "甲"]);
        let out = with_fresh_session("claude.exe", &args, "11111111-2222-4333-8444-555555555555", "甲");
        assert_eq!(out.iter().filter(|a| *a == "--session-id").count(), 1, "{out:?}");
        assert!(out.windows(2).any(|w| w[0] == "--session-id" && w[1] == "11111111-2222-4333-8444-555555555555"), "{out:?}");
        assert!(!out.iter().any(|a| a == "--resume" || a == "舊" || a.starts_with("--session-id=")), "{out:?}");
        assert!(out.windows(2).any(|w| w[0] == "--model" && w[1] == "opus"), "profile 自己寫的型號照舊：{out:?}");
        assert!(out.windows(2).any(|w| w[0] == "--remote-control" && w[1] == "甲") && out.contains(&"--dangerously-skip-permissions".to_string()), "{out:?}");
        assert_ne!(out[0], "claude.exe", "回傳不含程式本身");
    }

    #[test]
    fn _2903_只有_claude_視窗收預先指定的對話編號() {
        use crate::launch::config::LaunchConfig;
        use crate::launch::profiles::{LaunchMode, Profile};
        let mut profiles = std::collections::HashMap::new();
        profiles.insert("cx".to_string(), Profile { label: "x".into(), command: "C:\\fake\\x.exe".into(), args: vec![], engine: "codex".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        let cfg = LaunchConfig { profiles, cwd_allow: vec![], max_per_hour: 6 };
        let err = super::super::start_remote_window(&cfg, "cx", "n", ".", super::super::RemoteShow::test_hidden(), &[], None, Some("11111111-2222-4333-8444-555555555555")).unwrap_err();
        assert!(err.contains("只有 Claude 視窗能預先指定對話編號"), "{err}");
    }
}
