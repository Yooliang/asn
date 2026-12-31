//! #2479 T02：代號型別與目錄接口骨架。只測查詢，這裡直接把列放進內部狀態（寫入口的測試在 `bind/tests.rs`）。
use super::directory::{PartnerDirectory, Row};
use super::id::{Address, DisplayName, PartnerId, RawName, SessionId, SourceName};
use super::record::{Engine, Observation, Partner, Presence, ProcRef, TermId};
use super::resolve::Resolve;
use crate::bridge::core::DirectoryToken;

/// 編譯期斷言：型別沒有實作清單裡的任何一個 trait（實作了任何一個，型別推斷就有兩個答案、編譯不過）
macro_rules! not_impl {
    ($t:ty: $($tr:path),+ $(,)?) => {{
        trait AmbiguousIfImpl<A> {
            fn some_item() {}
        }
        impl<T: ?Sized> AmbiguousIfImpl<()> for T {}
        $({
            #[allow(dead_code)]
            struct Invalid;
            impl<T: ?Sized + $tr> AmbiguousIfImpl<Invalid> for T {}
        })+
        let _ = <$t as AmbiguousIfImpl<_>>::some_item;
    }};
}

fn p(n: u8) -> PartnerId {
    format!("p_{n:020x}").parse().unwrap()
}

/// 空目錄：和正式程式一樣拿權杖建
#[cfg(desktop)]
mod doing_share_9256;

fn directory() -> PartnerDirectory {
    PartnerDirectory::new(&DirectoryToken::for_test())
}

fn add(dir: &PartnerDirectory, id: &PartnerId, raw: &str, display: &str) {
    let partner = Partner { id: id.clone(), display: DisplayName::new(display), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: None, terminal: None };
    dir.state.write().unwrap().rows.insert(id.clone(), Row { partner, raw: RawName::new(raw) });
}

fn set_presence(dir: &PartnerDirectory, id: &PartnerId, presence: Presence) {
    dir.state.write().unwrap().rows.get_mut(id).unwrap().partner.presence = presence;
}

/// 去掉註解的原始碼
fn source(text: &str) -> String {
    crate::settings::src_scan::strip_comments(&text.replace("\r\n", "\n"))
}

#[test]
fn _2479_目錄照代號認出還活著的程序() {
    let dir = directory();
    add(&dir, &p(1), "現名", "顯示名");
    dir.state.write().unwrap().rows.get_mut(&p(1)).unwrap().partner.process = Some(ProcRef(5000, 70_000));
    add(&dir, &p(2), "沒有程序", "沒有程序");
    let started = |pid: u32| (pid == 5000).then_some(70_000);
    assert_eq!(dir.live_pid(&p(1), &started), Some(5000));
    assert_eq!(dir.live_pid(&p(1), &|_| Some(90_000)), None, "程序編號換了別的程式用");
    assert_eq!(dir.live_pid(&p(1), &|_| None), None, "程序已經不在");
    assert_eq!(dir.live_pid(&p(2), &started), None, "沒有程序紀錄");
    assert_eq!(dir.live_pid(&p(3), &started), None, "目錄不認識");
}

