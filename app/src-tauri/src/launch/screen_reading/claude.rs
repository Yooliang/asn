use super::{ask, reply, Reading, Screen};
use crate::agent_tools::models::{run_with_input, whole_env_from, RunFail, Spawn};
use std::path::{Path, PathBuf};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(30);

pub(super) fn spawn(program: PathBuf, cwd: PathBuf, env: Vec<(String, String)>, system: &str) -> Spawn {
    let args = ["-p", "--model", "haiku", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--system-prompt", system];
    Spawn { program, args: args.map(String::from).to_vec(), cwd: Some(cwd), env, merge_stderr: false }
}

pub(super) fn installed() -> bool {
    crate::agent_tools::resolve_binary("claude").is_some()
}

pub async fn read_with_claude(data_dir: &Path, screen: &Screen) -> Result<Reading, String> {
    let question = ask::question(screen).ok_or("something on the screen may still be a secret, so it was not sent")?;
    let raw = ask_claude(data_dir, ask::SYSTEM, question).await?;
    reply::reading(&raw, screen).ok_or_else(|| "the answer was not in the agreed shape".to_string())
}

pub(super) async fn ask_claude(data_dir: &Path, system: &str, question: String) -> Result<String, String> {
    let program = crate::agent_tools::resolve_binary("claude").ok_or("no claude on this computer")?;
    let cwd = data_dir.join("screen-reading");
    std::fs::create_dir_all(&cwd).map_err(|e| format!("no folder to ask from: {:?}", e.kind()))?;
    let spec = spawn(program, cwd, whole_env_from(&crate::appimage::vars_os()), system);
    run_with_input(spec, Some(question), TIMEOUT).await.map_err(|e| why(&e))
}

fn why(e: &RunFail) -> String {
    match e {
        RunFail::Exit(code) => format!("claude ended with {code:?}"),
        other => format!("{other:?}"),
    }
}
