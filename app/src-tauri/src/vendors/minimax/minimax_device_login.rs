use super::{Check, DeviceEngine};
use crate::i18n::text;
use std::borrow::Cow;
use std::path::PathBuf;

pub struct MiniMax {
    pub exe: PathBuf,
}

pub const MINIMAX_HOSTS: [&str; 2] = ["account.minimax.cn", "account.minimax.io"];

const LANG: &str = "zh-Hant";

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
    fn failure_words(&self, line: &str) -> Option<Cow<'static, str>> {
        let why = match line {
            l if l.contains("(access_denied)") => text(LANG, "mcode.login_denied", &[]),
            l if l.contains("(expired_token)") => text(LANG, "mcode.login_expired", &[]),
            l if l.contains("fetch failed") => text(LANG, "mcode.login_offline", &[]),
            _ => return None,
        };
        Some(Cow::Owned(why))
    }
    fn check_login(&self) -> Check {
        match crate::agent_tools::mcode_logged_in(&self.exe) {
            Some(true) => Check::Yes,
            Some(false) => Check::No,
            None => Check::Unknown(text(LANG, "mcode.login_unsure", &[])),
        }
    }
}

#[cfg(test)]
#[path = "minimax_device_login_tests.rs"]
pub mod tests;
