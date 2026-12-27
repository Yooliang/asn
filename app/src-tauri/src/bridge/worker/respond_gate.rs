use crate::bridge::engines::acp_policy::{decide, inside_dirs, normalize_permissions, Req, Verdict};
use crate::bridge::engines::acp_sensitive::{roots_for_worker, ReadTool};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const COMMAND: &str = "respond-gate";
pub const MATCHER: &str = "*";
const READS: [(&str, &[&str], ReadTool); 5] = [
    ("Read", &["file_path"], ReadTool::Single),
    ("NotebookRead", &["notebook_path"], ReadTool::Single),
    ("LS", &["path"], ReadTool::List),
    ("Glob", &["path", "pattern"], ReadTool::Recursive),
    ("Grep", &["path"], ReadTool::Recursive),
];
const WRITES: [(&str, &str); 4] = [("Write", "file_path"), ("Edit", "file_path"), ("MultiEdit", "file_path"), ("NotebookEdit", "notebook_path")];
const UNSURE: &str = "看不懂這次要用的工具，沒有放行";

pub fn command(work_dir: &Path) -> Option<String> {
    Some(format!("{} --dir {} || exit 2", crate::cli::cmd_prefix(COMMAND)?, crate::cli::command_path(work_dir)))
}

pub fn settings(command: &str) -> String {
    let hook = json!({ "type": "command", "command": command, "onFailure": "block" });
    json!({ "crossSessionInbound": "accept", "disableAllHooks": false, "hooks": { "PreToolUse": [{ "matcher": MATCHER, "hooks": [hook] }] } }).to_string()
}

fn before_wildcard(pattern: &str) -> &str {
    let end = pattern.find(['*', '?', '[', '{']).unwrap_or(pattern.len());
    if end == pattern.len() { pattern } else { pattern[..end].rfind(['/', '\\']).map_or("", |i| &pattern[..=i]) }
}

fn request(tool: &str, input: &Value, cwd: &Path) -> Result<Option<Req>, &'static str> {
    let text = |k: &str| match input.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.trim()).filter(|s| !s.is_empty())),
        Some(_) => Err(UNSURE),
    };
    if let Some((_, key)) = WRITES.iter().find(|(n, _)| *n == tool) {
        let path = text(key)?.ok_or(UNSURE)?;
        return Ok(Some(Req { category: "write".into(), paths: vec![path.into()], tool: tool.into(), ..Req::default() }));
    }
    let Some((_, keys, kind)) = READS.iter().find(|(n, ..)| *n == tool) else { return Ok(None) };
    if *kind == ReadTool::Single && text(keys[0])?.is_none() {
        return Err(UNSURE);
    }
    let base = text(keys[0])?.map_or_else(|| cwd.to_path_buf(), |p| crate::bridge::engines::acp_policy::resolve(cwd, p));
    let mut paths = vec![text(keys[0])?.map_or_else(|| cwd.display().to_string(), str::to_string)];
    if let Some(pattern) = keys.get(1).map(|k| text(k)).transpose()?.flatten() {
        let head = before_wildcard(pattern);
        if head.starts_with('~') || Path::new(head).is_absolute() {
            paths.push(head.into());
        } else {
            paths.push(base.join(head).display().to_string());
            if pattern.split(['/', '\\']).any(|s| s == "..") {
                return Err("樣式裡有往上一層的寫法，沒有放行");
            }
        }
    }
    Ok(Some(Req { category: "read".into(), paths, tool: tool.into(), read_tool: *kind, ..Req::default() }))
}

pub fn refusal(work_dir: &Path, call: &str, env: &[(String, String)], real_home: PathBuf) -> Option<String> {
    let Ok(call) = serde_json::from_str::<Value>(call) else { return Some(UNSURE.into()) };
    let Some(tool) = call.get("tool_name").and_then(Value::as_str) else { return Some(UNSURE.into()) };
    let cwd = work_dir.join("cwd");
    let mut req = match request(tool, call.get("tool_input").unwrap_or(&Value::Null), &cwd) {
        Ok(Some(r)) => r,
        Ok(None) => return None,
        Err(why) => return Some(why.into()),
    };
    let roots = Arc::new(roots_for_worker(env, real_home, "", &[], work_dir));
    if req.category == "read" {
        req.paths.retain(|p| !inside_dirs(p, std::slice::from_ref(&cwd), &cwd, Some(&roots)));
        if req.paths.is_empty() {
            return None;
        }
    }
    let mut policy = normalize_permissions(None, &cwd).0;
    policy.sensitive = Some(roots);
    match decide(&policy, &req, &cwd) {
        (Verdict::Allow, _) => None,
        (_, why) => Some(why),
    }
}

pub fn answer(why: &str) -> String {
    json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": why } }).to_string()
}

#[cfg(test)]
#[path = "respond_gate_tests.rs"]
mod tests;
