//! 目錄檔的讀寫（#2479）。
use super::*;
use crate::partner::id::SourceName;
use crate::partner::record::Observation;
use serde_json::json;
use std::path::PathBuf;

const S1: &str = "sess-0001";
const OLD: &str = "p_0000000000000000000a";

/// 一份領了世代、放在自己暫存資料夾的目錄
struct Bridge {
    d: PartnerDirectory,
    token: DirectoryToken,
    gen: u64,
}

impl Bridge {
    fn new() -> Bridge {
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        Bridge { d, token, gen }
    }
    fn load(&self, work: &Path, now: u64) -> Vec<(&'static str, LoadNote)> {
        self.d.load(&self.token, self.gen, work, now)
    }
    fn go(&self, now: u64, o: Observation) -> Option<PartnerId> {
        self.d.ingest(&self.token, self.gen, vec![o], now).map(|mut ids| ids.remove(0))
    }
    fn save(&self, work: &Path, now: u64) -> Option<String> {
        self.d.save_if_dirty(&self.token, self.gen, work, now)
    }
}

fn obs() -> Observation {
    Observation { name: SourceName::from("視窗".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: None, terminal: None, worker_id: None }
}

fn by_session() -> Observation {
    Observation { session: Some(S1.parse().unwrap()), ..obs() }
}

fn directory_file(work: &Path) -> PathBuf {
    work.join(PARTNER_DIRECTORY_FILE)
}

fn write_old(work: &Path) {
    let body = json!({ "version": 1, "sessions": { S1: { "partner_id": OLD, "seen": 1_000 } } });
    std::fs::write(work.join(PARTNER_SESSIONS_FILE), body.to_string()).unwrap();
}

#[test]
fn _2479_store_重開後每一把鍵都認得同一位_列讀回來是離線() {
    let work = tempfile::tempdir().unwrap();
    let all = || [
        by_session(),
        Observation { process: Some(ProcRef(7, 70_000)), ..obs() },
        Observation { terminal: Some(TermId("t1".into())), ..obs() },
        Observation { worker_id: Some("w1".into()), ..obs() },
    ];
    let full = Observation { session: all()[0].session.clone(), process: all()[1].process, terminal: all()[2].terminal.clone(), worker_id: all()[3].worker_id.clone(), ..obs() };
    let first = Bridge::new();
    assert!(first.load(work.path(), 10).is_empty());
    let id = first.go(10, full).unwrap();
    assert_eq!(first.save(work.path(), 20), None);
    for one in all() {
        let again = Bridge::new();
        assert!(again.load(work.path(), 30).is_empty());
        let row = again.d.get(&id).expect("列讀回來了");
        assert_eq!(row.presence, Presence::Offline { last_seen: 20 });
        assert_eq!(row.display.to_string(), "視窗");
        assert_eq!(again.go(40, one), Some(id.clone()));
    }
}

#[test]
fn _2479_store_沒東西不建檔_沒讀過不寫() {
    let work = tempfile::tempdir().unwrap();
    let b = Bridge::new();
    assert_eq!(b.save(work.path(), 10), None);
    assert_eq!(b.go(10, by_session()), None, "沒讀過不發代號");
    b.load(work.path(), 10);
    assert_eq!(b.save(work.path(), 10 + REFRESH_SAVE_MS), None);
    assert!(!directory_file(work.path()).exists());
}

#[test]
fn _2479_store_沒有目錄檔接舊對照檔的號_有了就不再看舊檔() {
    let work = tempfile::tempdir().unwrap();
    write_old(work.path());
    let b = Bridge::new();
    assert!(b.load(work.path(), 2_000).is_empty());
    assert_eq!(b.save(work.path(), 2_000), None);
    assert!(directory_file(work.path()).exists(), "接到的號要存下來");
    std::fs::remove_file(work.path().join(PARTNER_SESSIONS_FILE)).unwrap();
    let again = Bridge::new();
    assert!(again.load(work.path(), 3_000).is_empty());
    assert_eq!(again.go(3_000, by_session()).map(|p| p.to_string()), Some(OLD.to_string()));
}

#[test]
fn _2479_store_壞檔回報_接舊號_蓋掉() {
    let work = tempfile::tempdir().unwrap();
    write_old(work.path());
    std::fs::write(directory_file(work.path()), "{ 壞掉").unwrap();
    let b = Bridge::new();
    assert_eq!(b.load(work.path(), 2_000), [(PARTNER_DIRECTORY_FILE, LoadNote::Bad)]);
    assert_eq!(b.go(2_000, by_session()).map(|p| p.to_string()), Some(OLD.to_string()));
    assert_eq!(b.save(work.path(), 2_000), None);
    assert!(Bridge::new().load(work.path(), 3_000).is_empty(), "蓋成好的了");
}

#[test]
fn _2479_store_較新版本不發代號也不覆寫() {
    let work = tempfile::tempdir().unwrap();
    let newer = json!({ "version": 2, "whatever": [] }).to_string();
    std::fs::write(directory_file(work.path()), &newer).unwrap();
    let b = Bridge::new();
    assert_eq!(b.load(work.path(), 10), [(PARTNER_DIRECTORY_FILE, LoadNote::UnknownVersion(2))]);
    assert!(b.load(work.path(), 20).is_empty(), "同一世代只回報一次");
    assert_eq!(b.go(20, by_session()), None);
    assert_eq!(b.save(work.path(), 20 + REFRESH_SAVE_MS), None);
    assert_eq!(std::fs::read_to_string(directory_file(work.path())).unwrap(), newer);
}

/// 讓一個路徑「在但讀不到」：放一個同名資料夾
fn block(path: &Path) {
    std::fs::create_dir(path).unwrap();
}

#[test]
fn _2479_store_暫時讀不到不發代號_讀到了照檔裡的號() {
    for file in [PARTNER_DIRECTORY_FILE, PARTNER_SESSIONS_FILE] {
        let work = tempfile::tempdir().unwrap();
        block(&work.path().join(file));
        let b = Bridge::new();
        let notes = b.load(work.path(), 10);
        assert!(matches!(&notes[..], [(f, LoadNote::Unreadable(_))] if *f == file), "{notes:?}");
        assert!(b.load(work.path(), 20).is_empty(), "一直讀不到只回報第一次");
        assert_eq!(b.go(20, by_session()), None, "{file}");
        assert_eq!(b.save(work.path(), 20 + REFRESH_SAVE_MS), None);
        std::fs::remove_dir(work.path().join(file)).unwrap();
        write_old(work.path());
        assert!(b.load(work.path(), 30).is_empty());
        assert_eq!(b.go(30, by_session()).map(|p| p.to_string()), Some(OLD.to_string()));
    }
}

#[test]
fn _2479_store_壞一筆只略過那一筆() {
    let work = tempfile::tempdir().unwrap();
    let body = json!({
        "version": 1,
        "partners": { OLD: { "engine": "claude" }, "小明": { "engine": "claude" }, "p_0000000000000000000b": 5 },
        "sessions": { S1: { "partner_id": OLD, "seen": 1 }, "短": { "partner_id": OLD, "seen": 1 }, "sess-0002": { "partner_id": "小華", "seen": 1 } },
        "workers": [ { "engine": "acp", "worker_id": "w", "partner_id": OLD }, { "engine": "acp" } ]
    });
    std::fs::write(directory_file(work.path()), body.to_string()).unwrap();
    let b = Bridge::new();
    assert_eq!(b.load(work.path(), 10), [(PARTNER_DIRECTORY_FILE, LoadNote::SkippedEntries(5))]);
    let st = b.d.read();
    assert_eq!((st.rows.len(), st.sessions.len(), st.workers.len()), (1, 1, 1));
}

#[test]
fn _2479_store_寫不進去只回報一次_之後補寫() {
    let work = tempfile::tempdir().unwrap();
    let b = Bridge::new();
    b.load(work.path(), 10);
    let id = b.go(10, by_session()).unwrap();
    block(&directory_file(work.path()));
    assert!(b.save(work.path(), 20).is_some_and(|e| e.starts_with(PARTNER_DIRECTORY_FILE)));
    assert_eq!(b.save(work.path(), 30), None);
    std::fs::remove_dir(directory_file(work.path())).unwrap();
    assert_eq!(b.save(work.path(), 40), None);
    let again = Bridge::new();
    again.load(work.path(), 50);
    assert!(again.d.get(&id).is_some());
}

#[test]
fn _2479_store_舊世代讀寫都不動() {
    let work = tempfile::tempdir().unwrap();
    write_old(work.path());
    let b = Bridge::new();
    b.d.claim_generation(&b.token);
    assert!(b.load(work.path(), 10).is_empty());
    assert!(b.d.read().sessions.is_empty());
    assert_eq!(b.save(work.path(), 10), None);
    assert!(!directory_file(work.path()).exists());
}
