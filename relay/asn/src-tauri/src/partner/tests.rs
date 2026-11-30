//! #2479 T02：代號型別與目錄接口骨架。目錄還沒有寫入口，這裡直接把列放進內部狀態。
use super::directory::{PartnerDirectory, Row};
use super::id::{DisplayName, PartnerId, RawName, SessionId, SourceName};
use super::record::{Engine, Observation, Partner, PartnerMap, Presence, ProcRef, TermId};
use super::resolve::Resolve;
use super::store::{DirectoryFile, PARTNER_DIRECTORY_FILE};
use crate::bridge::core::DirectoryToken;
use std::collections::hash_map::Entry;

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

fn t(n: u8) -> PartnerId {
    format!("t_{n:020x}").parse().unwrap()
}

/// 空目錄。正式程式只能用 `PartnerDirectory::new` 拿權杖建
fn directory() -> PartnerDirectory {
    PartnerDirectory { state: Default::default() }
}

fn add(dir: &PartnerDirectory, id: &PartnerId, raw: &str, display: &str) {
    let partner = Partner { id: id.clone(), display: DisplayName::new(display), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: None, terminal: None };
    dir.state.write().unwrap().rows.insert(id.clone(), Row { partner, raw: RawName::new(raw) });
}

fn set_presence(dir: &PartnerDirectory, id: &PartnerId, presence: Presence) {
    dir.state.write().unwrap().rows.get_mut(id).unwrap().partner.presence = presence;
}

fn alias(dir: &PartnerDirectory, old: &PartnerId, new: &PartnerId) {
    dir.state.write().unwrap().set_alias(old, new);
}

/// 去掉註解的原始碼
fn source(text: &str) -> String {
    crate::settings::src_scan::strip_comments(&text.replace("\r\n", "\n"))
}

