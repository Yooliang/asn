use std::path::Path;

pub struct VerifiedWay {
    pub tool: &'static str,
    pub install: fn(Option<&Path>) -> Result<String, String>,
    pub updatable: fn(Option<&Path>) -> bool,
}

pub const WAYS: [&VerifiedWay; 3] = [&crate::claude_install::WAY, &crate::codex_install::WAY, &crate::agy_install::WAY];

pub fn of(tool: &str) -> Option<&'static VerifiedWay> {
    WAYS.into_iter().find(|way| way.tool == tool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_tools::catalog::{tools, InstallKind};

    #[test]
    fn _9542_目錄寫驗證安裝的每一家都登記過_一家只登記一次() {
        let mut listed: Vec<&str> = tools().iter().filter(|t| t.install == InstallKind::Verified).map(|t| t.id.as_str()).collect();
        let mut ways: Vec<&str> = WAYS.iter().map(|way| way.tool).collect();
        listed.sort_unstable();
        ways.sort_unstable();
        assert_eq!(ways, listed);
    }

    #[test]
    fn _9542_沒登記的工具查不到_更新判斷照各家登記() {
        assert!(of("pi").is_none());
        assert!((of("claude").unwrap().updatable)(None), "Claude 照舊可更新");
        assert!(!(of("codex").unwrap().updatable)(None), "Codex 找不到程式就不算我們裝的");
        assert!(!(of("agy").unwrap().updatable)(None), "agy 找不到程式就不算我們裝的");
    }
}
