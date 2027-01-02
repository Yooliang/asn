use super::{code_shape, service_words, Check, DeviceEngine};
use crate::agent_setup::proc::run_capture;
use std::borrow::Cow;
use std::path::PathBuf;
use std::time::Duration;

pub struct Codex {
    pub exe: PathBuf,
}
pub const CODEX_HOSTS: [&str; 1] = ["auth.openai.com"];
const STATUS_TIMEOUT: Duration = Duration::from_secs(30);

const CODEX_NO_NETWORK: &str = "這台電腦連不到 Codex 的登入服務，請確認這台電腦的網路，再試一次";
const CODEX_BUSY: &str = "Codex 的登入服務現在忙不過來，請過幾分鐘再試一次";

impl DeviceEngine for Codex {
    fn exe(&self) -> PathBuf {
        self.exe.clone()
    }
    fn args(&self) -> Vec<&'static str> {
        vec!["login", "--device-auth"]
    }
    fn url_hosts(&self) -> &'static [&'static str] {
        &CODEX_HOSTS
    }
    fn is_code(&self, s: &str) -> bool {
        code_shape(s, 4..=4, 5..=5)
    }
    fn failure_words(&self, line: &str) -> Option<Cow<'static, str>> {
        service_words(line.strip_prefix("Error logging in: ")?, "status ", CODEX_NO_NETWORK, CODEX_BUSY).map(Cow::Borrowed)
    }
    fn check_login(&self) -> Check {
        codex_status(run_capture(&self.exe, &["login", "status"], STATUS_TIMEOUT))
    }
}

pub(crate) fn codex_status(r: Result<(i32, String), String>) -> Check {
    match r {
        Ok((0, _)) => Check::Yes,
        Ok((1, _)) => Check::No,
        _ => Check::Unknown("無法確認 Codex 已登入，請本人看那台電腦的畫面".to_string()),
    }
}

pub fn codex_login_check(exe: &std::path::Path, timeout: std::time::Duration) -> Check {
    codex_status(run_capture(exe, &["login", "status"], timeout))
}
