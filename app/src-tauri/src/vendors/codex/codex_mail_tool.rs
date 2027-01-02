use super::insert_config;
use super::trust::{own_config, UNSAFE};
use crate::cli::codex_mail::{SERVER_NAME, SUBCOMMAND};
use std::path::Path;

const PASS_ENV: [&str; 4] = ["CODEX_HOME", "ASN_HOME", "ASN_RELAY_ID", "ASN_RELAY_URL"];

pub(super) fn add_mail_tool(args: &mut Vec<String>, command: &str, cli: Option<&Path>, codex_home: &Path, log: &dyn Fn(String)) {
    let key = format!("mcp_servers.{SERVER_NAME}");
    let own = own_config(codex_home).is_ok_and(|t| t.get("mcp_servers").is_some_and(|m| m.get(SERVER_NAME).is_some()));
    if own || args.iter().any(|a| a.contains(&key)) {
        return;
    }
    let Some(cli) = cli else {
        log("[codex open] ASN command line program not found, this window has no mail tool".to_string());
        return;
    };
    let exe = crate::launch::local::strip_verbatim_prefix(&cli.to_string_lossy()).replace('\\', "/");
    let blank = |a: &str| a.contains([' ', '\t']);
    let two_quoted = matches!(args.as_slice(), [c, codex, ..] if c.eq_ignore_ascii_case("/c") && blank(codex)) && blank(&exe);
    if two_quoted || exe.chars().any(|c| c.is_control() || UNSAFE.contains(&c)) {
        log(format!("[codex open] ASN command line path does not fit in the launch arguments, this window has no mail tool: {exe}"));
        return;
    }
    let pass = PASS_ENV.map(|k| format!("'{k}'")).join(",");
    insert_config(args, command, &format!("{key}={{command='{exe}',args=['{SUBCOMMAND}'],env_vars=[{pass}],default_tools_approval_mode='approve'}}"));
}

#[cfg(test)]
#[path = "codex_mail_tool_tests.rs"]
mod tests;
