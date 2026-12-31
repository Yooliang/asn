use crate::launch::pi_models::safe_name;

const CARRIED: [&str; 2] = ["--provider", "--model"];
const REPLACED: [&str; 7] = ["--session", "--session-id", "--fork", "-c", "--continue", "-r", "--resume"];

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Reopen {
    pub keep: Vec<String>,
    pub dropped: Vec<String>,
}

fn shown(flag: &str) -> String {
    let name = flag.split('=').next().unwrap_or("");
    if !name.is_empty() && name.len() <= 40 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        name.to_string()
    } else {
        "不明參數".to_string()
    }
}

fn note(dropped: &mut Vec<String>, flag: &str) {
    let s = shown(flag);
    if !dropped.contains(&s) {
        dropped.push(s);
    }
}

fn given_same(profile_args: &[String], flag: &str, value: Option<&String>) -> bool {
    profile_args.iter().enumerate().any(|(i, p)| p == flag && profile_args.get(i + 1).filter(|v| !v.starts_with('-')).is_none_or(|v| Some(v) == value))
}

pub fn plan(run_args: &[String], profile_args: &[String]) -> Reopen {
    let mut out = Reopen::default();
    let mut found: Vec<(&str, String)> = Vec::new();
    let mut i = 0;
    while i < run_args.len() {
        let a = run_args[i].as_str();
        i += 1;
        if a == "--" {
            break;
        }
        if !a.starts_with('-') || REPLACED.contains(&a) {
            continue;
        }
        let Some(flag) = CARRIED.iter().find(|f| **f == a) else {
            if !given_same(profile_args, a, run_args.get(i)) {
                note(&mut out.dropped, a);
            }
            continue;
        };
        match run_args.get(i) {
            Some(v) if safe_name(v) => {
                found.retain(|(f, _)| f != flag);
                found.push((flag, v.clone()));
                i += 1;
            }
            _ => note(&mut out.dropped, flag),
        }
    }
    for (flag, value) in found {
        if profile_args.iter().any(|p| p == flag) {
            note(&mut out.dropped, flag);
        } else {
            out.keep.extend([flag.to_string(), value]);
        }
    }
    out
}

pub fn without_session(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = args.iter().peekable();
    while let Some(a) = rest.next() {
        if !REPLACED.contains(&a.as_str()) {
            out.push(a.clone());
        } else if a.starts_with("--session") || a == "--fork" {
            rest.next_if(|v| !v.starts_with('-'));
        }
    }
    out
}

pub fn with_extra_args(config: &crate::launch::config::LaunchConfig, extra: &[String]) -> crate::launch::config::LaunchConfig {
    let mut c = config.clone();
    if let Some(p) = c.profiles.get_mut("pi") {
        p.args.extend(extra.iter().cloned());
    }
    c
}

pub fn dropped_note(dropped: &[String]) -> String {
    if dropped.is_empty() {
        String::new()
    } else {
        format!("；原本啟動時的 {} 個參數沒帶過來", dropped.len())
    }
}

#[cfg(test)]
mod tests;