#[cfg(desktop)]
#[test]
fn _2727_剛開沒鍵的在線視窗_穩定鍵算有鍵_離線不算() {
    let dir = directory();
    assert!(!dir.has_unpaired_online(), "空目錄");
    add(&dir, &p(1), "新視窗", "新視窗");
    assert!(dir.has_unpaired_online(), "在線、一把鍵都沒有");
    // 有穩定鍵（worker）：算有鍵
    let key = (Engine("claude".into()), "worker-1".to_string());
    dir.state.write().unwrap().workers.insert(key.clone(), p(1));
    assert!(!dir.has_unpaired_online(), "有 worker 鍵的視窗算有鍵");
    dir.state.write().unwrap().workers.remove(&key);
    assert!(dir.has_unpaired_online(), "穩定鍵拿掉又回到沒鍵");
    // 離線的排除
    set_presence(&dir, &p(1), Presence::Offline { last_seen: 5 });
    assert!(!dir.has_unpaired_online(), "離線的沒鍵視窗不算");
    // 在線但有別把鍵（程序）：不算
    add(&dir, &p(2), "有程序", "有程序");
    dir.state.write().unwrap().rows.get_mut(&p(2)).unwrap().partner.process = Some(ProcRef(5000, 70_000));
    assert!(!dir.has_unpaired_online(), "有程序鍵的在線視窗不算");
    // 對話鍵、終端鍵各自也算有鍵（只剩它們時：拿掉對應條件就會紅）
    dir.state.write().unwrap().rows.get_mut(&p(2)).unwrap().partner.process = None;
    assert!(dir.has_unpaired_online(), "p2 的程序鍵拿掉：又回到沒鍵");
    dir.state.write().unwrap().rows.get_mut(&p(2)).unwrap().partner.session = Some("session-0001".parse().unwrap());
    assert!(!dir.has_unpaired_online(), "有對話鍵的在線視窗不算");
    dir.state.write().unwrap().rows.get_mut(&p(2)).unwrap().partner.session = None;
    dir.state.write().unwrap().rows.get_mut(&p(2)).unwrap().partner.terminal = Some(TermId("term-1".into()));
    assert!(!dir.has_unpaired_online(), "有終端鍵的在線視窗不算");
}

#[test]
fn _2479_t02_代號只認一種格式() {
    let good = "p_0123456789abcdef0123";
    let id: PartnerId = good.parse().unwrap();
    assert_eq!(id.to_string(), good);
    let wire = serde_json::to_string(&id).unwrap();
    assert_eq!(wire, format!("\"{good}\""));
    assert_eq!(serde_json::from_str::<PartnerId>(&wire).unwrap(), id);
    for bad in ["", "小明", "p_0123", "t_0123456789abcdef0123", "p_0123456789ABCDEF0123", "x_0123456789abcdef0123", "p_0123456789abcdef01234"] {
        assert!(bad.parse::<PartnerId>().is_err(), "{bad}");
        assert!(serde_json::from_str::<PartnerId>(&format!("\"{bad}\"")).is_err(), "{bad}");
    }
    assert!("".parse::<SessionId>().is_err());
    assert!(!source(include_str!("id.rs")).contains("is_ascii_"), "代號格式規則只有 relay::valid_partner_id 那一份");
}

