//! #2479 C1d：讀回來怎麼併進目錄。讀不到與寫檔順序、接班與改名在 `tests/files.rs`。
//! 檔案一律在暫存資料夾。注意同一個陳述式裡不要拿兩次鎖。
mod files;

use super::*;
use crate::partner::bind::{Declared, DirectoryNote};
use crate::partner::directory::LoadState;
use crate::partner::id::SourceName;
use crate::partner::record::{Engine, Observation, Partner, ProcRef, TermId};
use serde_json::json;
use std::sync::RwLockWriteGuard;

const DIR: &str = PARTNER_DIRECTORY_FILE;
const SESS: &str = PARTNER_SESSIONS_FILE;
const S1: &str = "sess-0001";
const S2: &str = "sess-0002";

fn p(n: u64) -> PartnerId {
    format!("p_{n:020x}").parse().unwrap()
}

fn t(n: u64) -> PartnerId {
    format!("t_{n:020x}").parse().unwrap()
}

fn sid(text: &str) -> SessionId {
    text.parse().unwrap()
}

fn proc(pid: u32) -> ProcRef {
    ProcRef(pid, u64::from(pid) * 10_000)
}

fn obs(session: Option<&str>, pid: Option<u32>) -> Observation {
    Observation { name: SourceName::from("視窗".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: session.map(sid), process: pid.map(proc), terminal: None, worker_id: None }
}

fn directory_json(aliases: Value, partners: Value, sessions: Value) -> Value {
    json!({ "version": 1, "aliases": aliases, "partners": partners, "sessions": sessions })
}

fn sessions_json(pairs: &[(&str, &PartnerId)]) -> Value {
    let sessions: Map<String, Value> = pairs.iter().map(|(s, id)| (s.to_string(), json!({ "partner_id": id.to_string(), "seen": 1 }))).collect();
    json!({ "version": 1, "sessions": sessions })
}

struct Bench {
    d: PartnerDirectory,
    token: DirectoryToken,
    gen: u64,
    work: tempfile::TempDir,
}

impl Bench {
    /// 在這個資料夾上開一份目錄：領了世代、還沒 load
    fn at(work: tempfile::TempDir) -> Bench {
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        Bench { d, token, gen, work }
    }
    fn unloaded() -> Bench {
        Bench::at(tempfile::tempdir().unwrap())
    }
    /// 空資料夾、讀過了
    fn new() -> Bench {
        let b = Bench::unloaded();
        assert!(b.load(0).is_empty());
        b
    }
    fn claim(&mut self) {
        self.gen = self.d.claim_generation(&self.token);
    }
    fn load(&self, now: u64) -> Vec<(&'static str, LoadNote)> {
        self.d.load(&self.token, self.gen, self.work.path(), now)
    }
    fn save(&self, now: u64) -> Option<String> {
        self.d.save_if_dirty(&self.token, self.gen, self.work.path(), now)
    }
    fn go(&self, now: u64, round: Vec<Observation>) -> Vec<PartnerId> {
        self.d.ingest(&self.token, self.gen, round, now).expect("讀過的目前世代寫得進來")
    }
    fn one(&self, now: u64, o: Observation) -> PartnerId {
        self.go(now, vec![o]).remove(0)
    }
    fn state(&self) -> RwLockWriteGuard<'_, State> {
        self.d.state.write().unwrap()
    }
    fn row(&self, id: &PartnerId) -> Partner {
        self.d.get(id).expect("這一位在目錄裡")
    }
    /// 後台記得「這段對話是這一位」
    fn backend(&self, session: &str, id: &PartnerId) {
        self.state().store.record(session, &id.to_string(), 1);
    }
    /// 本機把這段對話記在誰名下
    fn owner(&self, session: &str) -> Option<PartnerId> {
        let state = self.state();
        let found = state.sessions.get(&sid(session)).map(|(id, _)| state.canon(id));
        found
    }
    /// 後台記的那一份
    fn stored(&self, session: &str) -> Option<String> {
        let found = self.state().store.get(session).map(String::from);
        found
    }
    fn path(&self, file: &str) -> std::path::PathBuf {
        self.work.path().join(file)
    }
    fn put(&self, file: &str, body: &Value) {
        std::fs::write(self.path(file), body.to_string()).unwrap();
    }
    fn saved(&self, file: &str) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.path(file)).unwrap()).unwrap()
    }
}

