pub struct ProcessMark {
    pub engine: &'static str,
    pub shown: &'static str,
    pub program: fn(&str) -> bool,
    pub packages: &'static [&'static str],
    pub script_by_program: bool,
    pub listed: fn(&[String]) -> bool,
    pub no_terminal: fn(&[String]) -> bool,
}

const PLAIN: ProcessMark = ProcessMark { engine: "", shown: "", program: |_| false, packages: &[], script_by_program: true, listed: |_| true, no_terminal: |_| false };

#[path = "claude/claude_process.rs"]
mod claude;
#[path = "codex/codex_process.rs"]
mod codex;
#[path = "minimax/mcode_process.rs"]
mod mcode;
#[path = "deepseek/dsh_process.rs"]
mod dsh;
#[path = "gemini/gemini_process.rs"]
mod gemini;
#[path = "pi/pi_process.rs"]
mod pi;
#[path = "grok/grok_process.rs"]
mod grok;
#[path = "muse/muse_process.rs"]
mod muse;

pub const MARKS: [&ProcessMark; 8] = [&claude::MARK, &codex::MARK, &mcode::MARK, &dsh::MARK, &gemini::MARK, &pi::MARK, &grok::MARK, &muse::MARK];

pub fn by_engine(engine: &str) -> Option<&'static ProcessMark> {
    MARKS.into_iter().find(|m| m.engine == engine)
}

pub fn by_program(stem: &str) -> Option<&'static ProcessMark> {
    MARKS.into_iter().find(|m| (m.program)(stem))
}

pub fn by_script(script: &str) -> Option<&'static ProcessMark> {
    let path = script.replace('\\', "/").to_lowercase();
    if let Some(m) = MARKS.into_iter().find(|m| m.packages.iter().any(|package| path.contains(package))) {
        return Some(m);
    }
    let file = path.rsplit('/').next().unwrap_or("");
    by_program(file.rsplit_once('.').map_or(file, |(stem, _)| stem)).filter(|m| m.script_by_program)
}
