//! #2479 T02：代號型別與目錄接口骨架。目錄還沒有寫入口，這裡直接把列放進內部狀態。
use super::directory::{PartnerDirectory, Row};
use super::id::{DisplayName, PartnerId, RawName, SessionId};
use super::record::{Engine, Partner, PartnerMap, Presence, ProcRef, TermId};
use super::resolve::Resolve;
use super::store::DirectoryFile;

fn p(n: u8) -> PartnerId {
    format!("p_{n:020x}").parse().unwrap()
}

fn t(n: u8) -> PartnerId {
    format!("t_{n:020x}").parse().unwrap()
}

fn add(dir: &PartnerDirectory, id: &PartnerId, raw: &str, display: &str) {
    let partner = Partner { id: id.clone(), display: DisplayName::new(display), engine: Engine("claude".into()), presence: Presence::Online, session: None, process: None, terminal: None };
    dir.state.write().unwrap().rows.insert(id.clone(), Row { partner, raw: RawName::new(raw) });
}

fn alias(dir: &PartnerDirectory, old: &PartnerId, new: &PartnerId) {
    dir.state.write().unwrap().aliases.insert(old.clone(), new.clone());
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
    for bad in ["", "小明", "p_0123", "t_0123", "p_0123456789ABCDEF0123", "t_0123456789ABCDEF0123", "x_0123456789abcdef0123", "p_0123456789abcdef01234"] {
        assert!(bad.parse::<PartnerId>().is_err(), "{bad}");
        assert!(serde_json::from_str::<PartnerId>(&format!("\"{bad}\"")).is_err(), "{bad}");
    }
    assert!("".parse::<SessionId>().is_err());
}

#[test]
fn _2479_t02_名字型別沒有可當鍵或比對的實作() {
    let src = crate::settings::src_scan::strip_comments(&include_str!("id.rs").replace("\r\n", "\n"));
    // 欄位私有、沒有任何對外的建構子
    for decl in ["pub struct PartnerId(Arc<str>);", "pub struct DisplayName(Arc<str>);", "pub struct RawName(String);"] {
        assert!(src.contains(decl), "找不到 {decl}");
    }
    assert!(!src.contains("pub fn ") && !src.contains("pub(crate) fn "), "id.rs 不准有模組外可呼叫的建構或取字方法");
    assert_eq!(attrs(&src, "DisplayName"), ["#[derive(Clone)]"]);
    assert_eq!(impls(&src, "DisplayName"), ["impl DisplayName {", "impl Serialize for DisplayName {", "impl fmt::Display for DisplayName {"]);
    assert_eq!(attrs(&src, "RawName"), ["#[derive(Clone)]"]);
    assert_eq!(impls(&src, "RawName"), ["impl RawName {", "impl fmt::Display for RawName {"]);
}

/// 某個型別宣告正上方的屬性行
fn attrs<'a>(src: &'a str, name: &str) -> Vec<&'a str> {
    let at = src.find(&format!("pub struct {name}(")).expect("找得到宣告");
    src[..at].lines().rev().take_while(|l| l.starts_with("#[")).collect()
}

/// 提到某個型別的 `impl` 行
fn impls<'a>(src: &'a str, name: &str) -> Vec<&'a str> {
    let mut found: Vec<&str> = src.lines().filter(|l| l.starts_with("impl") && l.split_whitespace().any(|w| w == name)).collect();
    found.sort();
    found
}

#[test]
fn _2479_t02_以代號為鍵的表存取自動換正名() {
    let dir = PartnerDirectory::default();
    let mut map: PartnerMap<u32> = PartnerMap::new(&dir);
    assert_eq!(map.insert(&t(1), 1), None);
    assert_eq!(map.get(&p(2)), None, "前提：別名成立前兩個代號是兩位");
    alias(&dir, &t(1), &p(2));
    assert_eq!(map.get(&p(2)), Some(&1));
    *map.get_mut(&p(2)).unwrap() += 1;
    assert_eq!(map.get(&t(1)), Some(&2));
    assert_eq!(map.insert(&t(1), 5), Some(2));
    assert_eq!(map.remove(&p(2)), Some(5));
    assert_eq!(map.get(&t(1)), None, "舊鍵不能留著舊資料");
    // 兩個舊鍵併到同一位：刪一次全部拿掉
    map.insert(&t(3), 3);
    map.insert(&p(4), 4);
    alias(&dir, &t(3), &p(5));
    alias(&dir, &p(4), &p(5));
    assert!(map.remove(&p(5)).is_some());
    assert_eq!((map.get(&t(3)), map.get(&p(4)), map.get(&p(5))), (None, None, None));
}

#[test]
fn _2479_t02_目錄查詢走別名_兩位符合不猜() {
    let dir = PartnerDirectory::default();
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
    // 別名繞成圈也要停得下來
    alias(&dir, &p(5), &p(6));
    alias(&dir, &p(6), &p(5));
    let end = dir.canon(&p(5));
    assert!(end == p(5) || end == p(6));
}

#[test]
fn _2479_t02_打字入口三態() {
    let dir = PartnerDirectory::default();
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
    let dir = PartnerDirectory::default();
    add(&dir, &p(1), "甲", "甲");
    add(&dir, &p(2), "乙", "乙");
    assert_eq!(dir.resolve_address(None, "甲"), Resolve::One(p(1)));
    assert_eq!(dir.resolve_address(Some(&p(2)), "甲"), Resolve::One(p(2)));
    assert_eq!(dir.resolve_address(Some(&p(9)), "甲"), Resolve::NotFound, "代號不認得就不退回用名字猜");
    assert_eq!(dir.resolve_address(None, &p(2).to_string()), Resolve::One(p(2)));
    assert_eq!(dir.resolve_address(None, &p(9).to_string()), Resolve::NotFound);
    alias(&dir, &t(8), &p(1));
    assert_eq!(dir.resolve_address(Some(&t(8)), "乙"), Resolve::One(p(1)));
    assert_eq!(dir.resolve_address(None, &t(8).to_string()), Resolve::One(p(1)));
}

#[test]
fn _2479_t02_目錄檔的別名鍵一律是代號() {
    let mut file = DirectoryFile { version: 1, ..Default::default() };
    file.aliases.insert(t(1), p(2));
    let text = serde_json::to_string(&file).unwrap();
    let back: DirectoryFile = serde_json::from_str(&text).unwrap();
    assert_eq!((back.version, back.aliases.get(&t(1))), (1, Some(&p(2))));
    let named = text.replace(&t(1).to_string(), "小明");
    assert_ne!(named, text, "前提：換得到鍵");
    assert!(serde_json::from_str::<DirectoryFile>(&named).is_err());
}
