//! #2479 C1b：綁定。世代在 `tests/generation.rs`，清理、事件與守門在 `tests/cleanup.rs`，
//! 接替宣告與「確定新的」在 `tests/successor.rs`，後台判定與查詢（C1c）在 `tests/verdict.rs`。
mod cleanup;
mod generation;
mod successor;
mod verdict;

use super::*;
use crate::partner::directory::LoadState;
use crate::partner::id::SourceName;
use crate::partner::record::{Engine, Partner, Presence, TermId};

const S1: &str = "sess-0001";
const S2: &str = "sess-0002";
const S9: &str = "sess-0009";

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

/// 一筆什麼鍵都沒有的觀察
fn obs() -> Observation {
    Observation { name: SourceName::from("視窗".to_string()), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: None, terminal: None, worker_id: None }
}

trait With: Sized {
    fn with_session(self, s: &str) -> Self;
    fn with_pid(self, pid: u32) -> Self;
    fn with_proc(self, process: ProcRef) -> Self;
    fn with_term(self, term: &str) -> Self;
    fn with_worker(self, worker: &str) -> Self;
    fn with_engine(self, engine: &str) -> Self;
    fn with_name(self, shown: &str) -> Self;
}

impl With for Observation {
    fn with_session(mut self, s: &str) -> Self {
        self.session = Some(sid(s));
        self
    }
    fn with_pid(self, pid: u32) -> Self {
        self.with_proc(proc(pid))
    }
    fn with_proc(mut self, process: ProcRef) -> Self {
        self.process = Some(process);
        self
    }
    fn with_term(mut self, term: &str) -> Self {
        self.terminal = Some(TermId(term.into()));
        self
    }
    fn with_worker(mut self, worker: &str) -> Self {
        self.worker_id = Some(worker.into());
        self
    }
    fn with_engine(mut self, engine: &str) -> Self {
        self.engine = Engine(engine.into());
        self
    }
    fn with_name(mut self, shown: &str) -> Self {
        self.name = SourceName::from(shown.to_string());
        self
    }
}

/// 一份領了世代的目錄。注意同一個陳述式裡不要拿兩次鎖
struct Dir {
    d: PartnerDirectory,
    token: DirectoryToken,
    gen: u64,
}

impl Dir {
    fn new() -> Dir {
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        let dir = Dir { d, token, gen };
        dir.load(gen);
        dir
    }
    /// 本世代要先 load 才寫得進去：讀一個空資料夾。載入狀態照舊歸零，要不要「完整」由各測試自己設
    fn load(&self, gen: u64) {
        let work = tempfile::tempdir().unwrap();
        assert!(self.d.load(&self.token, gen, work.path(), 0).is_empty(), "前提：空資料夾沒有要記的事");
        self.state().loaded = Default::default();
    }
    fn go(&self, now: u64, round: Vec<Observation>) -> Vec<PartnerId> {
        self.d.ingest(&self.token, self.gen, round, now).expect("目前世代寫得進來")
    }
    fn one(&self, now: u64, o: Observation) -> PartnerId {
        self.go(now, vec![o]).remove(0)
    }
    fn expect(&self, key: SuccessorKey, partner: &PartnerId, until: u64) -> bool {
        self.d.expect_successor(&self.token, self.gen, key, partner.clone(), until)
    }
    fn notes(&self) -> Vec<DirectoryNote> {
        self.d.take_notes(&self.token)
    }
    fn state(&self) -> RwLockWriteGuard<'_, State> {
        self.d.state.write().unwrap()
    }
    /// 後台記得「這段對話是這一位」
    fn backend(&self, session: &str, partner: &PartnerId) {
        self.state().store.record(session, &partner.to_string(), 1);
    }
    /// 本機把這段對話記在誰名下
    fn owner(&self, session: &str) -> Option<PartnerId> {
        let found = self.state().sessions.get(&sid(session)).map(|(p, _)| p.clone());
        found
    }
    fn worker(&self, engine: &str, key: &str) -> Option<PartnerId> {
        let found = self.state().workers.get(&(Engine(engine.into()), key.to_string())).cloned();
        found
    }
    fn row(&self, id: &PartnerId) -> Partner {
        self.d.get(id).expect("這一位在目錄裡")
    }
}

/// 去掉註解的原始碼
fn source(text: &str) -> String {
    crate::settings::src_scan::strip_comments(&text.replace("\r\n", "\n"))
}

