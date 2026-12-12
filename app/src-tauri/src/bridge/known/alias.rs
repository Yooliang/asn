use super::*;
use crate::bridge::name_gate::{same_name, to_compliant};

impl Known {
    pub fn alias_of(&self, id: &PartnerId) -> Option<String> {
        self.rows.get(id).and_then(|r| r.alias.clone())
    }

    pub fn assign_alias(&mut self, id: &PartnerId, in_use: &dyn Fn(&str) -> bool) -> Option<String> {
        let row = self.rows.get(id)?;
        if is_compliant(&row.shown) || self.archived.contains(id) {
            return None;
        }
        let (shown, engine, current) = (row.shown.clone(), row.engine.clone(), row.alias.clone());
        let used_by_others = |n: &str| {
            in_use(n) || self.rows.iter().any(|(other, r)| other != id && (same_name(&r.shown, n) || r.alias.as_deref().is_some_and(|a| same_name(a, n))))
        };
        if let Some(a) = current.filter(|a| !used_by_others(a)) {
            return Some(a);
        }
        let fallback = if engine.is_empty() { "夥伴" } else { engine.as_str() };
        let name = to_compliant(&shown, fallback, &used_by_others);
        if let Some(r) = self.rows.get_mut(id) {
            r.alias = Some(name.clone());
            self.dirty = true;
        }
        Some(name)
    }
}
