use super::{ALLOW_BYPASS_FLAG, BYPASS_FLAG, MODE_FLAG, PERMISSION_MODES};

pub(crate) const PERM_UNREAD: &str = "unread";

pub(super) fn strip_perm_flags(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            BYPASS_FLAG | ALLOW_BYPASS_FLAG => {}
            MODE_FLAG => {
                it.next();
            }
            _ if a.starts_with("--permission-mode=") => {}
            _ => out.push(a.clone()),
        }
    }
    out
}

pub(crate) fn with_recorded_perm(argv: Vec<String>, recorded: Option<Vec<String>>) -> Vec<String> {
    let Some(perm) = recorded else { return argv };
    let mut out = strip_perm_flags(&argv);
    out.extend(perm_args_from_argv(&perm));
    out
}

pub fn perm_args_from_argv(argv: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut it = argv.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            BYPASS_FLAG | ALLOW_BYPASS_FLAG => out.push(a.clone()),
            MODE_FLAG => {
                if let Some(m) = it.next().filter(|m| PERMISSION_MODES.contains(&m.as_str())) {
                    out.extend([MODE_FLAG.to_string(), m.clone()]);
                }
            }
            _ => {
                if let Some(m) = a.strip_prefix("--permission-mode=").filter(|m| PERMISSION_MODES.contains(m)) {
                    out.extend([MODE_FLAG.to_string(), m.to_string()]);
                }
            }
        }
    }
    out
}

pub fn perm_args_from_cmdline(line: &str) -> Vec<String> {
    let argv: Vec<String> = line.split_whitespace().map(|a| a.trim_matches(['"', '\'']).to_string()).collect();
    perm_args_from_argv(&argv)
}