/// 從 `from` 到它後面第一個 `to` 之間的那一段
fn between<'a>(text: &'a str, from: &str, to: &str) -> &'a str {
    let a = text.find(from).unwrap_or_else(|| panic!("找不到 {from}"));
    let b = a + text[a..].find(to).unwrap_or_else(|| panic!("找不到 {to}"));
    &text[a..b]
}

#[test]
fn _2479_c1_對話優先於程序_後台記的對話優先於本機() {
    let dir = Dir::new();
    let ids = dir.go(10, vec![obs().with_session(S1).with_pid(1), obs().with_session(S2).with_pid(2)]);
    assert_ne!(ids[0], ids[1], "前提：兩位");
    assert_eq!(dir.one(20, obs().with_session(S1).with_pid(2)), ids[0], "對話認一位、程序認另一位：聽對話");
    let dir = Dir::new();
    dir.state().sessions.insert(sid(S1), (p(8), 1));
    dir.backend(S1, &p(9));
    assert_eq!(dir.one(10, obs().with_session(S1)), p(9));
    assert_eq!(dir.owner(S1), Some(p(9)), "本機的對應也只指後台那位");
}

#[test]
fn _2479_c1_清對話後同一程序是同一位_舊對話仍指他() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_session(S1).with_pid(1));
    assert_eq!(dir.one(20, obs().with_session(S2).with_pid(1)), id);
    assert_eq!(dir.owner(S1), Some(id.clone()));
    assert_eq!(dir.owner(S2), Some(id.clone()));
    assert_eq!(dir.one(30, obs().with_session(S1)), id, "只拿舊對話回來還是他");
}

#[test]
fn _2479_c1_原程序改接別位_身分才讓出_互換不卡死() {
    let start = || {
        let dir = Dir::new();
        let ids = dir.go(10, vec![obs().with_session(S1).with_pid(1), obs().with_session(S2).with_pid(2)]);
        assert_ne!(ids[0], ids[1], "前提：兩位");
        (dir, ids)
    };
    // 互換
    let (dir, ids) = start();
    let swapped = dir.go(20, vec![obs().with_session(S2).with_pid(1), obs().with_session(S1).with_pid(2)]);
    assert_eq!(swapped, [ids[1].clone(), ids[0].clone()]);
    // 原程序在步驟 1 贏得另一位：原本那位讓給只憑對話的視窗
    let (dir, ids) = start();
    let moved = dir.go(20, vec![obs().with_session(S2).with_pid(1), obs().with_session(S1).with_pid(3)]);
    assert_eq!(moved, [ids[1].clone(), ids[0].clone()]);
    // 連鎖：第一個視窗想拿的那位被保留（主人在場、沒贏別位），所以他原本那位也不能讓出
    let (dir, ids) = start();
    let chain = dir.go(20, vec![obs().with_session(S2).with_pid(1), obs().with_session(S9).with_pid(2), obs().with_session(S1).with_pid(3)]);
    assert_eq!(chain[..2], ids[..]);
    assert!(!ids.contains(&chain[2]), "第三個另發代號");
}

/// 「撞同一位時上輪程序相同者勝」和「原程序保留」守同一件事，所以併成一支。
/// 前一條單獨拿掉不會紅：這幾段都在步驟 1 認人，照五項排序先贏的若不是原程序那一筆，原程序保留會擋下它、
/// 重算後仍由原程序那一筆拿到；兩條一起拿掉，第一段才紅。原程序保留單獨拿掉，最後一段（原視窗換了對話）會紅。
#[test]
fn _2479_c1_同段對話兩視窗_上輪程序保住_清對話也不被搶_與順序無關() {
    for flip in [false, true] {
        let run = |first: u32, second: u32| {
            let dir = Dir::new();
            let id = dir.one(10, obs().with_session(S1).with_pid(20));
            let mut pids = [first, second];
            if flip {
                pids.reverse();
            }
            let got = dir.go(20, pids.iter().map(|&n| obs().with_session(S1).with_pid(n)).collect());
            assert_ne!(got[0], got[1], "一位一輪只給一筆");
            assert_eq!(dir.d.list().len(), 2, "沒拿到的往下一步找、自己一列");
            let winner = pids[got.iter().position(|g| *g == id).expect("原代號給了其中一筆")];
            winner
        };
        assert_eq!(run(20, 10), 20, "上輪程序相同的保住，即使另一筆排序在前");
        assert_eq!(run(30, 25), 25, "兩筆都是新的：照五項排序，不看名單順序");
    }
    // 原視窗換了對話（只剩程序認得出它）：還開著舊對話的另一個視窗搶不走原身分
    let dir = Dir::new();
    let first = dir.one(10, obs().with_session(S1).with_pid(1));
    let both = dir.go(20, vec![obs().with_session(S1).with_pid(2), obs().with_session(S1).with_pid(1)]);
    assert_eq!(both[1], first, "前提：原視窗保住");
    let second = both[0].clone();
    assert_ne!(second, first);
    for now in [30, 40] {
        let after = dir.go(now, vec![obs().with_session(S2).with_pid(1), obs().with_session(S1).with_pid(2)]);
        assert_eq!(after, [first.clone(), second.clone()]);
        assert_eq!(dir.owner(S1), Some(first.clone()), "舊對話仍指原位");
    }
}

