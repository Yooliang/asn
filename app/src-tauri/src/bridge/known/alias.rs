use super::*;
use crate::bridge::name_gate::{effective_assigned, is_compliant, same_name, to_compliant};
use crate::bridge::roster::Window;

pub(in crate::bridge) fn collides(a: &str, b: &str) -> bool {
    same_name(&a.to_lowercase(), &b.to_lowercase())
}

fn names_include(list: &[String], n: &str) -> bool {
    list.iter().any(|w| collides(w, n))
}

impl Known {
    pub fn alias_of(&self, id: &PartnerId) -> Option<String> {
        self.rows.get(id).and_then(|r| r.alias.clone())
    }

    pub fn partners_by_alias(&self, address: &str) -> Vec<PartnerId> {
        let mut ids: Vec<PartnerId> = self.rows.iter().filter(|(_, r)| r.alias.as_deref().is_some_and(|a| collides(a, address))).map(|(id, _)| id.clone()).collect();
        ids.sort_by_key(|id| id.to_string());
        ids
    }

    pub fn assign_alias(&mut self, id: &PartnerId, in_use: &dyn Fn(&str) -> bool) -> Option<String> {
        let row = self.rows.get(id)?;
        if is_compliant(&row.shown) || self.archived.contains(id) {
            return None;
        }
        let (shown, engine, current) = (row.shown.clone(), row.engine.clone(), row.alias.clone());
        let used_by_others = |n: &str| in_use(n) || self.taken_by_other_rows(id, n);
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

    pub fn load_at(path: Option<&std::path::Path>) -> Option<Known> {
        let k = Known::load(path?, crate::heartbeat::now_ms());
        if let Some(why) = k.load_note() {
            elog!("[夥伴存檔] 這次沒讀進來，名字換算只比視窗現名：{why}");
        }
        Some(k)
    }

    pub fn alias_for_session(&self, session: &str) -> Option<String> {
        if session.is_empty() {
            return None;
        }
        self.rows
            .iter()
            .filter(|(id, r)| r.alias.is_some() && self.facts.get(*id).is_some_and(|f| f.session == session))
            .max_by_key(|(id, r)| (r.seen, id.to_string()))
            .and_then(|(_, r)| r.alias.clone())
    }

    pub fn asn_name_for_session(&self, session: &str, raw: &str) -> String {
        if is_compliant(raw) {
            return raw.to_string();
        }
        effective_assigned(raw, self.last_good_for(session).as_deref(), self.alias_for_session(session).as_deref()).name
    }

    pub fn assign_all(&mut self, live: &[String]) {
        let mut ids: Vec<PartnerId> = self.rows.keys().cloned().collect();
        ids.sort_by_key(|id| id.to_string());
        for id in ids {
            self.assign_alias(&id, &|n| names_include(live, n));
        }
    }

    pub fn display_windows(&self, windows: &mut [Window], show: bool) {
        if !show {
            return;
        }
        for w in windows.iter_mut() {
            let Some(id) = w.partner_id.as_ref() else { continue };
            let last_good = w.session_id.as_deref().and_then(|s| self.last_good_for(s));
            w.name = effective_assigned(&w.name, last_good.as_deref(), self.alias_of(id).as_deref()).name;
        }
    }

    fn taken_by_other_rows(&self, id: &PartnerId, n: &str) -> bool {
        self.rows.iter().any(|(other, r)| other != id && (collides(&r.shown, n) || r.alias.as_deref().is_some_and(|a| collides(a, n))))
    }

    pub(super) fn clear_duplicate_aliases(&mut self) {
        let mut order: Vec<(PartnerId, u64)> = self.rows.iter().filter(|(_, r)| r.alias.is_some()).map(|(id, r)| (id.clone(), r.seen)).collect();
        order.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.to_string().cmp(&a.0.to_string())));
        for (id, _) in order {
            let alias = self.rows.get(&id).and_then(|r| r.alias.clone()).unwrap_or_default();
            if self.taken_by_other_rows(&id, &alias) {
                if let Some(r) = self.rows.get_mut(&id) {
                    r.alias = None;
                    self.dirty = true;
                }
            }
        }
    }
}
