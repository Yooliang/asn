use super::super::config::canonical_launch_cwd;
use super::{dedupe_key, norm_path, str_list};
use serde_json::{json, Value};
use std::path::PathBuf;

pub const KEY: &str = "cwdRemoved";

fn key_of(p: &str) -> Option<String> {
    norm_path(p).map(|x| dedupe_key(&x))
}

fn canon_of(p: &str) -> Option<PathBuf> {
    norm_path(p).and_then(|x| canonical_launch_cwd(&x).ok())
}

fn same(a: &str, b: &str) -> bool {
    match (key_of(a), key_of(b)) {
        (Some(x), Some(y)) if x == y => true,
        _ => matches!((canon_of(a), canon_of(b)), (Some(x), Some(y)) if x == y),
    }
}

pub fn listed(prefs: &Value) -> Vec<String> {
    str_list(prefs, KEY)
}

pub fn is_removed(prefs: &Value, p: &str) -> bool {
    listed(prefs).iter().any(|r| same(r, p))
}

pub fn mark(prefs: &mut Value, p: &str) {
    let mut list = listed(prefs);
    if !list.iter().any(|r| same(r, p)) {
        list.push(p.to_string());
    }
    prefs[KEY] = json!(list);
    if prefs.get("recentCwd").is_some() {
        let recent: Vec<String> = str_list(prefs, "recentCwd").into_iter().filter(|r| !same(r, p)).collect();
        prefs["recentCwd"] = json!(recent);
    }
}

pub fn unmark(prefs: &mut Value, p: &str) {
    let list = listed(prefs);
    if list.is_empty() {
        return;
    }
    let keep: Vec<String> = list.into_iter().filter(|r| !same(r, p)).collect();
    if keep.is_empty() {
        if let Some(m) = prefs.as_object_mut() {
            m.remove(KEY);
        }
    } else {
        prefs[KEY] = json!(keep);
    }
}

pub fn carry(saved: &Value, incoming: &mut Value) {
    if let Some(m) = incoming.as_object_mut() {
        m.remove(KEY);
    }
    let list = listed(saved);
    if list.is_empty() {
        return;
    }
    incoming[KEY] = json!(list);
    if incoming.get("cwdAllow").is_some() {
        let before = str_list(saved, "cwdAllow");
        let allow: Vec<String> = str_list(incoming, "cwdAllow").into_iter().filter(|p| before.iter().any(|b| same(b, p)) || !is_removed(incoming, p)).collect();
        incoming["cwdAllow"] = json!(allow);
    }
    if incoming.get("recentCwd").is_some() {
        let recent: Vec<String> = str_list(incoming, "recentCwd").into_iter().filter(|r| !is_removed(incoming, r)).collect();
        incoming["recentCwd"] = json!(recent);
    }
}

pub fn drop_removed(prefs: &Value, allow: &mut Vec<PathBuf>) {
    let list = listed(prefs);
    if list.is_empty() {
        return;
    }
    allow.retain(|a| {
        let s = a.to_string_lossy();
        !list.iter().any(|r| same(r, &s))
    });
}

#[cfg(test)]
#[path = "removed_tests.rs"]
mod tests;