#[test]
fn _2479_c1_暫時代號本輪沒人認才記到後台代號() {
    let dir = Dir::new();
    let temp = dir.one(10, obs().with_session(S1).with_pid(1));
    dir.backend(S1, &p(9));
    assert_eq!(dir.one(20, obs().with_session(S1).with_pid(1)), p(9));
    assert_eq!(dir.d.canon(&temp), p(9));
    assert_eq!(dir.row(&p(9)).process, Some(proc(1)));
    // 另一筆觀察本輪認著這個暫時代號：不併。名單上要被併的那筆排前面
    let dir = Dir::new();
    let temp = dir.one(10, obs().with_session(S1).with_pid(1));
    assert_eq!(dir.one(20, obs().with_session(S2).with_pid(1)), temp, "前提：兩段對話同一位");
    dir.backend(S1, &p(9));
    let got = dir.go(30, vec![obs().with_session(S1).with_pid(2), obs().with_session(S2).with_pid(1)]);
    assert_eq!(got, [p(9), temp.clone()]);
    assert_eq!(dir.d.canon(&temp), temp);
}

#[test]
fn _2479_c1_別名搬列留本輪在線的那一列() {
    let dir = Dir::new();
    dir.backend(S1, &p(9));
    assert_eq!(dir.one(10, obs().with_session(S1).with_pid(1).with_term("舊終端")), p(9));
    let temp = dir.one(20, obs().with_session(S2).with_pid(2).with_term("新終端"));
    assert_ne!(temp, p(9), "前提：兩列");
    dir.backend(S2, &p(9));
    assert_eq!(dir.one(30, obs().with_session(S2).with_pid(2)), p(9));
    assert_eq!(dir.d.list().len(), 1);
    assert_eq!(dir.row(&p(9)).terminal, Some(TermId("新終端".into())), "沒帶的鍵取自本輪在線那一列");
    assert_eq!(dir.owner(S1), Some(p(9)), "另一列的對話對應保留");
}

#[test]
fn _2479_c1_程序重用不認_linux容許兩秒() {
    let a = ProcRef(10, 5_000);
    let b = ProcRef(10, 7_000);
    assert!(same_proc_ref(a, a, 0));
    assert!(same_proc_ref(a, b, 2_000) && same_proc_ref(b, a, 2_000));
    assert!(!same_proc_ref(a, b, 1_999));
    assert!(!same_proc_ref(a, ProcRef(11, 5_000), 2_000));
    let dir = Dir::new();
    let id = dir.one(10, obs().with_proc(a));
    assert_ne!(dir.one(20, obs().with_proc(ProcRef(10, 9_000))), id, "同一個程序編號、建立時間差很多：重用");
    let linux = cfg!(target_os = "linux");
    let dir = Dir::new();
    let id = dir.one(10, obs().with_proc(a));
    let near = ProcRef(10, 6_500);
    assert_eq!(dir.d.by_process(near).is_some(), linux);
    assert_eq!(dir.one(20, obs().with_proc(near)) == id, linux);
}

#[test]
fn _2479_c1_pid零與空鍵當沒有_對話格式不合不收() {
    let bad = || obs().with_session("短").with_proc(ProcRef(0, 5)).with_term("").with_worker("");
    let dir = Dir::new();
    let id = dir.one(10, bad());
    let row = dir.row(&id);
    assert_eq!((row.session, row.process, row.terminal), (None, None, None));
    assert!(dir.state().sessions.is_empty());
    assert!(dir.state().workers.is_empty());
    assert!(dir.notes().is_empty(), "沒有鍵的不記發代號");
    assert_ne!(dir.one(20, bad()), id, "這些值認不出任何人");
    let good = obs().with_session(S1).with_pid(1).with_term("t").with_worker("w");
    let id = dir.one(30, good);
    assert_eq!(dir.row(&id).session, Some(sid(S1)), "對照：合格的鍵照收");
    assert_eq!(dir.worker("claude", "w"), Some(id));
}

