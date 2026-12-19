use crate::presence_conn::Event;
use crate::presence_wire::Roster;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(crate) type ByNode = BTreeMap<String, BTreeMap<String, String>>;

pub(crate) const CODES: [&str; 3] = ["b", "i", "w"];

#[derive(Debug, PartialEq, Clone, Default)]
pub(crate) struct Update {
    pub(crate) joined: bool,
    pub(crate) by_node: ByNode,
}

impl Update {
    pub(crate) fn payload(&self) -> Value {
        json!({"joined": self.joined, "by_node": self.by_node})
    }
}

pub(crate) fn by_node_of(roster: &Roster) -> ByNode {
    let mut out = ByNode::new();
    for (node, body) in roster {
        if body["v"] != crate::presence_pace::FORMAT_VERSION {
            continue;
        }
        let Some(map) = body["p"].as_object() else { continue };
        let states: BTreeMap<String, String> = map
            .iter()
            .filter_map(|(id, code)| {
                let code = code.as_str().filter(|c| CODES.contains(c))?;
                crate::relay::valid_partner_id(id).then(|| (id.clone(), code.to_string()))
            })
            .collect();
        out.insert(node.clone(), states);
    }
    out
}

#[derive(Default)]
pub(crate) struct Tracker {
    joined: bool,
    synced: bool,
    shown: Update,
}

impl Tracker {
    pub(crate) fn ready(&self) -> bool {
        self.joined && self.synced
    }

    pub(crate) fn apply(&mut self, event: Event) -> Option<Update> {
        let next = match event {
            Event::Joined => {
                self.joined = true;
                self.synced = false;
                return None;
            }
            Event::Roster(roster) => {
                if !self.joined {
                    return None;
                }
                self.synced = true;
                Update { joined: true, by_node: by_node_of(&roster) }
            }
            Event::Refused(_) | Event::Down | Event::Ended(_) => {
                self.joined = false;
                self.synced = false;
                Update::default()
            }
        };
        if next == self.shown {
            return None;
        }
        self.shown = next.clone();
        Some(next)
    }
}
