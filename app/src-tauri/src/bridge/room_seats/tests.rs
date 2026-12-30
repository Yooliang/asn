use super::*;
use serde_json::json;

const NOW: u64 = 1_793_000_000_000;

fn p(n: u32) -> PartnerId {
    format!("p_{n:020}").parse().unwrap()
}

fn g1(here: &[(&str, u64)]) -> Value {
    json!({"id": "g1", "last_seq": 90, "mine": here.iter().map(|(m, read)| json!({"member": m, "read_seq": read})).collect::<Vec<_>>()})
}

struct Rig {
    dir: tempfile::TempDir,
    cursors: Cursors,
    seats: Seats,
}

impl Rig {
    fn new(put: &[(&str, u64)]) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let mut cursors = Cursors::load(dir.path());
        for (m, v) in put {
            cursors.set(&Cursors::key("g1", m), *v).unwrap();
        }
        Rig { cursors, seats: Seats::load(dir.path()).0, dir }
    }

    fn go(&mut self, here: &[(&str, u64, u32)]) -> Vec<(String, String)> {
        let who: Vec<(String, PartnerId)> = here.iter().map(|(m, _, n)| (m.to_string(), p(*n))).collect();
        let room = g1(&here.iter().map(|(m, read, _)| (*m, *read)).collect::<Vec<_>>());
        self.seats.settle(&room, &who, &mut self.cursors, NOW).unwrap().into_iter().map(|m| (m.from, m.to)).collect()
    }

    fn at(&self, member: &str) -> Option<u64> {
        self.cursors.get(&Cursors::key("g1", member))
    }
}

#[test]
fn 改名後位置跟著走_編號不變_重開也記得() {
    let mut r = Rig::new(&[("T~小明", 7)]);
    assert!(r.go(&[("T~小明", 1, 1)]).is_empty());
    let before = r.seats.mail_id("g1", 8, "T~小明");
    assert_eq!(before, room_uuid("g1", 8, "T~小明"), "沒改名的編號和以前一樣，升級時對得上");
    assert_eq!(r.go(&[("T~小華", 1, 1)]), [("T~小明".to_string(), "T~小華".to_string())]);
    assert_eq!((r.at("T~小明"), r.at("T~小華"), r.seats.mail_id("g1", 8, "T~小華")), (None, Some(7), before.clone()));
    let (again, note) = Seats::load(r.dir.path());
    assert_eq!((again.mail_id("g1", 8, "T~小華"), note), (before, None));
    assert_eq!(Cursors::load(r.dir.path()).get("g1|T~小華"), Some(7));
}

#[test]
fn 兩位互換名字_各拿各的位置和編號() {
    let mut r = Rig::new(&[("T~小明", 7), ("T~小寶", 40)]);
    r.go(&[("T~小明", 1, 1), ("T~小寶", 1, 2)]);
    r.go(&[("T~小寶", 1, 1), ("T~小明", 1, 2)]);
    assert_eq!((r.at("T~小寶"), r.at("T~小明")), (Some(7), Some(40)));
    assert_eq!(r.seats.mail_id("g1", 9, "T~小寶"), room_uuid("g1", 9, "T~小明"));
    assert_eq!(r.seats.mail_id("g1", 9, "T~小明"), room_uuid("g1", 9, "T~小寶"));
}

#[test]
fn 別人接手用過的名字_不拿前一位的位置_編號也不撞() {
    let mut r = Rig::new(&[("T~小明", 50)]);
    r.go(&[("T~小明", 1, 1)]);
    r.go(&[("T~小華", 1, 1), ("T~小明", 3, 2)]);
    assert_eq!((r.at("T~小華"), r.at("T~小明")), (Some(50), None), "新來的那位從頭照後台的算");
    assert_ne!(r.seats.mail_id("g1", 51, "T~小華"), r.seats.mail_id("g1", 51, "T~小明"));

    let mut gone = Rig::new(&[("T~小明", 50)]);
    gone.go(&[("T~小明", 1, 1)]);
    gone.go(&[("T~小明", 3, 2)]);
    assert_eq!(gone.at("T~小明"), None);
}

#[test]
fn 升級時剛好改過名_只剩一個對不上的舊位置就接上_不會往回也不亂認() {
    let mut r = Rig::new(&[("T~小明", 7), ("T~小寶", 40)]);
    assert_eq!(r.go(&[("T~小華", 2, 1), ("T~小寶", 1, 2)]).len(), 1);
    assert_eq!((r.at("T~小華"), r.at("T~小明")), (Some(7), None));
    assert_eq!(r.seats.mail_id("g1", 8, "T~小華"), room_uuid("g1", 8, "T~小明"));

    let mut ahead = Rig::new(&[("T~小明", 7)]);
    ahead.go(&[("T~小華", 30, 1)]);
    assert_eq!(ahead.at("T~小華"), Some(30));

    let mut two = Rig::new(&[("T~小明", 7), ("T~阿華", 60)]);
    assert!(two.go(&[("T~小華", 2, 1)]).is_empty());
    assert_eq!((two.at("T~小華"), two.at("T~小明"), two.at("T~阿華")), (None, Some(7), Some(60)));
}

#[test]
fn 夥伴換號_位置和編號照舊() {
    let mut r = Rig::new(&[("T~小明", 7)]);
    r.go(&[("T~小明", 1, 1)]);
    r.seats.rekey(&p(1), &p(9)).unwrap();
    r.go(&[("T~小華", 1, 9)]);
    assert_eq!((r.at("T~小華"), r.seats.mail_id("g1", 8, "T~小華")), (Some(7), room_uuid("g1", 8, "T~小明")));
}

#[test]
fn 認不出是誰時照名字算_記錄壞掉就重來() {
    let mut r = Rig::new(&[("T~小明", 7)]);
    r.go(&[("T~小明", 1, 1)]);
    let room = g1(&[("T~小寶", 3)]);
    assert!(r.seats.settle(&room, &[], &mut r.cursors, NOW).unwrap().is_empty());
    assert_eq!((r.at("T~小明"), r.seats.mail_id("g1", 4, "T~小寶")), (Some(7), room_uuid("g1", 4, "T~小寶")));
    std::fs::write(r.dir.path().join(FILE), "[{壞").unwrap();
    let (seats, note) = Seats::load(r.dir.path());
    assert!(seats.list.is_empty() && note.is_some());
}