#[test]
fn _2479_c1_終端要引擎相同() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_term("t"));
    assert_eq!(dir.one(20, obs().with_term("t")), id, "前提：同引擎靠終端認得");
    assert_ne!(dir.one(30, obs().with_term("t").with_engine("codex")), id);
}

#[test]
fn _2479_c1_引擎鍵分引擎() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_worker("w"));
    let other = dir.one(20, obs().with_worker("w").with_engine("codex"));
    assert_ne!(other, id);
    assert_eq!(dir.one(30, obs().with_worker("w")), id);
}

#[test]
fn _2479_c1_終端優先於引擎鍵() {
    let dir = Dir::new();
    let ids = dir.go(10, vec![obs().with_term("t"), obs().with_worker("w")]);
    assert_ne!(ids[0], ids[1], "前提：兩位");
    dir.notes();
    assert_eq!(dir.one(20, obs().with_term("t").with_worker("w")), ids[0], "終端認一位、引擎鍵認另一位：聽終端");
    assert_eq!(dir.notes(), [DirectoryNote::Switched { from: ids[1].clone(), to: ids[0].clone(), by: 3 }]);
}

#[test]
fn _2479_c1_沒有已知鍵發暫時代號_改名不換_同名不併() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_name("甲").with_pid(1));
    assert!(id.to_string().starts_with("t_"));
    assert_eq!(dir.one(20, obs().with_name("改名了").with_pid(1)), id);
    assert_eq!(dir.d.wire_name(&id).map(|n| n.to_string()), Some("改名了".to_string()));
    let twins = dir.go(30, vec![obs().with_name("改名了").with_pid(1), obs().with_name("同名").with_pid(2), obs().with_name("同名").with_pid(3)]);
    assert!(twins[1] != twins[2] && !twins[1..].contains(&id));
    let stranger = dir.one(40, obs().with_name("改名了").with_pid(4));
    assert!(!twins.contains(&stranger), "和離線的那位同名也是另一位");
}

#[test]
fn _2479_c1_鍵只掛一列_輸家拿不到贏家的鍵() {
    let dir = Dir::new();
    let first = dir.one(10, obs().with_pid(1).with_term("t").with_worker("w"));
    let full = |pid: u32| obs().with_pid(pid).with_term("t").with_worker("w").with_session(S1);
    let got = dir.go(20, vec![full(2), full(1)]);
    assert_eq!(got[1], first);
    let second = got[0].clone();
    assert_ne!(second, first);
    let loser = dir.row(&second);
    assert_eq!((loser.session, loser.terminal, loser.process), (None, None, Some(proc(2))));
    assert_eq!(dir.d.by_terminal(TermId("t".into())), Some(first.clone()));
    assert_eq!(dir.worker("claude", "w"), Some(first.clone()));
    assert_eq!(dir.owner(S1), Some(first.clone()));
    // 原視窗換了對話，輸家還在舊的那段：拿得到現在的對話，但不改寫別人的對話對應
    let got = dir.go(30, vec![obs().with_pid(1).with_session(S2), obs().with_pid(2).with_session(S1)]);
    assert_eq!(got, [first.clone(), second.clone()]);
    assert_eq!(dir.row(&second).session, Some(sid(S1)));
    assert_eq!(dir.owner(S1), Some(first.clone()));
    // 鍵換人：從舊列拿掉，不併身分
    assert_eq!(dir.row(&first).terminal, Some(TermId("t".into())), "前提：終端還掛在原位");
    dir.notes();
    let got = dir.go(40, vec![obs().with_pid(1), obs().with_pid(2).with_term("t")]);
    assert_eq!(got, [first.clone(), second.clone()]);
    assert_eq!(dir.row(&first).terminal, None);
    assert_eq!(dir.row(&second).terminal, Some(TermId("t".into())));
    assert_eq!(dir.notes(), [DirectoryNote::Switched { from: first, to: second, by: 2 }]);
}

#[test]
fn _2479_c1_缺鍵保留原值() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_session(S1).with_pid(1).with_term("t"));
    assert_eq!(dir.one(20, obs().with_pid(1)), id);
    let row = dir.row(&id);
    assert_eq!((row.session, row.terminal), (Some(sid(S1)), Some(TermId("t".into()))));
    assert_eq!(dir.one(30, obs().with_session(S1)), id);
    assert_eq!(dir.row(&id).process, Some(proc(1)));
}