#[test]
fn _2479_c1_沒load不寫_load過期世代無效() {
    let mut b = Bench::new();
    b.backend(S1, &p(1));
    assert_eq!(b.one(10, obs(Some(S1), Some(1))), p(1), "前提");
    let old = b.gen;
    b.claim();
    {
        let mut st = b.state();
        st.store.record_local(S2, &p(2).to_string(), 15);
        assert!(st.dirty && st.disk.is_none(), "前提：有東西要存、新世代還沒讀");
    }
    assert_eq!(b.d.ingest(&b.token, b.gen, vec![obs(None, Some(2))], 20), None);
    assert_eq!(b.d.apply_backend(&b.token, b.gen, &[], 20), None);
    assert_eq!(b.save(20), None);
    assert!(!b.path(DIR).exists() && !b.path(SESS).exists());
    assert_eq!(b.state().rows.len(), 1);
    assert_eq!(b.d.backend_knew(&sid(S1)), None, "判定沒進去，不算同步過");
    // 過期世代的 load：什麼都不做、記一筆
    std::fs::write(b.path(DIR), "壞掉了{").unwrap();
    b.d.take_notes(&b.token);
    assert!(b.d.load(&b.token, old, b.work.path(), 30).is_empty());
    assert_eq!(b.d.take_notes(&b.token), [DirectoryNote::StaleWrite]);
    assert!(b.state().disk.is_none());
    assert_eq!(b.d.ingest(&b.token, b.gen, Vec::new(), 30), None, "沒有替目前世代讀");
    // 目前世代讀了才收寫入、才寫檔；舊世代照樣寫不了
    assert_eq!(b.load(40), [(DIR, LoadNote::Bad)]);
    let id = b.one(50, obs(Some(S1), Some(1)));
    assert!(b.d.apply_backend(&b.token, b.gen, &[(id.clone(), id)], 50).is_some());
    assert_eq!(b.d.save_if_dirty(&b.token, old, b.work.path(), 60), None);
    assert_eq!(std::fs::read_to_string(b.path(DIR)).unwrap(), "壞掉了{");
    assert!(!b.path(SESS).exists());
    assert_eq!(b.save(70), None);
    assert_eq!(b.saved(DIR)["version"], json!(1));
    assert!(b.saved(SESS)["sessions"][S1].is_object());
}

#[test]
fn _2479_c1_重讀_p記憶體優先_t讓給檔案記別名() {
    let mut b = Bench::new();
    b.backend(S1, &p(1));
    let mut mine = obs(Some(S1), Some(1));
    mine.name = SourceName::from("新名".to_string());
    let ids = b.go(10, vec![mine, obs(Some(S2), Some(5))]);
    assert_eq!(ids[0], p(1), "前提");
    let temp = ids[1].clone();
    assert!(temp.is_temporary(), "前提");
    assert_eq!(b.save(15), None);
    let partners = json!({
        (p(1).to_string()): { "engine": "claude", "display": "舊名", "raw": "舊名", "process": [9, 90_000], "seen": 3 },
        (p(2).to_string()): { "engine": "claude", "seen": 7 },
        (p(3).to_string()): { "engine": "claude", "session": S2, "seen": 6 },
    });
    let sessions = json!({ S1: { "partner_id": p(2).to_string(), "seen": 1 }, S2: { "partner_id": p(3).to_string(), "seen": 1 } });
    b.put(DIR, &directory_json(json!({}), partners, sessions));
    b.put(SESS, &sessions_json(&[(S1, &p(9))]));
    b.claim();
    b.d.take_notes(&b.token);
    assert!(!b.state().dirty, "前提");
    assert!(b.load(20).is_empty());
    // 記憶體裡的 p_ 優先：列、本機對話、後台記的那一份
    let kept = b.row(&p(1));
    assert_eq!((kept.display.to_string(), kept.process), ("新名".to_string(), Some(proc(1))));
    assert_eq!(b.owner(S1), Some(p(1)));
    assert_eq!(b.stored(S1), Some(p(1).to_string()));
    assert_eq!(b.row(&p(2)).presence, Presence::Offline { last_seen: 7 }, "缺的列補上、一律離線");
    // 暫時代號讓給檔案
    assert_eq!(b.d.canon(&temp), p(3));
    assert_eq!(b.owner(S2), Some(p(3)));
    let moved = b.row(&p(3));
    assert_eq!((moved.presence, moved.process), (Presence::Online, Some(proc(5))), "在線的那一列留下");
    assert_eq!(b.d.take_notes(&b.token), [DirectoryNote::Aliased { old: temp, new: p(3) }]);
    assert!(b.state().dirty);
    assert_eq!(b.go(30, vec![obs(Some(S1), Some(1)), obs(Some(S2), Some(5))]), [p(1), p(3)]);
}

