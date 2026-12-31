use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub(crate) const RULE: &str = r#"command(regex:^asn-cli send([ \t]+((--to|--room|--body|--reply-to)[ \t]+([A-Za-z0-9_./:=][A-Za-z0-9_./:=-]*|'[^'\x{2018}\x{2019}\x{201A}\x{201B}"]*[^'\x{2018}\x{2019}\x{201A}\x{201B}"\\]'|"[^"$`\x{201C}\x{201D}\x{201E}]*[^"$`\x{201C}\x{201D}\x{201E}\\]")|--reply|--no-reply))*[ \t]*$)"#;

pub(crate) const RETIRED: &[&str] = &[];

pub(crate) const BACKUP_NAME: &str = "settings.json.asn-bak-agy";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Written,
    Present,
    NoDir,
}

pub(crate) fn settings_dir(home: &Path) -> PathBuf {
    home.join(".gemini").join("antigravity-cli")
}

fn object_or_empty(v: Option<&Value>, what: &str) -> Result<Map<String, Value>, String> {
    match v {
        None => Ok(Map::new()),
        Some(Value::Object(o)) => Ok(o.clone()),
        Some(_) => Err(format!("agy 設定檔的 {what} 不是物件，沒有動它")),
    }
}

fn string_list(v: Option<&Value>) -> Result<Vec<Value>, String> {
    match v {
        None => Ok(Vec::new()),
        Some(Value::Array(a)) if a.iter().all(Value::is_string) => Ok(a.clone()),
        Some(_) => Err("agy 設定檔的 permissions.allow 不是字串清單，沒有動它".into()),
    }
}

fn with_member(map: Map<String, Value>, key: &str, value: Value) -> Map<String, Value> {
    let mut next = map;
    next.insert(key.to_string(), value);
    next
}

pub(crate) fn merged(old: &Value, rule: &str, retired: &[&str]) -> Result<Option<Value>, String> {
    let top = object_or_empty(Some(old), "最外層")?;
    let permissions = object_or_empty(top.get("permissions"), "permissions")?;
    let allow = string_list(permissions.get("allow"))?;
    let is_retired = |v: &Value| v.as_str().is_some_and(|s| s != rule && retired.contains(&s));
    let present = allow.iter().any(|v| v.as_str() == Some(rule));
    if present && !allow.iter().any(is_retired) {
        return Ok(None);
    }
    let first_retired = allow.iter().position(is_retired);
    let kept = allow.iter().enumerate().filter_map(|(i, v)| match is_retired(v) {
        false => Some(v.clone()),
        true => (!present && first_retired == Some(i)).then(|| json!(rule)),
    });
    let added = (!present && first_retired.is_none()).then(|| json!(rule));
    let next: Vec<Value> = kept.chain(added).collect();
    let permissions = with_member(permissions, "allow", Value::Array(next));
    Ok(Some(Value::Object(with_member(top, "permissions", Value::Object(permissions)))))
}

fn read_text(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("讀不到 agy 設定檔：{e}")),
    }
}

fn parse(text: &str) -> Result<Value, String> {
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(text).map_err(|e| format!("agy 設定檔不是合法的 JSON，沒有動它：{e}"))
}

fn render(value: &Value, original: Option<&str>) -> Result<String, String> {
    let pretty = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let Some(original) = original.filter(|t| !t.trim().is_empty()) else { return Ok(format!("{pretty}\n")) };
    let bom = if original.starts_with('\u{feff}') { "\u{feff}" } else { "" };
    let newline = if original.contains("\r\n") { "\r\n" } else { "\n" };
    let tail = if original.ends_with('\n') { newline } else { "" };
    Ok(format!("{bom}{}{tail}", pretty.replace('\n', newline)))
}

fn check_writable(path: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| format!("讀不到 agy 設定檔：{e}"))?;
    if meta.file_type().is_symlink() {
        return Err("agy 設定檔是連結檔，換上新檔會讓連結失效，沒有動它".into());
    }
    if meta.permissions().readonly() {
        return Err("agy 設定檔是唯讀的，沒有動它".into());
    }
    Ok(())
}

pub(crate) fn ensure_rule(dir: &Path, rule: &str, retired: &[&str]) -> Result<Outcome, String> {
    if !dir.is_dir() {
        return Ok(Outcome::NoDir);
    }
    let path = dir.join("settings.json");
    let original = read_text(&path)?;
    let body = original.as_deref().unwrap_or("").trim_start_matches('\u{feff}');
    let Some(next) = merged(&parse(body)?, rule, retired)? else { return Ok(Outcome::Present) };
    let text = render(&next, original.as_deref())?;
    if let Some(before) = &original {
        check_writable(&path)?;
        if !before.trim().is_empty() {
            std::fs::copy(&path, dir.join(BACKUP_NAME)).map_err(|e| format!("備份 agy 設定檔失敗，沒有動它：{e}"))?;
        }
    }
    if read_text(&path)? != original {
        return Err("agy 設定檔剛被別的程式改過，沒有動它".into());
    }
    let opts = if original.is_some() { crate::settings::atomic::SETTINGS } else { crate::settings::atomic::SECRET_SETTINGS };
    crate::settings::atomic::write(&path, text.as_bytes(), opts).map_err(|e| format!("寫入 agy 設定檔失敗：{e}"))?;
    match read_text(&path)? {
        Some(now) if now == text => Ok(Outcome::Written),
        _ => Err("寫完核對時 agy 設定檔已被別的程式改過，沒有再動它".into()),
    }
}
