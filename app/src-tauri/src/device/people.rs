use crate::identity::{has_key, valid_id};
use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use std::path::Path;

const FILE: &str = "people.json";

#[derive(Default, Serialize, Deserialize)]
struct People {
    #[serde(default)]
    people: Vec<Person>,
}

#[derive(Serialize, Deserialize)]
struct Person {
    who: String,
    #[serde(default)]
    nodes: Vec<String>,
}

fn read(home: &Path) -> Result<People, String> {
    let text = match std::fs::read_to_string(home.join(FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(People::default()),
        Err(e) => return Err(format!("people of this computer unreadable: {e}")),
    };
    let mut all: People = serde_json::from_str(&text).unwrap_or_else(|e| {
        elog!("people of this computer not valid, starting a new list: {e}");
        People::default()
    });
    all.people.iter_mut().for_each(|p| p.nodes.retain(|n| valid_id(n)));
    Ok(all)
}

fn known(home: &Path) -> Vec<Person> {
    read(home).map_err(|e| elog!("{e}")).unwrap_or_default().people
}

pub fn note(home: &Path, who: Option<&str>, node: &str) -> Result<(), String> {
    let Some(who) = who.filter(|_| valid_id(node)) else { return Ok(()) };
    let mut all = read(home)?;
    if all.people.iter().any(|p| p.who == who && p.nodes.first().is_some_and(|n| n == node)) {
        return Ok(());
    }
    all.people.iter_mut().for_each(|p| p.nodes.retain(|n| n != node));
    match all.people.iter_mut().find(|p| p.who == who) {
        Some(p) => p.nodes.insert(0, node.into()),
        None => all.people.push(Person { who: who.into(), nodes: vec![node.into()] }),
    }
    let text = serde_json::to_string_pretty(&all).map_err(|e| format!("people of this computer not encoded: {e}"))?;
    atomic::write(&home.join(FILE), text.as_bytes(), atomic::SETTINGS).map(|_| ()).map_err(|e| format!("people of this computer not saved: {e}"))
}

pub fn nodes_of(home: &Path, who: Option<&str>) -> Vec<String> {
    who.and_then(|who| known(home).into_iter().find(|p| p.who == who)).map(|p| p.nodes).unwrap_or_default()
}

pub fn same_person(home: &Path, node: &str) -> Vec<String> {
    known(home).into_iter().find(|p| p.nodes.iter().any(|n| n == node)).map_or_else(|| vec![node.to_string()], |p| p.nodes)
}

pub fn newest(home: &Path, node: &str) -> String {
    same_person(home, node).into_iter().find(|n| has_key(home, n)).unwrap_or_else(|| node.to_string())
}

pub fn alone(home: &Path) -> bool {
    known(home).iter().filter(|p| !p.nodes.is_empty()).count() < 2
}

#[cfg(test)]
#[path = "people_tests.rs"]
mod tests;
