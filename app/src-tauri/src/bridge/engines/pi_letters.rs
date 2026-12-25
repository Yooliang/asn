use super::pi::{inbox_dir, windows_dir, write_inbox_file};
use super::LetterSeen;
use crate::bridge::roster::valid_sid;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const LETTERS_EXT: u64 = 4;

fn read(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn ext_of(home: &Path, sid: &str) -> u64 {
    read(&windows_dir(home).join(format!("{sid}.json"))).and_then(|v| v["ext"].as_u64()).unwrap_or(0)
}

pub fn reports_letters(home: &Path, sid: &str) -> bool {
    valid_sid(sid) && ext_of(home, sid) >= LETTERS_EXT
}

fn files(home: &Path, sid: &str, id: &str) -> Option<(PathBuf, PathBuf)> {
    let dir = inbox_dir(home).join(sid);
    (valid_sid(sid) && valid_sid(id)).then(|| (dir.join(format!("{id}.json")), dir.join("done").join(format!("{id}.json"))))
}

pub fn letter_seen(home: &Path, sid: &str, id: &str, open: bool, alive: impl Fn(u32) -> bool) -> Option<LetterSeen> {
    let (spool, done) = files(home, sid, id)?;
    if done.exists() {
        let receipt = read(&done)?;
        let here = match receipt["pid"].as_u64().and_then(|p| u32::try_from(p).ok()) {
            Some(pid) => alive(pid),
            None => open,
        };
        return Some(match receipt["step"].as_str() {
            Some("over") => LetterSeen::Over,
            Some("back") => LetterSeen::Cut,
            Some("in") if here => LetterSeen::Entered { ran: receipt["ran"] == true },
            Some(_) => LetterSeen::Cut,
            None if receipt["ledger"] != true || ext_of(home, sid) < LETTERS_EXT => LetterSeen::Over,
            None if here => LetterSeen::Entered { ran: true },
            None => LetterSeen::Cut,
        });
    }
    if spool.exists() && (open || std::fs::remove_file(&spool).is_err()) {
        return Some(LetterSeen::Queued);
    }
    Some(LetterSeen::Cut)
}

pub fn spool_letter(home: &Path, sid: &str, id: &str, to: &str, text: &str, now_ms: u64) -> Result<(), String> {
    let (_, done) = files(home, sid, id).ok_or("這封信的資料不完整，沒有送出")?;
    if let Err(e) = std::fs::remove_file(&done) {
        if done.exists() {
            return Err(format!("清不掉上次的收信紀錄：{e}"));
        }
    }
    write_inbox_file(home, sid, id, text.len(), json!({ "v": 1, "id": id, "to": to, "text": text, "at": now_ms, "ledger": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;

    struct Desk {
        home: tempfile::TempDir,
        vector: Value,
        sid: String,
        id: String,
    }

    impl Desk {
        fn new(ext: u64) -> Desk {
            let vector: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/letter-report.json")).unwrap();
            let pi = vector["pi"].clone();
            let (sid, id) = (pi["sid"].as_str().unwrap().to_string(), pi["id"].as_str().unwrap().to_string());
            let home = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(windows_dir(home.path())).unwrap();
            std::fs::write(windows_dir(home.path()).join(format!("{sid}.json")), json!({ "ext": ext }).to_string()).unwrap();
            Desk { home, vector: pi, sid, id }
        }

        fn files(&self) -> (PathBuf, PathBuf) {
            files(self.home.path(), &self.sid, &self.id).unwrap()
        }

        fn put_done(&self, v: &Value) {
            let done = self.files().1;
            std::fs::create_dir_all(done.parent().unwrap()).unwrap();
            std::fs::write(done, v.to_string()).unwrap();
        }

        fn seen(&self, open: bool, live: u32) -> LetterSeen {
            letter_seen(self.home.path(), &self.sid, &self.id, open, |p| p == live).unwrap()
        }

        fn spool(&self) {
            spool_letter(self.home.path(), &self.sid, &self.id, "pi-demo", self.vector["spool"]["followed"]["text"].as_str().unwrap(), NOW).unwrap();
        }
    }

    #[test]
    fn _5162_放給擴充的那一份和擴充吃的樣本逐字相同_舊的那一種也沒變() {
        let d = Desk::new(LETTERS_EXT);
        let read = || -> Value { serde_json::from_str(&std::fs::read_to_string(d.files().0).unwrap()).unwrap() };
        d.spool();
        assert_eq!(read(), d.vector["spool"]["followed"]);
        super::super::pi::write_inbox(d.home.path(), &d.sid, &d.id, "pi-demo", d.vector["spool"]["plain"]["text"].as_str().unwrap(), NOW).unwrap();
        assert_eq!(read(), d.vector["spool"]["plain"]);
    }

    #[test]
    fn _5162_收據怎麼讀_做完_做到一半_還沒開始_退回() {
        let d = Desk::new(LETTERS_EXT);
        for (name, live, gone) in [
            ("waiting", LetterSeen::Entered { ran: false }, LetterSeen::Cut),
            ("running", LetterSeen::Entered { ran: true }, LetterSeen::Cut),
            ("over", LetterSeen::Over, LetterSeen::Over),
            ("back", LetterSeen::Cut, LetterSeen::Cut),
        ] {
            d.put_done(&d.vector["receipts"][name]);
            assert_eq!((d.seen(false, 7), d.seen(true, 8)), (live, gone), "{name}：看寫收據的那個程序還在不在");
        }
        d.put_done(&d.vector["spool"]["plain"]);
        assert_eq!(d.seen(true, 7), LetterSeen::Over, "開關打開以前收過的算做完");
        d.put_done(&d.vector["spool"]["followed"]);
        assert_eq!((d.seen(true, 7), d.seen(false, 7)), (LetterSeen::Entered { ran: true }, LetterSeen::Cut), "剛拿走、收據還沒寫");
        let old = Desk::new(LETTERS_EXT - 1);
        old.put_done(&old.vector["spool"]["followed"]);
        assert_eq!(old.seen(true, 7), LetterSeen::Over, "換回舊擴充：交進去就算");
    }

    #[test]
    fn _5162_還沒拿走視窗就沒了_先收回那一份才能重給_重給時舊收據不擋() {
        let d = Desk::new(LETTERS_EXT);
        d.spool();
        assert_eq!(d.seen(true, 7), LetterSeen::Queued);
        assert_eq!(d.seen(false, 7), LetterSeen::Cut);
        assert!(!d.files().0.exists(), "收回來了，舊視窗再開也不會又做一次");
        assert_eq!(d.seen(true, 7), LetterSeen::Cut);
        d.put_done(&d.vector["receipts"]["running"]);
        d.spool();
        assert_eq!((d.files().1.exists(), d.seen(true, 7)), (false, LetterSeen::Queued));
    }
}
