use super::{Failed, NO_LOGIN, NO_MEMORY};

pub fn reason_kind(reason: &str) -> &'static str {
    if reason == NO_LOGIN {
        "login"
    } else if reason == NO_MEMORY {
        "memory"
    } else {
        "launch"
    }
}

pub fn reason_kinds(failed: &[Failed]) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    for f in failed {
        let k = reason_kind(&f.reason);
        if !out.contains(&k) {
            out.push(k);
        }
    }
    out
}
