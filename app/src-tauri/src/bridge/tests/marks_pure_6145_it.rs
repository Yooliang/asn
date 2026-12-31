use crate::bridge::core::marks::{replied_directly_in, sent_to_sender_in, Delivered};
use crate::bridge::core::sent_mark_name;

const ID: &str = "aaaaaaaa-0000-0000-0000-000000000001";

fn mail(sender: &str) -> Delivered {
    Delivered { target: "T-乙".into(), target_id: None, from_node: "W".into(), from_agent: sender.into(), t0: 1000 }
}

fn put(dir: &std::path::Path, kind: &str, file: &str, body: &str) {
    std::fs::create_dir_all(dir.join(kind)).unwrap();
    std::fs::write(dir.join(kind).join(file), body).unwrap();
}

#[test]
fn 直接回信的記號_有檔才算已回() {
    let d = tempfile::tempdir().unwrap();
    let none = Default::default();
    assert!(!replied_directly_in(d.path(), &none, ID));
    put(d.path(), "replied", ID, "1");
    assert!(replied_directly_in(d.path(), &none, ID));
    assert!(!replied_directly_in(d.path(), &none, "aaaaaaaa-0000-0000-0000-000000000002"));
}

#[test]
fn _5162_帳本記了回過_資料夾沒有也算已回() {
    let d = tempfile::tempdir().unwrap();
    let ledger: crate::key_tables::MailIdSet = [ID.to_string()].into_iter().collect();
    assert!(replied_directly_in(d.path(), &ledger, ID));
    assert!(!replied_directly_in(d.path(), &ledger, "aaaaaaaa-0000-0000-0000-000000000002"));
}

#[test]
fn 寄給原寄件人的記號_時間不早於交付才算_三種檔名都認() {
    let d = tempfile::tempdir().unwrap();
    assert!(!sent_to_sender_in(d.path(), &mail("W-政策")));
    put(d.path(), "sent", &sent_mark_name("T-乙", "W", "W-政策"), "999");
    assert!(!sent_to_sender_in(d.path(), &mail("W-政策")), "比交付早的不算");
    put(d.path(), "sent", &sent_mark_name("T-乙", "W", "W-政策"), "1000");
    assert!(sent_to_sender_in(d.path(), &mail("W-政策")), "等於交付時間算");
    let node_only = tempfile::tempdir().unwrap();
    put(node_only.path(), "sent", &sent_mark_name("T-乙", "W", ""), "2000");
    assert!(sent_to_sender_in(node_only.path(), &mail("W-政策")), "只寄給該節點也算");
    let person = tempfile::tempdir().unwrap();
    let alias = "u:3cda66252c34";
    put(person.path(), "sent", &sent_mark_name("T-乙", alias, ""), "2000");
    assert!(sent_to_sender_in(person.path(), &mail(alias)), "寄給本人代號也算");
    assert!(!sent_to_sender_in(person.path(), &mail("W-政策")), "不是本人代號就不算");
}
