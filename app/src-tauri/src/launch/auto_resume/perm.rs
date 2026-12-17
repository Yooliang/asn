use super::{perm_args_from_argv, ALLOW_BYPASS_FLAG, BYPASS_FLAG, MODE_FLAG};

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