#[test]
fn _2479_t02_代號只認兩種格式() {
    for good in ["p_0123456789abcdef0123", "t_0123456789abcdef0123"] {
        let id: PartnerId = good.parse().unwrap();
        assert_eq!(id.to_string(), good);
        let wire = serde_json::to_string(&id).unwrap();
        assert_eq!(wire, format!("\"{good}\""));
        assert_eq!(serde_json::from_str::<PartnerId>(&wire).unwrap(), id);
    }
    for bad in ["", "小明", "p_0123", "t_0123", "p_0123456789ABCDEF0123", "t_0123456789ABCDEF0123", "x_0123456789abcdef0123", "p_0123456789abcdef01234", "t_p_0123456789abcdef0123"] {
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
    assert!(include_str!("../bridge/core.rs").contains("pub struct DirectoryToken(());"), "權杖欄位要維持私有");
}

#[test]
fn _2479_t02_以代號為鍵的表存取自動換正名() {
    let dir = directory();
    let mut map: PartnerMap<u32> = PartnerMap::new(&dir);
    assert!(map.insert(&t(1), 1).is_empty());
    assert_eq!(map.get(&p(2)), None, "前提：別名成立前兩個代號是兩位");
    alias(&dir, &t(1), &p(2));
    assert_eq!(map.get(&p(2)), Some(&1));
    *map.get_mut(&p(2)).unwrap() += 1;
    assert_eq!(map.get(&t(1)), Some(&2));
    assert_eq!(map.insert(&t(1), 5), [2]);
    assert_eq!(map.remove(&p(2)), [5]);
    assert_eq!(map.get(&t(1)), None, "舊鍵不能留著舊資料");
}

#[test]
fn _2479_t02_併成一位時兩筆都交得回來() {
    let dir = directory();
    let mut map: PartnerMap<u32> = PartnerMap::new(&dir);
    map.insert(&t(1), 1);
    map.insert(&p(2), 2);
    alias(&dir, &t(1), &p(2));
    assert_eq!(map.insert(&t(1), 5), [2, 1], "兩筆都交回來，查詢看得到的排第一");
    assert_eq!(map.remove(&p(2)), [5]);
    // 兩個舊鍵併到同一位、沒有正名鍵：刪一次全部交回來
    map.insert(&t(3), 3);
    map.insert(&p(4), 4);
    alias(&dir, &t(3), &p(5));
    alias(&dir, &p(4), &p(5));
    assert_eq!(map.remove(&p(5)), [4, 3]);
    assert!(map.is_empty());
}

#[test]
fn _2479_t02_表的現有用法_一位算一筆() {
    let dir = directory();
    let mut map: PartnerMap<u32> = PartnerMap::new(&dir);
    assert!(map.is_empty());
    map.insert(&t(1), 1);
    map.insert(&p(2), 2);
    map.insert(&p(3), 3);
    assert_eq!(map.len(), 3);
    alias(&dir, &t(1), &p(2));
    assert_eq!(map.len(), 2, "併成一位就算一筆");
    assert!(map.contains_key(&t(1)) && map.contains_key(&p(2)) && !map.contains_key(&p(9)));
    assert_eq!(map.keys().collect::<Vec<_>>(), [p(2), p(3)]);
    assert_eq!(map.values().collect::<Vec<_>>(), [&2, &3]);
    assert_eq!(map.iter().collect::<Vec<_>>(), [(p(2), &2), (p(3), &3)]);
    // retain：每一筆都問，鍵給正名
    let mut asked = Vec::new();
    map.retain(|id, value| {
        asked.push((id.clone(), *value));
        *value != 2
    });
    asked.sort_by_key(|(_, value)| *value);
    assert_eq!(asked, [(p(2), 1), (p(2), 2), (p(3), 3)]);
    assert_eq!(map.get(&p(2)), Some(&1), "沒被拿掉的那一筆照樣看得到");
    // entry：那一筆還在舊鍵上也拿得到，不會另開一筆
    *map.entry(&p(2)).or_insert(0) += 10;
    assert_eq!((map.get(&p(2)), map.len()), (Some(&11), 2));
    assert!(matches!(map.entry(&p(4)), Entry::Vacant(_)));
    *map.entry(&p(4)).or_insert(4) += 1;
    assert_eq!((map.get(&p(4)), map.len()), (Some(&5), 3));
}

#[test]
fn _2479_t02_表換正名整趟只拿一次讀鎖() {
    let src = source(include_str!("record.rs"));
    assert!(src.contains("state.canon("), "前提：換正名走讀鎖拿到的那一份");
    assert!(!src.contains("directory.canon("), "逐鍵呼叫目錄的 canon 會分很多次取鎖");
    assert_eq!(src.matches("directory.read()").count(), 3, "keys_of、people、retain 各拿一次");
}

#[test]
fn _2479_t02_目錄查詢走別名_兩位符合不猜() {
    let dir = directory();
    add(&dir, &p(1), "raw-a", "甲");
    add(&dir, &p(2), "raw-b", "乙");
    alias(&dir, &t(9), &t(8));
    alias(&dir, &t(8), &p(1));
    assert_eq!(dir.canon(&t(9)), p(1));
    assert_eq!(dir.canon(&p(2)), p(2));
    assert_eq!(dir.get(&t(9)).map(|x| x.id), Some(p(1)));
    assert!(dir.get(&p(7)).is_none());
    assert_eq!(dir.list().into_iter().map(|x| x.id).collect::<Vec<_>>(), [p(1), p(2)]);
    assert_eq!(dir.wire_name(&t(9)).map(|n| n.to_string()), Some("raw-a".to_string()));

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
fn _2479_t02_別名不成環() {
    let dir = directory();
    let ends = || [dir.canon(&p(5)), dir.canon(&p(6)), dir.canon(&p(7))];
    alias(&dir, &p(5), &p(6));
    alias(&dir, &p(6), &p(7));
    assert_eq!(ends(), [p(7), p(7), p(7)]);
    // 新判定反過來：先拿掉目標的出邊，三個舊代號都換到同一位
    alias(&dir, &p(7), &p(5));
    assert_eq!(ends(), [p(5), p(5), p(5)]);
    // 指向自己＝這個代號就是正名
    alias(&dir, &p(6), &p(6));
    assert_eq!(ends(), [p(5), p(6), p(5)]);
}

/// 照給的順序用讀檔寫法放別名，回傳 5、6、7 三個代號各換到哪一位
fn load(order: &[(u8, u8)]) -> [PartnerId; 3] {
    let dir = directory();
    for (old, new) in order {
        dir.state.write().unwrap().load_alias(&p(*old), &p(*new));
    }
    [dir.canon(&p(5)), dir.canon(&p(6)), dir.canon(&p(7))]
}

#[test]
fn _2479_t02_讀別名鏈_下游先放() {
    assert_eq!(load(&[(6, 7), (5, 6)]), [p(7), p(7), p(7)]);
    // 檔裡繞成環的那一筆不放，原本的鏈不動
    assert_eq!(load(&[(6, 7), (5, 6), (7, 5)]), [p(7), p(7), p(7)]);
}

#[test]
fn _2479_t02_讀別名鏈_上游先放() {
    assert_eq!(load(&[(5, 6), (6, 7)]), [p(7), p(7), p(7)]);
    // 檔裡繞成環的那一筆不放，原本的鏈不動
    assert_eq!(load(&[(5, 6), (6, 7), (7, 5)]), [p(7), p(7), p(7)]);
}

#[test]
fn _2479_t02_打字入口三態() {
    let dir = directory();
    add(&dir, &p(1), "小 明", "阿明");
    add(&dir, &t(3), "同名", "丙");
    add(&dir, &p(2), "丁", "同名");
    assert_eq!(dir.resolve_typed("阿明"), Resolve::One(p(1)));
    assert_eq!(dir.resolve_typed("小\u{3000}明"), Resolve::One(p(1)), "同名判斷沿用既有那一份");
    assert_eq!(dir.resolve_typed("沒有這位"), Resolve::NotFound);
    assert_eq!(dir.resolve_typed("同名"), Resolve::Ambiguous(vec![p(2), t(3)]));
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
    alias(&dir, &p(8), &p(1));
    assert_eq!(dir.resolve_address(Some(&p(8)), "乙"), Resolve::One(p(1)));
    assert_eq!(dir.resolve_address(None, &p(8).to_string()), Resolve::One(p(1)));
}

#[test]
fn _2479_t02_暫時代號不當收件地址() {
    let dir = directory();
    add(&dir, &p(1), "甲", "甲");
    add(&dir, &t(3), "丙", "丙");
    alias(&dir, &t(8), &p(1));
    assert_eq!(dir.resolve_address(Some(&t(8)), "甲"), Resolve::NotFound);
    assert_eq!(dir.resolve_address(None, &t(8).to_string()), Resolve::NotFound);
    assert_eq!(dir.resolve_address(Some(&t(3)), "丙"), Resolve::NotFound);
    assert_eq!(dir.resolve_address(None, &t(3).to_string()), Resolve::NotFound);
    assert_eq!(dir.resolve_address(Some(&p(1)), &t(3).to_string()), Resolve::NotFound);
    // 擋的是位址帶暫時代號；用名字寄給只有暫時代號的本機夥伴照樣找得到
    assert_eq!(dir.resolve_address(None, "丙"), Resolve::One(t(3)));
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

#[test]
fn _2479_t02_目錄檔壞一筆別名只略過那一筆() {
    assert_eq!(PARTNER_DIRECTORY_FILE, "partner-directory.json");
    let mut file = DirectoryFile { version: 1, ..Default::default() };
    file.aliases.insert(t(1), p(2));
    let text = serde_json::to_string(&file).unwrap();
    assert!(!text.contains("skipped"), "略過筆數不寫進檔");
    let back: DirectoryFile = serde_json::from_str(&text).unwrap();
    assert_eq!((back.version, back.aliases.get(&t(1)), back.skipped), (1, Some(&p(2)), 0));
    // 鍵是名字、值是名字、值不是字串：三筆各自略過
    let mixed = serde_json::json!({ "version": 1, "aliases": {
        (t(1).to_string()): p(2).to_string(),
        "小明": p(3).to_string(),
        (p(4).to_string()): "小華",
        (p(5).to_string()): 5
    } });
    let back: DirectoryFile = serde_json::from_value(mixed).unwrap();
    assert_eq!((back.skipped, back.aliases.len(), back.aliases.get(&t(1))), (3, 1, Some(&p(2))));
    assert!(serde_json::from_str::<DirectoryFile>("{\"aliases\":{}}").is_err(), "外層壞掉照樣是壞檔");
}
