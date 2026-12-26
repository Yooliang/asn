use super::*;
use crate::key_tables::SessionIdTable;

const MODE_KEEP_MS: u64 = 30 * 24 * 3_600_000;

#[derive(Clone, Debug, Default)]
pub(super) struct Mode {
    perm: Option<Vec<String>>,
    home: Option<(PartnerId, String)>,
    seen: u64,
    fresh: bool,
}

impl Mode {
    fn fill(&mut self, perm: Option<Vec<String>>, home: Option<(PartnerId, String)>) {
        self.perm = self.perm.take().or(perm);
        self.home = self.home.take().or(home);
    }

    fn saved(&self) -> Value {
        let mut v = json!({ "seen": self.seen });
        if let Some(perm) = &self.perm {
            v["perm"] = json!(perm);
        }
        if let Some((id, cwd)) = &self.home {
            v["id"] = json!(id.to_string());
            v["cwd"] = json!(cwd);
        }
        v
    }
}

impl Known {
    pub fn note_mode(&mut self, session: &str, perm: &[String]) {
        if session.is_empty() {
            return;
        }
        let m = self.modes.entry(session.to_string()).or_default();
        m.fresh = true;
        if m.perm.as_deref() != Some(perm) {
            m.perm = Some(perm.to_vec());
            self.dirty = true;
        }
    }

    pub fn note_home(&mut self, session: &str, id: &PartnerId, cwd: &str) {
        if session.is_empty() || cwd.trim().is_empty() {
            return;
        }
        let m = self.modes.entry(session.to_string()).or_default();
        m.fresh = true;
        if m.home.as_ref().is_none_or(|(who, at)| who != id || at != cwd) {
            m.home = Some((id.clone(), cwd.to_string()));
            self.dirty = true;
        }
    }

    pub fn home_of(&self, session: &str, id: &PartnerId) -> Option<String> {
        let (who, cwd) = self.modes.get(session)?.home.as_ref()?;
        (who == id && !self.archived.contains(id)).then(|| cwd.clone())
    }

    pub(super) fn rekey_homes(&mut self, from: &PartnerId, to: &PartnerId) {
        for (who, _) in self.modes.values_mut().filter_map(|m| m.home.as_mut()).filter(|(who, _)| who == from) {
            *who = to.clone();
            self.dirty = true;
        }
    }

    pub fn mode_of(&self, session: &str) -> Option<Vec<String>> {
        self.modes.get(session)?.perm.clone()
    }

    pub(super) fn load_modes(&mut self, file: &Value, now: u64) {
        for (session, m) in file.get("modes").and_then(Value::as_object).into_iter().flatten() {
            let seen = m.get("seen").and_then(Value::as_u64).unwrap_or(0);
            let perm: Option<Vec<String>> = m.get("perm").and_then(Value::as_array).map(|p| p.iter().filter_map(Value::as_str).map(String::from).collect());
            let text = |key: &str| m.get(key).and_then(Value::as_str);
            let home = text("id").and_then(|id| id.parse().ok()).zip(text("cwd").map(String::from)).filter(|_| now.saturating_sub(seen) < KEEP_MS);
            if (perm.is_some() || home.is_some()) && now.saturating_sub(seen) < MODE_KEEP_MS {
                self.modes.insert(session.clone(), Mode { perm, home, seen, fresh: false });
            }
        }
        for (id, f) in self.facts.iter().filter(|(_, f)| !f.session.is_empty()) {
            let Some(row) = self.rows.get(id) else { continue };
            let perm = Some(f.perm.clone()).filter(|p| !p.is_empty());
            let home = Some((id.clone(), f.cwd.clone())).filter(|(_, cwd)| row.engine == "claude" && !cwd.trim().is_empty());
            if perm.is_some() || home.is_some() {
                self.modes.entry(f.session.clone()).or_insert_with(|| Mode { seen: row.seen, ..Default::default() }).fill(perm, home);
            }
        }
    }

    pub(super) fn absorb_modes(&mut self, old: SessionIdTable<Mode>) {
        for (session, m) in old {
            self.modes.entry(session).or_insert_with(|| Mode { seen: m.seen, ..Default::default() }).fill(m.perm, m.home);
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
            body["modes"] = Value::Object(self.modes.iter().map(|(s, m)| (s.clone(), m.saved())).collect());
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

    #[test]
    fn _7892_關掉的視窗_列忘掉了_是誰_在哪個資料夾還查得到_對不上或封存就不給() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let (me, other, renamed) = (test_id("甲"), test_id("乙"), test_id("甲的新代號"));
        let mut k = Known::load(&f, NOW);
        k.touch(&me, "甲", "claude", NOW);
        k.note_home("sid-1", &me, "D:/w");
        k.note_home("sid-2", &me, " ");
        k.note_home("", &me, "D:/w");
        k.save_if_dirty(&f, NOW).unwrap();
        k.forget(&me);
        k.save_if_dirty(&f, NOW).unwrap();
        let mut back = Known::load(&f, NOW + 6 * DAY);
        assert!(back.entries().is_empty(), "自動接回看的那一列照舊沒有了");
        assert_eq!(back.home_of("sid-1", &me).as_deref(), Some("D:/w"));
        assert_eq!(back.mode_of("sid-1"), None, "讀不到權限旗標的，不會變成記得沒帶旗標");
        assert_eq!(back.home_of("sid-1", &other), None, "別位不給");
        assert_eq!(back.home_of("sid-2", &me), None);
        back.rekey(&me, &renamed);
        assert_eq!((back.home_of("sid-1", &me), back.home_of("sid-1", &renamed).as_deref()), (None, Some("D:/w")), "換號跟著換");
        back.set_archived([renamed.clone()].into());
        assert_eq!(back.home_of("sid-1", &renamed), None, "封存的不給");
        assert_eq!(Known::load(&f, NOW + 7 * DAY).home_of("sid-1", &me), None, "七天沒看到就不給：可能講過話、對話檔被清掉了");
    }

    #[test]
    fn _7892_舊存檔沒記資料夾_從夥伴那一列補回來_只補_claude() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(KNOWN_FILE);
        let row = |engine: &str, session: &str| json!({ "name": "舊夥伴", "engine": engine, "seen": NOW, "session": session, "cwd": "D:/w", "asn_opened": true, "perm": [] });
        let partners = json!({ test_id("甲").to_string(): row("claude", "sid-c"), test_id("乙").to_string(): row("pi", "sid-p") });
        std::fs::write(&f, json!({ "version": 1, "partners": partners }).to_string()).unwrap();
        let k = Known::load(&f, NOW);
        assert_eq!(k.home_of("sid-c", &test_id("甲")).as_deref(), Some("D:/w"));
        assert_eq!(k.home_of("sid-p", &test_id("乙")), None);
    }
}
