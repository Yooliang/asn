use crate::agent_setup::net::Fetch;
use crate::agent_tools::status::{Login, UNKNOWN};
use std::path::{Path, PathBuf};

#[path = "claude/claude_tool.rs"]
mod claude;
#[path = "codex/codex_tool.rs"]
mod codex;
#[path = "gemini/agy_tool.rs"]
mod agy;
#[path = "grok/grok_status.rs"]
mod grok;
#[path = "minimax/mcode_tool.rs"]
mod mcode;
#[path = "muse/muse_tool.rs"]
mod muse;
#[path = "pi/pi_tool.rs"]
mod pi;

pub enum Newest {
    Page(fn(&dyn Fetch) -> Result<String, String>),
    Npm,
    Program(fn() -> Result<String, String>),
}

pub struct Door {
    pub program: &'static str,
    pub home_bin: Option<&'static [&'static str]>,
    pub desktop_copy: fn(&Path) -> Option<PathBuf>,
    pub asn_copy: fn(&Path) -> Option<PathBuf>,
    pub package_managed: bool,
    pub newest: Option<Newest>,
    pub login: fn(bool) -> Login,
}

const PLAIN: Door = Door { program: "", home_bin: None, desktop_copy: |_| None, asn_copy: |_| None, package_managed: false, newest: None, login: |_| UNKNOWN };

pub const DOORS: [&Door; 7] = [&claude::DOOR, &codex::DOOR, &agy::DOOR, &grok::DOOR, &pi::DOOR, &mcode::DOOR, &muse::DOOR];

pub fn by_program(program: &str) -> Option<&'static Door> {
    DOORS.into_iter().find(|d| d.program == program)
}

fn ask_installed(program: &str, ask: impl FnOnce(&Path) -> Login) -> Login {
    crate::agent_tools::resolve_binary(program).map_or(UNKNOWN, |exe| ask(&exe))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _9545_工具清單裡的每一家都登記過_一家只登記一次() {
        let mut listed: Vec<&str> = crate::agent_tools::catalog::tools().iter().map(|t| t.binary.as_str()).collect();
        let mut doors: Vec<&str> = DOORS.iter().map(|d| d.program).collect();
        listed.sort_unstable();
        doors.sort_unstable();
        assert_eq!(doors, listed);
    }
}
