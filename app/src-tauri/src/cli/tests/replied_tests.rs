use super::*;
use crate::bridge::core::marks::{write_delivered, Delivered};
use crate::bridge::core::sent_mark_name;

fn deliver(f: &Fx, n: u32, t0: u64) {
    write_delivered(&f.work(), &uid(n), &Delivered { target: "T-乙".into(), from_node: "W".into(), from_agent: "W-政策".into(), t0 }).unwrap();
}

fn sent(f: &Fx, at: u64) {
    std::fs::create_dir_all(f.work().join("sent")).unwrap();
    std::fs::write(f.work().join("sent").join(sent_mark_name("T-乙", "W", "W-政策")), at.to_string()).unwrap();
}

fn ask(f: &Fx, ids: &[String]) -> (i32, String, String) {
    let mut args = vec!["replied"];
    args.extend(ids.iter().map(String::as_str));
    go(&f.env, &args, "")
}

#[test]
fn 直接回信的記號_已回() {
    let f = fx("http://127.0.0.1:1/relay", None);
    std::fs::create_dir_all(f.work().join("replied")).unwrap();
    std::fs::write(f.work().join("replied").join(uid(1)), "1").unwrap();
    let (c, out, _) = ask(&f, &[uid(1)]);
    assert_eq!((c, out.trim().to_string()), (0, format!("{} 已回", uid(1))));
}

#[test]
fn 交付之後寄過信給原寄件人才算已回_交付之前的不算() {
    let f = fx("http://127.0.0.1:1/relay", None);
    deliver(&f, 1, 1000);
    sent(&f, 999);
    let (_, out, _) = ask(&f, &[uid(1)]);
    assert_eq!(out.trim(), format!("{} 未回", uid(1)));
    sent(&f, 1000);
    let (_, out, _) = ask(&f, &[uid(1)]);
    assert_eq!(out.trim(), format!("{} 已回", uid(1)));
}

#[test]
fn 沒有交付記錄時退回讀_pending_json_兩邊都沒有才說查無() {
    let f = fx("http://127.0.0.1:1/relay", None);
    let mut p = crate::bridge::pending::Pending::new(&uid(2), "W", "W-政策", "T-乙", 1000, false);
    p.state = crate::bridge::pending::State::Waiting;
    let rec = crate::bridge::pending::to_record(&p);
    std::fs::create_dir_all(f.work()).unwrap();
    std::fs::write(f.work().join("pending.json"), json!({ "version": 1, "pending": [rec] }).to_string()).unwrap();
    sent(&f, 2000);
    let (_, out, _) = ask(&f, &[uid(2), uid(3)]);
    assert_eq!(out.lines().collect::<Vec<_>>(), vec![format!("{} 已回", uid(2)), format!("{} 查無", uid(3))]);
}

#[test]
fn 編號格式不對就拒絕_不讀任何檔() {
    let f = fx("http://127.0.0.1:1/relay", None);
    for bad in ["../x", "a/b", "a b", ""] {
        let (c, _, err) = go(&f.env, &["replied", bad], "");
        assert_eq!(c, 1, "{bad}");
        assert!(err.contains("格式不對") || err.contains("至少一封"), "{bad}: {err}");
    }
    let (c, _, err) = go(&f.env, &["replied"], "");
    assert_eq!((c, err.contains("至少一封")), (1, true));
}

#[test]
fn json_一個物件_值是代碼() {
    let f = fx("http://127.0.0.1:1/relay", None);
    deliver(&f, 1, 1000);
    let (_, out, _) = ask(&f, &[uid(1), uid(2), "--json".to_string()]);
    assert_eq!(serde_json::from_str::<Value>(out.trim()).unwrap(), json!({ uid(1): "open", uid(2): "unknown" }));
}

#[test]
fn 寄給甲不清乙_同一個視窗收到兩位寄件人的信只清寄過信的那位() {
    let f = fx("http://127.0.0.1:1/relay", None);
    deliver(&f, 1, 1000);
    write_delivered(&f.work(), &uid(2), &Delivered { target: "T-乙".into(), from_node: "W".into(), from_agent: "W-別人".into(), t0: 1000 }).unwrap();
    sent(&f, 2000);
    let (_, out, _) = ask(&f, &[uid(1), uid(2)]);
    assert_eq!(out.lines().collect::<Vec<_>>(), vec![format!("{} 已回", uid(1)), format!("{} 未回", uid(2))]);
}

#[test]
fn 帶回信編號只清指到的那封_同一位寄件人的其他信照舊未回() {
    let f = fx("http://127.0.0.1:1/relay", None);
    deliver(&f, 1, 1000);
    deliver(&f, 2, 1000);
    std::fs::create_dir_all(f.work().join("replied")).unwrap();
    std::fs::write(f.work().join("replied").join(uid(1)), "1").unwrap();
    let (_, out, _) = ask(&f, &[uid(1), uid(2)]);
    assert_eq!(out.lines().collect::<Vec<_>>(), vec![format!("{} 已回", uid(1)), format!("{} 未回", uid(2))]);
}