/// 記憶體裡一個在線的暫時代號（四把鍵都有），換世代後讀到這份目錄檔；回（原代號, 讀完的正名）
fn reload_temporary(partners: Value, sessions: Value, judged: bool) -> (PartnerId, PartnerId) {
    let mut b = Bench::new();
    let mut o = obs(Some(S2), Some(5));
    o.terminal = Some(TermId("term".into()));
    o.worker_id = Some("w".into());
    let temp = b.one(10, o);
    if judged {
        b.state().set_alias(&temp, &temp);
    }
    b.put(DIR, &directory_json(json!({}), partners, sessions));
    b.claim();
    assert!(b.load(20).is_empty());
    let now = b.d.canon(&temp);
    (temp, now)
}

#[test]
fn _2479_c1_暫時代號讓位依序比四把鍵_被在線持有不併() {
    let keys = [
        (4, json!({ "engine": "claude", "session": S2 })),
        (3, json!({ "engine": "claude", "process": [5, 50_000] })),
        (2, json!({ "engine": "claude", "terminal": "term" })),
        (1, json!({ "engine": "claude", "worker_id": "w" })),
    ];
    for first in 0..keys.len() {
        let partners: Map<String, Value> = keys[first..].iter().map(|(n, entry)| (p(*n).to_string(), entry.clone())).collect();
        assert_eq!(reload_temporary(Value::Object(partners), json!({}), false).1, p(keys[first].0), "first={first}");
    }
    // 只寫在對話那一欄的也算對話，排在程序前面
    let partners = json!({ (p(3).to_string()): keys[1].1, (p(6).to_string()): { "engine": "claude" } });
    let sessions = json!({ S2: { "partner_id": p(6).to_string(), "seen": 1 } });
    assert_eq!(reload_temporary(partners, sessions, false).1, p(6));
    // 終端要引擎相同
    let (temp, now) = reload_temporary(json!({ (p(2).to_string()): { "engine": "codex", "terminal": "term" } }), json!({}), false);
    assert_eq!(now, temp);
    // 判定過的暫時代號不讓
    let (temp, now) = reload_temporary(json!({ (p(4).to_string()): keys[0].1 }), json!({}), true);
    assert_eq!(now, temp);
    // 那一位被另一個在線列拿著：不併；離線了才併
    let mut b = Bench::new();
    b.backend(S1, &p(4));
    let ids = b.go(10, vec![obs(Some(S1), Some(1)), obs(Some(S2), Some(5))]);
    let temp = ids[1].clone();
    assert_eq!(ids[0], p(4), "前提");
    b.put(DIR, &directory_json(json!({}), json!({ (p(4).to_string()): { "engine": "claude", "process": [5, 50_000] } }), json!({})));
    b.claim();
    b.load(20);
    assert_eq!(b.d.canon(&temp), temp);
    b.go(30, vec![obs(Some(S2), Some(5))]);
    b.claim();
    b.load(40);
    assert_eq!(b.d.canon(&temp), p(4));
    assert_eq!(b.row(&p(4)).presence, Presence::Online);
}

