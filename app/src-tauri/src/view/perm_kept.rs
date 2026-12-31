use super::{Track, Tracker};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FILE: &str = "asked-boxes.json";
const FILE_OPTS: crate::settings::atomic::Opts = crate::settings::atomic::STATE;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Row {
    slot: String,
    hash: String,
    id: Option<String>,
    sends: u32,
    quiet: bool,
    #[serde(default)]
    quiet_refused: bool,
    until: u64,
    needs_key: bool,
}

pub(crate) struct Kept {
    file: PathBuf,
    saved: Vec<Row>,
}

fn read(file: &Path) -> Vec<Row> {
    std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn rows(tracker: &Tracker) -> Vec<Row> {
    let row = |(slot, t): (&String, &Track)| {
        let id = t.id.clone();
        if id.is_none() && !t.quiet_refused {
            return None;
        }
        let needs_key = id.as_deref().is_some_and(|id| tracker.login_keys.has(id));
        Some(Row { slot: slot.clone(), hash: t.hash.clone(), needs_key, id, sends: t.sends, quiet: t.quiet, quiet_refused: t.quiet_refused, until: t.next_try_ms })
    };
    let mut out: Vec<Row> = tracker.tracks.iter().filter_map(row).collect();
    out.sort_by(|a, b| a.slot.cmp(&b.slot));
    out
}

impl Kept {
    pub(crate) fn load(data_dir: &Path) -> (Kept, Tracker) {
        let file = data_dir.join(FILE);
        let saved = read(&file);
        let mut tracker = Tracker::default();
        for r in &saved {
            if r.needs_key {
                tracker.withdraw.extend(r.id.clone());
            } else {
                let t = Track { id: r.id.clone(), sends: r.sends, quiet: r.quiet, quiet_refused: r.quiet_refused, next_try_ms: r.until, restored: true, ..Track::new(&r.hash) };
                tracker.tracks.insert(r.slot.clone(), t);
            }
        }
        (Kept { file, saved }, tracker)
    }

    pub(crate) fn save(&mut self, tracker: &Tracker) {
        let now = rows(tracker);
        if now == self.saved {
            return;
        }
        let Ok(text) = serde_json::to_string(&now) else { return };
        match crate::settings::atomic::write(&self.file, text.as_bytes(), FILE_OPTS) {
            Ok(()) => self.saved = now,
            Err(e) => elog!("送到手機的選項框沒存下來，重開後要等過期才會重問：{e}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::perm_remote::{Action, ABSENT_GRACE, MAX_SENDS, REQ_TTL_MS, RESTORE_GRACE};

    const NOW: u64 = 1_000_000;

    fn asked(dir: &Path) -> Vec<(String, String)> {
        let o = vec![("甲".to_string(), "h1".to_string())];
        let (mut kept, mut t) = Kept::load(dir);
        assert_eq!(t.plan(&o, NOW).len(), 1);
        t.created("甲", "r1", NOW);
        kept.save(&t);
        o
    }

    #[test]
    fn 重開後框還是同一個_不重建_手機原本那筆照樣領得到() {
        let d = tempfile::tempdir().unwrap();
        let o = asked(d.path());
        let (mut kept, mut t) = Kept::load(d.path());
        assert!(t.has_active(), "一開起來就會去領");
        assert_eq!(t.plan(&o, NOW + 20_000), vec![], "不再建一筆，也就不多推播一次");
        assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())), "重開那段時間按的也算");
        kept.save(&t);
        let (_, t) = Kept::load(d.path());
        assert!(!t.has_active(), "答過的不留");
    }

    #[test]
    fn 剛開起來還沒讀到視窗_等久一點才當作框不在了() {
        let d = tempfile::tempdir().unwrap();
        let o = asked(d.path());
        let (_, mut t) = Kept::load(d.path());
        for i in 1..RESTORE_GRACE {
            assert_eq!(t.plan(&[], NOW + u64::from(i) * 3000), vec![], "第 {i} 輪");
        }
        assert_eq!(t.plan(&[], NOW + 90_000), vec![Action::Cancel { id: "r1".into() }]);
        let (_, mut t) = Kept::load(d.path());
        assert_eq!(t.plan(&o, NOW + 3000), vec![]);
        for i in 1..ABSENT_GRACE {
            assert_eq!(t.plan(&[], NOW + 3000 + u64::from(i) * 3000), vec![]);
        }
        assert_eq!(t.plan(&[], NOW + 20_000), vec![Action::Cancel { id: "r1".into() }], "看到過一次之後照平常的規則");
    }

    #[test]
    fn 重開時已經過期_重發一筆_次數接著算() {
        let d = tempfile::tempdir().unwrap();
        let o = asked(d.path());
        let (mut kept, mut t) = Kept::load(d.path());
        assert_eq!(t.plan(&o, NOW + REQ_TTL_MS).len(), 1);
        t.created("甲", "r2", NOW + REQ_TTL_MS);
        kept.save(&t);
        assert_eq!(read(&d.path().join(FILE))[0].sends, 2);
    }

    #[test]
    fn 後台不認得不推播的_重開幾次都不再推播() {
        let d = tempfile::tempdir().unwrap();
        let o = asked(d.path());
        let (mut kept, mut t) = Kept::load(d.path());
        t.plan(&o, NOW);
        t.created_quiet("甲", "q", NOW, false);
        kept.save(&t);
        for k in 1..4 {
            let (mut kept, mut t) = Kept::load(d.path());
            assert_eq!(t.plan(&o, NOW + REQ_TTL_MS * k), vec![], "第 {k} 次重開");
            assert!(!t.has_active(), "過期的不再去領");
            kept.save(&t);
            assert_eq!(read(&d.path().join(FILE))[0].sends, MAX_SENDS);
        }
        let (mut kept, mut t) = Kept::load(d.path());
        for i in 0..RESTORE_GRACE {
            assert_eq!(t.plan(&[], NOW + REQ_TTL_MS * 4 + u64::from(i) * 3000), vec![], "框不在了，沒有東西要撤回");
        }
        kept.save(&t);
        assert_eq!(read(&d.path().join(FILE)), vec![], "框結束了就不留");
    }

    #[test]
    fn 要用鑰匙解回答的_重開後作廢一次() {
        let d = tempfile::tempdir().unwrap();
        let row = Row { slot: "甲".into(), hash: "h1".into(), id: Some("r1".into()), sends: 1, quiet: false, quiet_refused: false, until: NOW, needs_key: true };
        std::fs::write(d.path().join(FILE), serde_json::to_string(&[row]).unwrap()).unwrap();
        let (_, mut t) = Kept::load(d.path());
        assert!(!t.has_active());
        assert_eq!(t.plan(&[], NOW), vec![Action::Cancel { id: "r1".into() }]);
        assert_eq!(t.plan(&[], NOW), vec![]);
    }

    #[test]
    fn 檔案壞了當作沒有_沒變就不重寫() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(FILE), "{壞掉").unwrap();
        let (mut kept, t) = Kept::load(d.path());
        assert!(!t.has_active());
        kept.save(&t);
        assert_eq!(std::fs::read_to_string(d.path().join(FILE)).unwrap(), "{壞掉", "沒有東西要存，不動檔案");
    }
}
