use super::insert_config;
use super::trust::UNSAFE;
use crate::cli::codex_mail::{SERVER_NAME, SUBCOMMAND};
use std::path::Path;

const PASS_ENV: [&str; 4] = ["CODEX_HOME", "ASN_HOME", "ASN_RELAY_ID", "ASN_RELAY_URL"];

pub(super) fn add_mail_tool(args: &mut Vec<String>, command: &str, cli: Option<&Path>, log: &dyn Fn(String)) {
    let key = format!("mcp_servers.{SERVER_NAME}");
    if args.iter().any(|a| a.contains(&key)) {
        return;
    }
    let Some(cli) = cli else {
        log("[Codex 開窗] 找不到 ASN 的命令列程式，這個視窗沒有寄信工具".to_string());
        return;
    };
    let exe = crate::launch::local::strip_verbatim_prefix(&cli.to_string_lossy()).replace('\\', "/");
    let blank = |a: &str| a.contains([' ', '\t']);
    let two_quoted = matches!(args.as_slice(), [c, codex, ..] if c.eq_ignore_ascii_case("/c") && blank(codex)) && blank(&exe);
    if two_quoted || exe.chars().any(|c| c.is_control() || UNSAFE.contains(&c)) {
        log(format!("[Codex 開窗] ASN 命令列程式的路徑放不進啟動參數，這個視窗沒有寄信工具：{exe}"));
        return;
    }
    let pass = PASS_ENV.map(|k| format!("'{k}'")).join(",");
    insert_config(args, command, &format!("{key}={{command='{exe}',args=['{SUBCOMMAND}'],env_vars=[{pass}],default_tools_approval_mode='approve'}}"));
}

#[cfg(test)]
#[path = "mail_tool_tests.rs"]
mod tests;
