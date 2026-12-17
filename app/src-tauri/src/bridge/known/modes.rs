use super::*;
use crate::key_tables::SessionIdTable;

const MODE_KEEP_MS: u64 = 30 * 24 * 3_600_000;

#[derive(Clone, Debug)]
pub(super) struct Mode {
    perm: Vec<String>,
    seen: u64,
    fresh: bool,
}

impl Known {
    pub fn note_mode(&mut self, session: &str, perm: &[String]) {
        if session.is_empty() {
            return;
        }
        if let Some(m) = self.modes.get_mut(session) {
            m.fresh = true;
            if m.perm != perm {
                m.perm = perm.to_vec();
                self.dirty = true;
            }
            return;
        }
        self.modes.insert(session.to_string(), Mode { perm: perm.to_vec(), seen: 0, fresh: true });
        self.dirty = true;
    }

    pub fn mode_of(&self, session: &str) -> Option<Vec<String>> {
        self.modes.get(session).map(|m| m.perm.clone())
    }

    pub(super) fn load_modes(&mut self, file: &Value, now: u64) {
        for (session, m) in file.get("modes").and_then(Value::as_object).into_iter().flatten() {
            let seen = m.get("seen").and_then(Value::as_u64).unwrap_or(0);
            let Some(perm) = m.get("perm").and_then(Value::as_array) else { continue };
            if now.saturating_sub(seen) < MODE_KEEP_MS {
                let perm = perm.iter().filter_map(Value::as_str).map(String::from).collect();
                self.modes.insert(session.clone(), Mode { perm, seen, fresh: false });
            }
        }
        for (id, f) in self.facts.iter().filter(|(_, f)| !f.perm.is_empty() && !f.session.is_empty()) {
            let seen = self.rows.get(id).map_or(0, |r| r.seen);
            self.modes.entry(f.session.clone()).or_insert_with(|| Mode { perm: f.perm.clone(), seen, fresh: false });
        }
    }

    pub(super) fn absorb_modes(&mut self, old: SessionIdTable<Mode>) {
        for (session, m) in old {
            self.modes.entry(session).or_insert(m);
        }
    }

    pub(super) fn write_modes(&mut self, body: &mut Value, now: u64) {
        for m in self.modes.values_mut() {
            if std::mem::take(&mut m.fresh) {
                m.seen = now;
            }
        }
        self.modes.retain(|_, m| now.saturating_sub(m.seen) < MODE_KEEP_MS);
        if !self.modes.is_empty() {
            body["modes"] = Value::Object(self.modes.iter().map(|(s, m)| (s.clone(), json!({ "perm": m.perm, "seen": m.seen }))).collect());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 24 * 3_600_000;
    const NOW: u64 = 100 * DAY;

    fn auto() -> Vec<String> {
        vec!["--permission-mode".into(), "auto".into()]
    }

    fn open(k: &mut Known, tag: &str, session: &str, perm: &[String], now: u64) {
        let id = test_id(tag);
        k.touch(&id, tag, "claude", now);
        k.note_mode(session, perm);
        k.set_facts(&id, WindowFacts { session: session.into(), cwd: "D:/w".into(), asn_opened: false, perm: perm.to_vec(), hidden: false });
    }

    #[test]
    fn _4814_夥伴那一列忘掉了_權限紀錄還在_沒帶旗標和沒紀錄分得出來() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let mut k = Known::load(&f, NOW);
        open(&mut k, "甲", "sid-auto", &auto(), NOW);
        open(&mut k, "乙", "sid-bare", &[], NOW);
        k.save_if_dirty(&f, NOW).unwrap();
        k.forget(&test_id("甲"));
        k.forget(&test_id("乙"));
        k.save_if_dirty(&f, NOW).unwrap();
        let back = Known::load(&f, NOW + 29 * DAY);
        assert!(back.entries().is_empty(), "列已經忘掉");
        assert_eq!(back.mode_of("sid-auto"), Some(auto()));
        assert_eq!(back.mode_of("sid-bare"), Some(vec![]), "沒帶旗標也是一筆紀錄");
        assert_eq!(back.mode_of("sid-none"), None);
        assert_eq!(Known::load(&f, NOW + 31 * DAY).mode_of("sid-auto"), None, "30 天沒看到就丟");
    }

    #[test]
    fn _4814_視窗還在就一直續期_旗標換了跟著換() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let mut k = Known::load(&f, NOW);
        open(&mut k, "甲", "sid-1", &auto(), NOW);
        k.save_if_dirty(&f, NOW).unwrap();
        for day in 1..=40 {
            open(&mut k, "甲", "sid-1", &auto(), NOW + day * DAY);
            k.save_if_dirty(&f, NOW + day * DAY).unwrap();
        }
        assert_eq!(Known::load(&f, NOW + 60 * DAY).mode_of("sid-1"), Some(auto()));
        open(&mut k, "甲", "sid-1", &[], NOW + 41 * DAY);
        k.save_if_dirty(&f, NOW + 41 * DAY).unwrap();
        assert_eq!(Known::load(&f, NOW + 41 * DAY).mode_of("sid-1"), Some(vec![]));
    }

    #[test]
    fn _4814_看不到夥伴列的視窗_記一次就好_不會每輪都要寫檔() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let mut k = Known::load(&f, NOW);
        k.note_mode("sid-archived", &auto());
        k.save_if_dirty(&f, NOW).unwrap();
        k.note_mode("sid-archived", &auto());
        std::fs::remove_file(&f).unwrap();
        k.save_if_dirty(&f, NOW + 1_000).unwrap();
        assert!(!f.exists(), "沒有任何變動不寫檔");
    }

    #[test]
    fn _4814_舊存檔沒有這張表_有旗標的列補得回來_空的不猜() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let row = |session: &str, perm: Vec<String>| json!({ "name": "舊夥伴", "engine": "claude", "seen": NOW, "session": session, "cwd": "D:/w", "asn_opened": false, "perm": perm });
        let partners = json!({ test_id("甲").to_string(): row("sid-auto", auto()), test_id("乙").to_string(): row("sid-empty", vec![]) });
        std::fs::write(&f, json!({ "version": 1, "partners": partners }).to_string()).unwrap();
        let k = Known::load(&f, NOW);
        assert_eq!(k.mode_of("sid-auto"), Some(auto()));
        assert_eq!(k.mode_of("sid-empty"), None, "舊檔的空清單分不出是沒帶還是讀不到");
    }
}