#[test]
fn _2479_c1_讀回的列拿不走記憶體的鍵() {
    let mut b = Bench::new();
    b.backend(S1, &p(1));
    let mut mine = obs(Some(S1), Some(1));
    mine.terminal = Some(TermId("term".into()));
    assert_eq!(b.one(10, mine), p(1), "前提");
    let stale = json!({ (p(2).to_string()): { "engine": "claude", "session": S1, "process": [1, 10_000], "terminal": "term" } });
    b.put(DIR, &directory_json(json!({}), stale, json!({})));
    b.claim();
    assert!(b.load(20).is_empty());
    let row = b.row(&p(2));
    assert_eq!((row.session, row.process, row.terminal), (None, None, None));
    assert_eq!(b.d.by_session(&sid(S1)), Some(p(1)));
    assert_eq!(b.d.by_process(proc(1)), Some(p(1)));
    assert_eq!(b.d.by_terminal(TermId("term".into())), Some(p(1)));
}

#[test]
fn _2479_c1_重讀不放回拿掉的出邊() {
    let mut b = Bench::new();
    b.backend(S1, &p(7));
    assert_eq!(b.one(10, obs(Some(S1), Some(7))), p(7), "前提");
    {
        let mut st = b.state();
        st.set_alias(&p(1), &p(2));
        st.set_alias(&p(1), &p(1)); // 後台改回來
        st.set_alias(&p(9), &p(10));
    }
    let aliases = json!({
        (p(1).to_string()): p(2).to_string(),
        (p(5).to_string()): p(6).to_string(),
        (p(7).to_string()): p(8).to_string(),
        (p(9).to_string()): p(11).to_string(),
    });
    b.put(DIR, &directory_json(aliases, json!({}), json!({})));
    b.claim();
    assert!(b.load(20).is_empty());
    assert_eq!(b.d.canon(&p(5)), p(6), "對照：其餘照放");
    assert_eq!(b.d.canon(&p(1)), p(1), "判定拿掉的出邊");
    assert_eq!(b.d.canon(&p(7)), p(7), "有列的代號");
    assert_eq!(b.d.canon(&p(9)), p(10), "記憶體已經有出邊");
}

#[test]
fn _2479_c1_重開讀回同一代號_含無對話與確定新() {
    let a = Bench::new();
    a.state().loaded = LoadState { complete: true, directory_file_missing: false };
    a.backend(S1, &p(1));
    let round = || {
        let mut known = obs(Some(S1), Some(1));
        known.name = SourceName::from("甲".to_string());
        let mut term = obs(None, None);
        term.name = SourceName::from("乙".to_string());
        term.terminal = Some(TermId("term".into()));
        let mut worker = obs(None, None);
        worker.name = SourceName::from("丙".to_string());
        worker.engine = Engine("acp".into());
        worker.worker_id = Some("w".into());
        vec![known, term, worker]
    };
    let ids = a.go(10, round());
    a.go(20, round().into_iter().take(2).collect());
    a.state().set_alias(&t(5), &p(1));
    assert_eq!(a.save(30), None);
    let before: Vec<Partner> = ids.iter().map(|id| a.row(id)).collect();
    let b = Bench::at(a.work);
    assert!(b.load(40).is_empty());
    for (was, seen) in before.iter().zip([30, 30, 20]) {
        let now = b.row(&was.id);
        assert_eq!((&now.engine, &now.session, now.process, &now.terminal), (&was.engine, &was.session, was.process, &was.terminal));
        assert_eq!(now.display.to_string(), was.display.to_string());
        assert_eq!(now.presence, Presence::Offline { last_seen: seen });
    }
    let raw: Vec<String> = ids.iter().filter_map(|id| b.d.wire_name(id)).map(|name| name.to_string()).collect();
    assert_eq!(raw, ["甲", "乙", "丙"]);
    assert_eq!(b.d.canon(&t(5)), p(1));
    assert_eq!(b.owner(S1), Some(p(1)));
    let worker = b.state().workers.get(&(Engine("acp".into()), "w".to_string())).cloned();
    assert_eq!(worker, Some(ids[2].clone()));
    assert_eq!(b.d.declared(&ids[1], 40), Declared::New);
    assert_eq!(b.d.declared(&ids[2], 40), Declared::New);
    {
        let st = b.state();
        assert!(st.loaded.complete && !st.loaded.directory_file_missing);
    }
    let mut again = round();
    again.reverse();
    let mut want = ids.clone();
    want.reverse();
    assert_eq!(b.go(50, again), want);
}