#[test]
fn _2479_t02_名字型別沒有可當鍵或比對的實作() {
    not_impl!(DisplayName: PartialEq, PartialEq<str>, PartialEq<String>, Eq, PartialOrd, Ord, std::hash::Hash, std::borrow::Borrow<str>, std::ops::Deref, AsRef<str>, Into<String>);
    not_impl!(RawName: PartialEq, PartialEq<str>, PartialEq<String>, Eq, PartialOrd, Ord, std::hash::Hash, std::borrow::Borrow<str>, std::ops::Deref, AsRef<str>, Into<String>);
    not_impl!(&'static DisplayName: Into<String>);
    not_impl!(&'static RawName: Into<String>);
    // 欄位私有
    let src = source(include_str!("id.rs"));
    for decl in ["pub struct PartnerId(Arc<str>);", "pub struct DisplayName(Arc<str>);", "pub struct RawName(String);", "pub struct SourceName(String);"] {
        assert!(src.contains(decl), "找不到 {decl}");
    }
}

/// 模組外看得到、回傳字串的方法簽名
fn string_getters(src: &str) -> Vec<&str> {
    src.match_indices("fn ")
        .filter_map(|(at, _)| {
            let before = src[..at].rsplit('\n').next().unwrap_or("").trim_start();
            let outside = ["pub ", "pub(crate)", "pub(in "].iter().any(|v| before.starts_with(*v));
            let signature = src[at..].split(|c: char| c == '{' || c == ';').next().unwrap_or("");
            let returns = signature.split_once("->").map_or("", |(_, out)| out);
            (outside && (returns.contains("str") || returns.contains("String"))).then_some(signature)
        })
        .collect()
}

#[test]
fn _2479_t02_守門只擋取出字串的接口() {
    let sample = "impl X {\n    pub fn raw(&self) -> &str {}\n    pub(crate) fn own(&self) -> String {}\n    pub fn is_temporary(&self) -> bool {}\n    pub(super) fn text(&self) -> &str {}\n}\n";
    assert_eq!(string_getters(sample).len(), 2, "前提：抓得到模組外取字串的，放過判斷用的與模組內的");
    let src = source(include_str!("id.rs"));
    assert_eq!(string_getters(&src), Vec::<&str>::new(), "id.rs 不准有模組外可呼叫的取字串接口");
}

#[test]
fn _2479_t02_觀察紀錄的名字只進不出_帶引擎穩定鍵() {
    not_impl!(SourceName: std::fmt::Display, std::fmt::Debug, serde::Serialize, PartialEq, std::hash::Hash, PartialOrd, std::borrow::Borrow<str>, std::ops::Deref, AsRef<str>, Into<String>);
    let seen = Observation { name: SourceName::from("原名".to_string()), engine: Engine("acp".into()), presence: Presence::Online, session: None, process: None, terminal: None, worker_id: Some("worker-1".into()) };
    assert_eq!(seen.name.text(), "原名");
    assert_eq!(seen.worker_id.as_deref(), Some("worker-1"));
}

#[test]
fn _2479_t02_目錄只有_bridge_core_建得出來() {
    not_impl!(PartnerDirectory: Default);
    not_impl!(DirectoryToken: Default, Clone);
    // 簽名固定：建目錄要拿得出權杖
    let _: fn(&DirectoryToken) -> PartnerDirectory = PartnerDirectory::new;
    assert!(crate::settings::src_scan::module_source("bridge/core.rs").contains("pub struct DirectoryToken(());"), "權杖欄位要維持私有");
}

#[test]
fn _2479_t02_目錄查詢_兩位符合不猜() {
    let dir = directory();
    add(&dir, &p(1), "raw-a", "甲");
    add(&dir, &p(2), "raw-b", "乙");
    assert_eq!(dir.get(&p(1)).map(|x| x.id), Some(p(1)));
    assert!(dir.get(&p(7)).is_none());
    assert_eq!(dir.list().into_iter().map(|x| x.id).collect::<Vec<_>>(), [p(1), p(2)]);
    assert_eq!(dir.wire_name(&p(1)).map(|n| n.to_string()), Some("raw-a".to_string()));

    let session: SessionId = "session-0001".parse().unwrap();
    let process = ProcRef(10, 1000);
    let terminal = TermId("term-1".into());
    assert_eq!(dir.by_session(&session), None);
    for (n, id) in [p(1), p(2)].iter().enumerate() {
        let mut state = dir.state.write().unwrap();
        let partner = &mut state.rows.get_mut(id).unwrap().partner;
        partner.session = Some(session.clone());
        partner.process = Some(process);
        partner.terminal = Some(terminal.clone());
        drop(state);
        let want = (n == 0).then(|| p(1));
        assert_eq!(dir.by_session(&session), want);
        assert_eq!(dir.by_process(process), want);
        assert_eq!(dir.by_terminal(terminal.clone()), want);
    }
}

#[test]
fn _2479_t02_打字入口三態() {
    let dir = directory();
    add(&dir, &p(1), "小 明", "阿明");
    add(&dir, &p(3), "同名", "丙");
    add(&dir, &p(2), "丁", "同名");
    assert_eq!(dir.resolve_typed("阿明"), Resolve::One(p(1)));
    assert_eq!(dir.resolve_typed("小\u{3000}明"), Resolve::One(p(1)), "同名判斷沿用既有那一份");
    assert_eq!(dir.resolve_typed("沒有這位"), Resolve::NotFound);
    assert_eq!(dir.resolve_typed("同名"), Resolve::Ambiguous(vec![p(2), p(3)]));
    assert_eq!(dir.resolve_typed(&p(1).to_string()), Resolve::NotFound, "打字入口只認名字");
}

#[test]
fn _2479_t02_寄信位址代號優先() {
    let dir = directory();
    add(&dir, &p(1), "甲", "甲");
    add(&dir, &p(2), "乙", "乙");
    assert_eq!(dir.resolve_address(None, "甲"), Resolve::One(p(1)));
    assert_eq!(dir.resolve_address(Some(&p(2)), "甲"), Resolve::One(p(2)));
    assert_eq!(dir.resolve_address(Some(&p(9)), "甲"), Resolve::NotFound, "代號不認得就不退回用名字猜");
    assert_eq!(dir.resolve_address(None, &p(2).to_string()), Resolve::One(p(2)));
    assert_eq!(dir.resolve_address(None, &p(9).to_string()), Resolve::NotFound);
}

#[test]
fn _2479_t02_寄信位址同名先看在線() {
    let dir = directory();
    let gone = Presence::Offline { last_seen: 1 };
    for id in [p(1), p(2), p(3)] {
        add(&dir, &id, "同名", "同名");
        set_presence(&dir, &id, gone);
    }
    assert_eq!(dir.resolve_address(None, "同名"), Resolve::Ambiguous(vec![p(1), p(2), p(3)]), "都離線、多於一位");
    set_presence(&dir, &p(2), Presence::Online);
    assert_eq!(dir.resolve_address(None, "同名"), Resolve::One(p(2)));
    assert_eq!(dir.resolve_typed("同名"), Resolve::Ambiguous(vec![p(1), p(2), p(3)]), "打字入口不分在線與否");
    set_presence(&dir, &p(3), Presence::AwaitingConfirm);
    assert_eq!(dir.resolve_address(None, "同名"), Resolve::Ambiguous(vec![p(2), p(3)]));
    set_presence(&dir, &p(2), gone);
    assert_eq!(dir.resolve_address(None, "同名"), Resolve::One(p(3)), "待確認算在前一層");
    add(&dir, &p(4), "丁", "丁");
    set_presence(&dir, &p(4), gone);
    assert_eq!(dir.resolve_address(None, "丁"), Resolve::One(p(4)), "沒有在線的才看離線");
}

// ── #2479 S1a：給代號、回東西的唯讀查詢（地基；後面各步靠它不用名字找人）──

/// 領了世代、存檔讀成的目錄：寫入走正式的 `ingest`，存檔放暫存資料夾
struct Live {
    dir: PartnerDirectory,
    token: DirectoryToken,
    gen: u64,
    _work: tempfile::TempDir,
}

impl Live {
    fn new() -> Live {
        let token = DirectoryToken::for_test();
        let dir = PartnerDirectory::new(&token);
        let gen = dir.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        assert!(dir.load(&token, gen, work.path(), 0).is_empty(), "空資料夾讀得成、沒有要回報的事");
        Live { dir, token, gen, _work: work }
    }

    /// 寫進一輪觀察，回每一筆綁到的代號
    fn round(&self, now: u64, seen: Vec<Observation>) -> Vec<PartnerId> {
        self.dir.ingest(&self.token, self.gen, seen, now).expect("目前世代寫得進來")
    }
}

/// 一個帶齊對話、程序、終端的視窗；`pid` 同時決定程序建立時間與終端編號
fn seen(shown: &str, session: &str, pid: u32) -> Observation {
    Observation {
        name: SourceName::from(shown.to_string()),
        engine: Engine("claude".into()),
        presence: Presence::Online,
        session: Some(session.parse().unwrap()),
        process: Some(ProcRef(pid, u64::from(pid) * 10_000)),
        terminal: Some(TermId(format!("term-{pid}"))),
        worker_id: None,
    }
}

fn session(text: &str) -> SessionId {
    text.parse().unwrap()
}

#[test]
fn _2479_s1a_互換名字後_照代號問到的還是同一位的東西() {
    let live = Live::new();
    let first = live.round(1_000, vec![seen("甲", "sess-0001", 11), seen("乙", "sess-0002", 22)]);
    let (a, b) = (first[0].clone(), first[1].clone());
    assert_ne!(a, b);
    // 兩位互換名字，對話、程序、終端都沒動
    let second = live.round(2_000, vec![seen("乙", "sess-0001", 11), seen("甲", "sess-0002", 22)]);
    assert_eq!(second, vec![a.clone(), b.clone()], "代號跟著對話與程序，不跟名字");

    assert_eq!(live.dir.by_session(&session("sess-0001")), Some(a.clone()));
    assert_eq!(live.dir.by_session(&session("sess-0002")), Some(b.clone()));
    assert_eq!(live.dir.by_process(ProcRef(11, 110_000)), Some(a.clone()));
    assert_eq!(live.dir.by_process(ProcRef(22, 220_000)), Some(b.clone()));

    // 給代號回東西：每一項都還是原本那一位的
    assert_eq!(live.dir.session_of(&a), Some(session("sess-0001")));
    assert_eq!(live.dir.session_of(&b), Some(session("sess-0002")));
    assert_eq!(live.dir.terminal_of(&a), Some(TermId("term-11".into())));
    assert_eq!(live.dir.terminal_of(&b), Some(TermId("term-22".into())));
    assert_eq!(live.dir.engine_of(&a), Some(Engine("claude".into())));
    // 只有名字換了：顯示名與送進視窗的現名都跟著換
    assert_eq!(live.dir.display_of(&a).map(|d| d.to_string()), Some("乙".to_string()));
    assert_eq!(live.dir.display_of(&b).map(|d| d.to_string()), Some("甲".to_string()));
    assert_eq!(live.dir.wire_name(&a).map(|n| n.to_string()), Some("乙".to_string()));
}

#[test]
fn _2479_s1a_同名兩位_查詢結果不混() {
    let live = Live::new();
    let ids = live.round(1_000, vec![seen("同名", "sess-0001", 11), seen("同名", "sess-0002", 22)]);
    let (x, y) = (ids[0].clone(), ids[1].clone());
    assert_ne!(x, y, "同名也是兩位");

    assert_eq!(live.dir.by_session(&session("sess-0001")), Some(x.clone()));
    assert_eq!(live.dir.by_session(&session("sess-0002")), Some(y.clone()));
    assert_eq!(live.dir.by_process(ProcRef(22, 220_000)), Some(y.clone()));
    assert_eq!(live.dir.session_of(&x), Some(session("sess-0001")));
    assert_eq!(live.dir.session_of(&y), Some(session("sess-0002")));
    assert_eq!(live.dir.terminal_of(&x), Some(TermId("term-11".into())));
    assert_eq!(live.dir.terminal_of(&y), Some(TermId("term-22".into())));
    // 顯示名一樣，但各查各的，不會因為同名而互相蓋掉
    assert_eq!(live.dir.display_of(&x).map(|d| d.to_string()), Some("同名".to_string()));
    assert_eq!(live.dir.display_of(&y).map(|d| d.to_string()), Some("同名".to_string()));
    // 其中一位下線：另一位照舊，離線那位的對話與終端還記著
    live.round(2_000, vec![seen("同名", "sess-0002", 22)]);
    assert_eq!(live.dir.session_of(&y), Some(session("sess-0002")));
    assert_eq!(live.dir.terminal_of(&y), Some(TermId("term-22".into())));
    assert_eq!(live.dir.by_session(&session("sess-0002")), Some(y));
    assert_eq!(live.dir.session_of(&x), Some(session("sess-0001")), "離線的那位仍是自己的對話，沒被同名的那位蓋掉");
}

#[test]
fn _2479_s1a_不認識的代號什麼都回_none_沒有鍵的欄位也是_none() {
    let dir = directory();
    add(&dir, &p(1), "甲", "甲");
    for id in [p(1), p(9)] {
        assert!(dir.session_of(&id).is_none(), "沒有對話編號、或不認識這一位");
        assert!(dir.terminal_of(&id).is_none());
    }
    assert!(dir.engine_of(&p(9)).is_none());
    assert!(dir.display_of(&p(9)).is_none());
    assert_eq!(dir.engine_of(&p(1)), Some(Engine("claude".into())));
    assert_eq!(dir.display_of(&p(1)).map(|d| d.to_string()), Some("甲".to_string()));
}

#[test]
fn _2479_s1a_視窗取代號與顯示名_沒有代號就是_none() {
    use crate::bridge::roster::Window;
    let mut w = Window::claude("小明", None, "", 1, 0, None);
    assert!(w.id().is_none(), "目錄還沒認到人就沒有代號，由呼叫端決定不處理或留信");
    let shown: DisplayName = w.display();
    assert_eq!(shown.to_string(), "小明");
    w.partner_id = Some(p(3));
    assert_eq!(w.id(), Some(&p(3)));
    // 顯示名換了不影響代號
    w.name = "小華".into();
    assert_eq!(w.id(), Some(&p(3)));
    assert_eq!(w.display().to_string(), "小華");
}

#[test]
fn _2479_s1a_寄信位址型別只進不出() {
    not_impl!(Address: std::fmt::Display, std::fmt::Debug, serde::Serialize, PartialEq, Eq, std::hash::Hash, PartialOrd, Ord, std::borrow::Borrow<str>, std::ops::Deref, AsRef<str>, Into<String>);
    let to = Address::from("節點/小明".to_string());
    assert_eq!(to.text(), "節點/小明");
    assert!(source(include_str!("id.rs")).contains("pub struct Address(String);"), "欄位要維持私有");
    // 顯示名的建構放寬到整個 crate 之後，仍然比不了、當不了鍵
    not_impl!(DisplayName: PartialEq, Eq, std::hash::Hash, PartialOrd, Ord, std::borrow::Borrow<str>, std::ops::Deref);
    assert_eq!(DisplayName::new("顯示").to_string(), "顯示");
}


/// 名字根治 S5：命令入口（`lib/live_partner.rs`）靠目錄的三個查詢認人。同名的兩位各認各的程序與對話；
/// 沒有程序紀錄的（離線）一律沒有現在的程序，不會因為名字一樣就當成另一位
#[test]
fn s5_命令入口_同名的兩位各認各的程序與對話() {
    let dir = directory();
    add(&dir, &p(1), "同名", "同名");
    add(&dir, &p(2), "同名", "同名");
    {
        let mut st = dir.state.write().unwrap();
        let one = &mut st.rows.get_mut(&p(1)).unwrap().partner;
        one.process = Some(ProcRef(5000, 70_000));
        one.session = Some("sess-aaaa".parse().unwrap());
        let two = &mut st.rows.get_mut(&p(2)).unwrap().partner;
        two.process = Some(ProcRef(5001, 71_000));
        two.session = Some("sess-bbbb".parse().unwrap());
    }
    let started = |pid: u32| match pid {
        5000 => Some(70_000),
        5001 => Some(71_000),
        _ => None,
    };
    assert_eq!((dir.live_pid(&p(1), &started), dir.live_pid(&p(2), &started)), (Some(5000), Some(5001)));
    assert_eq!(dir.session_of(&p(1)).map(|s| s.to_string()).as_deref(), Some("sess-aaaa"));
    assert_eq!(dir.session_of(&p(2)).map(|s| s.to_string()).as_deref(), Some("sess-bbbb"));
    // 其中一位的程序沒了：只有它找不到，另一位不受影響
    let only_two = |pid: u32| (pid == 5001).then_some(71_000);
    assert_eq!((dir.live_pid(&p(1), &only_two), dir.live_pid(&p(2), &only_two)), (None, Some(5001)));
    assert_eq!(dir.wire_name(&p(1)).map(|n| n.to_string()).as_deref(), Some("同名"), "名字查得到，但命令入口一定先確認程序還在");
}

/// #2706：這段對話記在哪幾位名下（喚醒沒有列的離線夥伴前，確認它沒有指向別位）。
/// 「對話 → 代號」對照表與各列記的對話都算；依代號排、同一位不重複；沒有任何記錄回空清單
#[test]
fn _2706_對話記在哪幾位名下_對照表與各列都算_依代號排_不重複() {
    let dir = directory();
    let s: SessionId = "sess-0001".parse().unwrap();
    assert!(dir.session_holders(&s).is_empty(), "沒有任何記錄");
    add(&dir, &p(2), "乙", "乙");
    dir.state.write().unwrap().rows.get_mut(&p(2)).unwrap().partner.session = Some(s.clone());
    assert_eq!(dir.session_holders(&s), [p(2)], "列記著這段對話");
    dir.state.write().unwrap().sessions.insert(s.clone(), (p(1), 5));
    assert_eq!(dir.session_holders(&s), [p(1), p(2)], "對照表指的與列記的是兩位：都列出來，依代號排");
    dir.state.write().unwrap().sessions.insert(s.clone(), (p(2), 5));
    assert_eq!(dir.session_holders(&s), [p(2)], "同一位不重複");
    assert!(dir.session_holders(&"sess-0002".parse().unwrap()).is_empty(), "別段對話不受影響");
}

#[cfg(desktop)]
#[test]
fn _9256_背景夥伴的步驟_照代號找得到_只給那一位() {
    use crate::bridge::engines::acp_config::WorkerKey;
    use crate::bridge::engines::acp_doing::{news_of, of_agy, runs_of, Board};
    let w = |id: &str| WorkerKey::new(id).unwrap();
    let dir = directory();
    let acp = Engine("acp".into());
    {
        let mut state = dir.state.write().unwrap();
        state.workers.insert((acp.clone(), "w1".into()), p(1));
        state.workers.insert((acp.clone(), "w2".into()), p(2));
        state.workers.insert((Engine("codex".into()), "w3".into()), p(1));
    }
    assert_eq!((dir.by_worker(&acp, "w1"), dir.by_worker(&acp, "w3"), dir.by_worker(&acp, "")), (Some(p(1)), None, None));
    let board: std::sync::Arc<Board> = Default::default();
    let first = board.turn(Some(w("w1")), "m1");
    let _other = board.turn(Some(w("w2")), "m2");
    board.step(&w("w1"), of_agy(&serde_json::json!({ "step_index": 1, "state": "DONE", "tool_name": "read_file", "tool_info": { "parameters": { "Path": "/w/a.txt" } } })));
    first.over(true);
    let runs = runs_of(&board, &dir, &p(1));
    assert_eq!((runs.len(), runs[0]["mail"].as_str(), runs[0]["steps"][0]["f"].as_str()), (1, Some("m1"), Some("a.txt")), "{runs:?}");
    assert!(runs_of(&board, &dir, &p(3)).is_empty());
    let news = news_of(&board, &dir, &w("w2")).unwrap();
    assert_eq!((news["partner_id"].as_str(), news["runs"][0]["mail"].as_str()), (Some(p(2).to_string().as_str()), Some("m2")));
    assert!(news_of(&board, &dir, &w("還沒對上號")).is_none());
}
