use super::super::acp_policy::{agy_brain, agy_user_home, Permissions};
use serde_json::{json, Value};
use std::io::ErrorKind;
use std::path::Path;

pub(super) const MAX_LEN: usize = 24_000;
const LISTS: [&str; 3] = ["allow", "ask", "deny"];

fn own_rules(file: &Path, log: &dyn Fn(String)) -> Value {
    let v = match std::fs::read_to_string(file) {
        Ok(t) => serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).map_err(|e| format!("第 {} 行寫法看不懂", e.line())),
        Err(e) if e.kind() == ErrorKind::NotFound => return json!({}),
        Err(e) => Err(format!("讀不到：{e}")),
    };
    match v {
        Ok(v) => v.get("permissions").filter(|p| p.is_object()).cloned().unwrap_or_else(|| json!({})),
        Err(why) => {
            log(format!("agy 自己的設定檔{why}，這次沒有帶上本人在 agy 設的允許和禁止清單"));
            json!({})
        }
    }
}

pub(super) fn session_settings(perms: &Permissions, env: &[(String, String)], ask_first: bool, log: &dyn Fn(String)) -> String {
    let mut v = if ask_first { json!({ "agentMode": "default", "toolPermission": "request-review" }) } else { json!({}) };
    let Some(roots) = &perms.sensitive else { return v.to_string() };
    let has_home = env.iter().any(|(k, v)| ["USERPROFILE", "HOME"].iter().any(|n| k.eq_ignore_ascii_case(n)) && !v.trim().is_empty());
    let mut rules = if has_home { own_rules(&agy_brain(&agy_user_home(env)).with_file_name("settings.json"), log) } else { json!({}) };
    for k in LISTS {
        if !rules[k].is_array() {
            rules[k] = json!([]);
        }
    }
    let keep = roots.keep_out();
    let mut room = MAX_LEN.saturating_sub(rules.to_string().len());
    let mut left = 0;
    if let Some(deny) = rules["deny"].as_array_mut() {
        for p in &keep.paths {
            let rule = json!(format!("read_file({p})"));
            let len = rule.to_string().len() + 1;
            if len > room {
                left += 1;
                continue;
            }
            room -= len;
            if !deny.contains(&rule) {
                deny.push(rule);
            }
        }
    }
    if left + keep.unlisted > 0 {
        log(format!("agy 的禁讀清單放不下 {left} 個位置、有 {} 個資料夾列不出來；這些位置照舊由 ASN 檢查每一步", keep.unlisted));
    }
    v["permissions"] = rules;
    v.to_string()
}

#[cfg(test)]
mod tests;
