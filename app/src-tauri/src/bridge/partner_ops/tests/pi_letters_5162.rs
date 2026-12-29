use super::pi_handover::{hand_over, inbox, opened, pi_is_awake, scene, unread, OLD};
use super::*;
use crate::bridge::engines::pi_letters::{letter_seen, spool_letter};
use crate::bridge::engines::{pi, LetterSeen};

const LETTER: &str = "00000000-0000-0000-0000-000000000001";

fn give(home: &Path, sid: &str) {
    spool_letter(home, sid, LETTER, "小丙", "來信", NOW).unwrap();
}

fn seen(home: &Path, open: &[&str]) -> LetterSeen {
    letter_seen(home, OLD, LETTER, |sid| open.contains(&sid), |pid, _| pid == 4900).unwrap()
}

fn takes(home: &Path, sid: &str, receipt: Value) {
    let done = inbox(home, sid).join("done");
    std::fs::create_dir_all(&done).unwrap();
    std::fs::rename(inbox(home, sid).join(format!("{LETTER}.json")), done.join(format!("{LETTER}.json"))).unwrap();
    std::fs::write(done.join(format!("{LETTER}.json")), receipt.to_string()).unwrap();
}

#[test]
fn _5162_pi_換班時進來的帳本信_留著也算還在排_交給新的之後照樣看得到做完沒() {
    let r = scene();
    let home = r.env.pi_home.clone();
    let (late, held) = (home.clone(), Arc::new(Mutex::new(vec![])));
    let saw = held.clone();
    pi_is_awake(&r, move || {
        if !inbox(&late, OLD).join("held").exists() {
            give(&late, OLD);
        } else {
            saw.lock().unwrap().push(seen(&late, &[]));
        }
    });
    give(&home, OLD);
    assert_eq!(hand_over(&r).status, "ok");
    let held = held.lock().unwrap().clone();
    assert!(!held.is_empty() && held.iter().all(|s| *s == LetterSeen::Queued), "換班還沒完，不收回去重給：{held:?}");
    let sid = opened().remove(0).sid;
    assert_eq!(unread(&home, &sid), [format!("{LETTER}.json")]);
    let entry: Value = serde_json::from_str(&std::fs::read_to_string(inbox(&home, &sid).join(format!("{LETTER}.json"))).unwrap()).unwrap();
    assert_eq!(entry["ledger"], true, "新的那個也知道要回報");
    assert_eq!(seen(&home, &[&sid]), LetterSeen::Queued);
    takes(&home, &sid, json!({ "v": 1, "id": LETTER, "ledger": true, "step": "in", "ran": true, "pid": 4900, "at": NOW }));
    assert_eq!(seen(&home, &[&sid]), LetterSeen::Entered { ran: true });
    std::fs::write(inbox(&home, &sid).join("done").join(format!("{LETTER}.json")), json!({ "v": 1, "id": LETTER, "ledger": true, "step": "over" }).to_string()).unwrap();
    assert_eq!(seen(&home, &[&sid]), LetterSeen::Over);
}

#[test]
fn _5162_pi_換班後新的沒開成_留著的帳本信收回去交給帳本_不會又被放回收件匣做兩次() {
    let r = scene();
    let home = r.env.pi_home.clone();
    give(&home, OLD);
    r.env.pi_launch_fail.store(true, Ordering::SeqCst);
    assert_eq!(hand_over(&r).status, "failed");
    assert_eq!(seen(&home, &[]), LetterSeen::Cut);
    assert_eq!(pi::settle_held(&home, |sid| sid == OLD).unwrap(), 0);
    assert!(unread(&home, OLD).is_empty());
}

#[test]
fn _5162_pi_換班沒換成_帳本信還給舊的_還是同一封() {
    let r = scene();
    let home = r.env.pi_home.clone();
    give(&home, OLD);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    assert_eq!(hand_over(&r).status, "failed");
    assert_eq!((seen(&home, &[OLD]), unread(&home, OLD)), (LetterSeen::Queued, vec![format!("{LETTER}.json")]));
}

#[test]
fn _5162_pi_連換兩次班_從第一個視窗也找得到信現在在哪() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    let mut from = OLD.to_string();
    give(home, OLD);
    for next in ["second", "third"] {
        pi::hold_inbox(home, &from).unwrap();
        pi::mail_goes_to(home, &from, Some(next)).unwrap();
        pi::release_inbox(home, &from);
        assert_eq!(pi::settle_held(home, |sid| sid == next).unwrap(), 1);
        from = next.into();
    }
    assert_eq!(seen(home, &["third"]), LetterSeen::Queued);
    assert_eq!(seen(home, &["second"]), LetterSeen::Cut);
    assert!(unread(home, "third").is_empty(), "第三個視窗也沒了，收回來");
}
