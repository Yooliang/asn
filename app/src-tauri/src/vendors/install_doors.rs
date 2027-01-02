use std::path::{Path, PathBuf};

pub struct VerifiedWay {
    pub tool: &'static str,
    pub install: fn(Option<&Path>) -> Result<String, String>,
    pub ours: Option<fn(&Path) -> bool>,
    pub before_launch: Option<fn(&Path) -> Result<PathBuf, String>>,
}

impl VerifiedWay {
    pub fn launch_exe(&self, found: &Path) -> Result<PathBuf, String> {
        match self.before_launch {
            None => Ok(found.to_path_buf()),
            Some(check) => check(found),
        }
    }

    pub fn updatable(&self, found: Option<&Path>) -> bool {
        match self.ours {
            None => true,
            Some(is_ours) => found.is_some_and(is_ours),
        }
    }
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
        assert!(of("claude").unwrap().updatable(None));
        assert!(!of("codex").unwrap().updatable(None));
        assert!(!of("agy").unwrap().updatable(None));
    }

    #[test]
    fn _9542_每一家登記的是自己那支安裝和更新判斷_不跟別家指到同一支() {
        for (i, way) in WAYS.iter().enumerate() {
            for other in &WAYS[i + 1..] {
                assert_ne!(way.install as usize, other.install as usize, "{} 與 {} 的安裝指到同一支", way.tool, other.tool);
                if let (Some(a), Some(b)) = (way.ours, other.ours) {
                    assert_ne!(a as usize, b as usize, "{} 與 {} 的是不是我們裝的指到同一支", way.tool, other.tool);
                }
            }
        }
    }

    #[test]
    fn _9542_更新判斷把找到的程式傳給是不是我們裝的_沒登記那格恆可更新() {
        fn only_mine(found: &Path) -> bool {
            found == Path::new("mine")
        }
        fn install(_found: Option<&Path>) -> Result<String, String> {
            Ok(String::new())
        }
        let checked = VerifiedWay { tool: "x", install, ours: Some(only_mine), before_launch: None };
        assert!(checked.updatable(Some(Path::new("mine"))));
        assert!(!checked.updatable(Some(Path::new("theirs"))));
        assert!(!checked.updatable(None));
        let always = VerifiedWay { tool: "y", install, ours: None, before_launch: None };
        assert!(always.updatable(None));
        assert!(always.updatable(Some(Path::new("theirs"))));
    }

    #[test]
    fn _9780_只有登記過的那一家登入前要檢查_沒登記的直接用找到的路徑() {
        assert_eq!(of("agy").unwrap().before_launch.unwrap() as usize, crate::agy_install::launchable as usize);
        assert!(of("grok").is_none() && of("mcode").is_none());
        assert!(of("claude").unwrap().before_launch.is_none());
        assert!(of("codex").unwrap().before_launch.is_none());
        fn install(_found: Option<&Path>) -> Result<String, String> {
            Ok(String::new())
        }
        fn refuse(_found: &Path) -> Result<PathBuf, String> {
            Err("不給開".into())
        }
        let plain = VerifiedWay { tool: "x", install, ours: None, before_launch: None };
        assert_eq!(plain.launch_exe(Path::new("claude")).unwrap(), PathBuf::from("claude"));
        let checked = VerifiedWay { tool: "y", install, ours: None, before_launch: Some(refuse) };
        assert_eq!(checked.launch_exe(Path::new("agy")).unwrap_err(), "不給開");
    }
}
