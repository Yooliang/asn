use super::pi::{inbox_dir, kept_aside, windows_dir, write_inbox_file};
use super::LetterSeen;
use crate::bridge::roster::valid_sid;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const LETTERS_EXT: u64 = 6;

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

pub fn letter_seen(home: &Path, sid: &str, id: &str, open: bool, alive: impl Fn(u32, u64) -> bool) -> Option<LetterSeen> {
    let (spool, done) = files(home, sid, id)?;
    if !done.exists() && kept_aside(home, sid, id, open) {
        return Some(LetterSeen::Queued);
    }
    let seen = seen_in(&spool, &done, open, ext_of(home, sid), alive)?;
    if seen == LetterSeen::Cut {
        clear(&done).ok()?;
    }
    Some(seen)
}

fn clear(done: &Path) -> std::io::Result<()> {
    std::fs::remove_file(done).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
}

fn seen_in(spool: &Path, done: &Path, open: bool, ext: u64, alive: impl Fn(u32, u64) -> bool) -> Option<LetterSeen> {
    let waiting = spool.exists();
    if done.exists() {
        let Ok(receipt) = serde_json::from_slice::<Value>(&std::fs::read(done).ok()?) else { return Some(LetterSeen::Cut) };
        let here = match receipt["pid"].as_u64().and_then(|p| u32::try_from(p).ok()) {
            Some(pid) => alive(pid, receipt["at"].as_u64().unwrap_or(u64::MAX)),
            None => open,
        };
        return Some(match receipt["step"].as_str() {
            Some("over") => LetterSeen::Over,
            Some("back") => LetterSeen::Cut,
            Some("in") if here => LetterSeen::Entered { ran: receipt["ran"] == true },
            Some(_) => LetterSeen::Cut,
            None if receipt["ledger"] != true || ext < LETTERS_EXT => LetterSeen::Over,
            None if here => LetterSeen::Entered { ran: true },
            None => LetterSeen::Cut,
        });
    }
    if waiting && (open || std::fs::remove_file(spool).is_err()) {
        return Some(LetterSeen::Queued);
    }
    Some(LetterSeen::Cut)
}

pub fn spool_letter(home: &Path, sid: &str, id: &str, to: &str, text: &str, now_ms: u64) -> Result<(), String> {
    let (_, done) = files(home, sid, id).ok_or_else(|| crate::i18n::text("zh-Hant", "mail.letter_incomplete", &[]))?;
    clear(&done).map_err(|e| crate::i18n::text("zh-Hant", "mail.receipt_stuck", &[("why", &e.to_string())]))?;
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
            letter_seen(self.home.path(), &self.sid, &self.id, open, |p, _| p == live).unwrap()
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

    #[test]
    fn _5162_算做到一半要重給時_舊收據一起收掉_開關關回去或換回舊版也收得到() {
        let d = Desk::new(LETTERS_EXT);
        for name in ["back", "running", "waiting"] {
            d.put_done(&d.vector["receipts"][name]);
            assert_eq!((d.seen(false, 8), d.files().1.exists()), (LetterSeen::Cut, false), "{name}");
            super::super::pi::write_inbox(d.home.path(), &d.sid, &d.id, "pi-demo", "嗨", NOW).unwrap();
            assert!(d.files().0.exists(), "{name}：照舊的寫法真的放進收件匣");
            std::fs::remove_file(d.files().0).unwrap();
        }
        d.put_done(&d.vector["receipts"]["over"]);
        assert_eq!((d.seen(false, 8), d.files().1.exists()), (LetterSeen::Over, true), "做完的收據留著");
    }

    #[test]
    fn _1917_換班時先留著的信_算還沒拿走_不重給也不算失敗_沒人接才收回() {
        use super::super::pi::{hold_inbox, mail_goes_to, release_inbox, settle_held};
        let d = Desk::new(LETTERS_EXT);
        let home = d.home.path();
        let kept = inbox_dir(home).join(&d.sid).join("held").join(format!("{}.json", d.id));
        d.spool();
        assert_eq!(hold_inbox(home, &d.sid).unwrap(), 1);
        assert_eq!((d.seen(true, 7), d.seen(false, 7), kept.exists()), (LetterSeen::Queued, LetterSeen::Queued, true), "換班中，舊視窗關了也不當成不見了");
        std::fs::remove_file(&kept).unwrap();
        d.spool();
        assert_eq!((kept.exists(), d.files().0.exists()), (true, false), "換班中才到的也先留著");
        mail_goes_to(home, &d.sid, Some("next-1")).unwrap();
        release_inbox(home, &d.sid);
        assert_eq!(d.seen(true, 7), LetterSeen::Queued, "視窗還在，等一下就放回去");
        assert_eq!(settle_held(home, |s| s == "next-1").unwrap(), 1);
        assert_eq!(letter_seen(home, "next-1", &d.id, true, |_, _| true), Some(LetterSeen::Queued), "跟著信到接手的那邊，不再放第二份");
        assert_eq!(d.seen(false, 7), LetterSeen::Cut);
        d.spool();
        hold_inbox(home, &d.sid).unwrap();
        release_inbox(home, &d.sid);
        assert_eq!((d.seen(false, 7), kept.exists()), (LetterSeen::Cut, false), "沒有人接：收回這一份才重給，不會又做一次");
    }

    #[test]
    fn _5162_看到一半_pi_剛好拿走_不當成不見了() {
        let d = Desk::new(LETTERS_EXT);
        let (spool, done) = d.files();
        std::fs::create_dir_all(done.parent().unwrap()).unwrap();
        for round in 0..300 {
            d.spool();
            let moved = std::sync::atomic::AtomicBool::new(false);
            std::thread::scope(|s| {
                s.spawn(|| {
                    std::fs::rename(&spool, &done).unwrap();
                    moved.store(true, std::sync::atomic::Ordering::SeqCst);
                });
                while !moved.load(std::sync::atomic::Ordering::SeqCst) {
                    assert_ne!(seen_in(&spool, &done, true, LETTERS_EXT, |_, _| true), Some(LetterSeen::Cut), "第 {round} 次");
                }
            });
        }
    }

    #[test]
    fn _5162_收據是空的或壞掉_那是當機留下的_重給() {
        let d = Desk::new(LETTERS_EXT);
        for text in [&b""[..], b"{\"v\":1,", b"\0\0\0\0", b"\xff\xfe\x80"] {
            d.put_done(&json!({}));
            std::fs::write(d.files().1, text).unwrap();
            assert_eq!(d.seen(true, 7), LetterSeen::Cut, "{text:?}");
        }
    }

    #[test]
    fn _5162_程序編號被別的程式拿去用_不當成還在做() {
        let (me, now) = (std::process::id(), crate::heartbeat::now_ms());
        assert!(super::super::pi::wrote_it(me, now));
        assert!(!super::super::pi::wrote_it(me, now - 86_400_000), "收據比這個程序開始的時間還早");
    }
}
