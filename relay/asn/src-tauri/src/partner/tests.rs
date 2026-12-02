//! #2479 T02：代號型別與目錄接口骨架。只測查詢，這裡直接把列放進內部狀態（寫入口的測試在 `bind/tests.rs`）。
use super::directory::{PartnerDirectory, Row};
use super::id::{DisplayName, PartnerId, RawName, SessionId, SourceName};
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

/// 主控台前台／背景切換照代號認人：目錄那一位記著的程序還在才認，請求上的名字不拿來找
#[test]
fn _2479_主控台請求照代號認出程序() {
    use crate::launch::PartnerConsoleReq;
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
    let req = |id: PartnerId| PartnerConsoleReq { engine: "claude".into(), name: "別人".into(), partner_id: Some(id), ..Default::default() };
    assert_eq!(req(p(1)).addressed(Some(&dir), &started).window, Some(Ok(5000)));
    assert!(matches!(req(p(3)).addressed(Some(&dir), &started).window, Some(Err(_))), "找不到就是找不到，不改用名字");
    assert!(matches!(req(p(1)).addressed(None, &started).window, Some(Err(_))), "橋沒在跑");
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

