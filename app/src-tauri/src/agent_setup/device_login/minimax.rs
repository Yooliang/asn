use super::{Check, DeviceEngine};
use std::path::PathBuf;

pub struct MiniMax {
    pub exe: PathBuf,
}

pub const MINIMAX_HOSTS: [&str; 2] = ["account.minimax.cn", "account.minimax.io"];

const NO_NETWORK: &str = "這台電腦連不到 MiniMax 的登入服務，請確認這台電腦的網路，再試一次";
const DENIED: &str = "授權頁上按了拒絕，沒有登入";
const EXPIRED: &str = "代碼過期了，沒有登入，請重新發起";
const UNSURE: &str = "無法確認 MiniMax 已登入，請本人看那台電腦的畫面";

impl DeviceEngine for MiniMax {
    fn exe(&self) -> PathBuf {
        self.exe.clone()
    }
    fn args(&self) -> Vec<&'static str> {
        vec!["login", "--no-browser"]
    }
    fn url_hosts(&self) -> &'static [&'static str] {
        &MINIMAX_HOSTS
    }
    fn is_code(&self, s: &str) -> bool {
        (4..=16).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }
    fn code_in<'a>(&self, line: &'a str) -> Option<&'a str> {
        line.strip_prefix("Code: ").map(str::trim).filter(|code| self.is_code(code))
    }
    fn failure_words(&self, line: &str) -> Option<&'static str> {
        [("(access_denied)", DENIED), ("(expired_token)", EXPIRED), ("fetch failed", NO_NETWORK)].iter().find(|(said, _)| line.contains(said)).map(|(_, why)| *why)
    }
    fn check_login(&self) -> Check {
        match crate::agent_tools::mcode_logged_in(&self.exe) {
            Some(true) => Check::Yes,
            Some(false) => Check::No,
            None => Check::Unknown(UNSURE.into()),
        }
    }
}

#[cfg(test)]
#[path = "minimax_tests.rs"]
mod tests;
