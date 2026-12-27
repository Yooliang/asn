use super::{call, ctx, switch};
use crate::auth::AuthState;
use crate::App;
use serde_json::{json, Value};
use tauri::State;

const MAX_STAMP: i64 = 9_007_199_254_740_991;

pub fn clean_projects(v: &Value) -> Result<Value, String> {
    const BAD: &str = "專案設定格式不對";
    fn text<'a>(e: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
        let t = e.get(key).and_then(Value::as_str).ok_or(BAD)?;
        if t.is_empty() || t.chars().count() > max || t.chars().any(|c| c < ' ' || c == '\u{7f}') {
            return Err(BAD.into());
        }
        Ok(t)
    }
    fn stamp(e: &Value, key: &str) -> Result<i64, String> {
        e.get(key).and_then(Value::as_i64).filter(|a| (1..=MAX_STAMP).contains(a)).ok_or_else(|| BAD.into())
    }
    fn project<'a>(e: &'a Value, key: &str) -> Result<&'a str, String> {
        let id = text(e, key, 16)?;
        if id.len() < 6 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
            return Err(BAD.into());
        }
        Ok(id)
    }
    fn list(v: &Value, key: &str, max: usize, one: impl Fn(&Value) -> Result<Value, String>) -> Result<Vec<Value>, String> {
        let arr = v.get(key).and_then(Value::as_array).ok_or(BAD)?;
        if arr.len() > max {
            return Err("專案設定太多".into());
        }
        arr.iter().map(one).collect()
    }
    let projects = list(v, "projects", 30, |e| Ok(json!({ "id": project(e, "id")?, "name": text(e, "name", 20)?, "born": stamp(e, "born")?, "at": stamp(e, "at")? })))?;
    let removed = list(v, "removed", 100, |e| {
        let mut one = json!({ "id": project(e, "id")?, "at": stamp(e, "at")? });
        if e.get("into").is_some() {
            one["into"] = json!(project(e, "into")?);
        }
        Ok(one)
    })?;
    let members = list(v, "members", 400, |e| {
        let to = if e.get("project").and_then(Value::as_str) == Some("") { "" } else { project(e, "project")? };
        Ok(json!({ "chat": text(e, "chat", 200)?, "project": to, "at": stamp(e, "at")? }))
    })?;
    let rev = v.get("rev").and_then(Value::as_i64).filter(|r| (0..=MAX_STAMP).contains(r)).ok_or("專案設定缺少版本")?;
    Ok(json!({ "projects": projects, "removed": removed, "members": members, "rev": rev }))
}

async fn get(auth: &AuthState, have: Option<i64>) -> Result<Value, String> {
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    let body = have.filter(|a| (1..=MAX_STAMP).contains(a)).map_or_else(|| json!({}), |a| json!({ "have": a }));
    let v = call(&c.client, &c.relay_url, &token, "account_projects", None, body).await?;
    Ok(json!({ "projects": v.get("projects").cloned().unwrap_or(Value::Null), "owner": v.get("owner").cloned().unwrap_or(Value::Null), "same": v.get("same").and_then(Value::as_bool).unwrap_or(false) }))
}

async fn set(auth: &AuthState, projects: Value) -> Result<Value, String> {
    let projects = clean_projects(&projects)?;
    let c = ctx()?;
    let token = auth.access_token(&c.client, &c.auth_base(), &c.anon).await?;
    match call(&c.client, &c.relay_url, &token, "account_projects", None, json!({ "projects": projects })).await {
        Ok(v) => Ok(json!({ "projects": v.get("projects").cloned().unwrap_or(Value::Null), "stale": v.get("stale").and_then(Value::as_bool).unwrap_or(false), "rate_limited": false, "too_large": false })),
        Err(e) if e.code == "rate_limited" || e.code == "too_large" => Ok(json!({ "projects": Value::Null, "stale": false, "rate_limited": e.code == "rate_limited", "too_large": e.code == "too_large" })),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
pub async fn auth_projects_get(app: State<'_, App>, auth: State<'_, AuthState>, have: Option<i64>) -> Result<Value, String> {
    switch::own(&app.data_dir, &auth)?;
    get(&auth, have).await
}

#[tauri::command]
pub async fn auth_projects_set(app: State<'_, App>, auth: State<'_, AuthState>, projects: Value) -> Result<Value, String> {
    switch::own(&app.data_dir, &auth)?;
    set(&auth, projects).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 專案設定驗證() {
        let ok = json!({
            "projects": [{ "id": "aaaaaaaaaa", "name": "官網 改版", "born": 10, "at": 11, "x": 1 }],
            "removed": [{ "id": "bbbbbb", "at": 5 }, { "id": "cccccc", "at": 6, "into": "aaaaaaaaaa" }],
            "members": [{ "chat": "n1/p_0123456789abcdef0123", "project": "aaaaaaaaaa", "at": 12, "x": 1 }, { "chat": "room:g1", "project": "", "at": 13 }],
            "rev": 3, "extra": 1
        });
        let clean = clean_projects(&ok).unwrap();
        assert_eq!(
            clean,
            json!({
                "projects": [{ "id": "aaaaaaaaaa", "name": "官網 改版", "born": 10, "at": 11 }],
                "removed": [{ "id": "bbbbbb", "at": 5 }, { "id": "cccccc", "at": 6, "into": "aaaaaaaaaa" }],
                "members": [{ "chat": "n1/p_0123456789abcdef0123", "project": "aaaaaaaaaa", "at": 12 }, { "chat": "room:g1", "project": "", "at": 13 }],
                "rev": 3
            })
        );
        let bad = |f: &dyn Fn(&mut Value)| { let mut v = ok.clone(); f(&mut v); clean_projects(&v).is_err() };
        for (list, key, value) in [
            ("projects", "id", json!("ABCDEF")), ("projects", "id", json!("abc")), ("projects", "name", json!("")), ("projects", "name", json!("字".repeat(21))), ("projects", "name", json!("a\nb")), ("projects", "at", json!(0)), ("projects", "born", json!("1")),
            ("removed", "into", json!("X")), ("removed", "at", json!(-1)),
            ("members", "chat", json!("")), ("members", "chat", json!("x".repeat(201))), ("members", "project", json!("NO")), ("members", "project", json!(null)), ("members", "at", json!(1.5)),
        ] {
            assert!(bad(&|v| v[list][0][key] = value.clone()), "{list} {key} {value}");
        }
        assert!(bad(&|v| v["projects"] = json!((0..31).map(|i| json!({ "id": format!("project{i}"), "name": "a", "born": 1, "at": 1 })).collect::<Vec<_>>())));
        assert!(bad(&|v| v["removed"] = json!((0..101).map(|i| json!({ "id": format!("project{i}"), "at": 1 })).collect::<Vec<_>>())));
        assert!(bad(&|v| v["members"] = json!((0..401).map(|i| json!({ "chat": format!("room:{i}"), "project": "", "at": 1 })).collect::<Vec<_>>())));
        assert!(bad(&|v| v["rev"] = json!(-1)) && bad(&|v| { v.as_object_mut().unwrap().remove("members"); }));
    }
}
