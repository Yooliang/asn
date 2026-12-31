use super::super::pi::{write_inbox, PiEngine};
use super::super::pi_letters::{letter_seen, spool_letter, LETTERS_EXT};
use super::super::{Engine, EngineCtx, LetterSeen, PidBook};
use super::*;
use serde_json::json;
use std::sync::Arc;

const OLD: &str = "0198f000-1111-7222-8333-444444444444";
const NEW: &str = "0198f000-2222-7222-8333-444444444444";
const LETTER: &str = "a1b2c3d4-0000-4000-8000-000000000001";

fn comes_online(home: &Path, sid: &str) {
    let v = json!({ "v": 1, "engine": "pi", "ext": LETTERS_EXT, "sessionId": sid, "name": "小丙", "pid": std::process::id(), "cwd": "D:/g/x", "state": "idle", "at": crate::heartbeat::now_ms() });
    std::fs::create_dir_all(windows_dir(home)).unwrap();
    std::fs::write(windows_dir(home).join(format!("{sid}.json")), v.to_string()).unwrap();
}

fn goes_offline(home: &Path, sid: &str) {
    std::fs::remove_file(windows_dir(home).join(format!("{sid}.json"))).unwrap();
}

fn unread(home: &Path, sid: &str) -> usize {
    waiting_mail(&inbox_dir(home).join(sid)).unwrap().len()
}

fn engine(home: &Path) -> PiEngine {
    let (events, _) = tokio::sync::mpsc::unbounded_channel();
    PiEngine::new(EngineCtx { log: Arc::new(|_| {}), work_dir: home.into(), home: home.into(), agents_file: home.join("a.json"), env: Arc::new(vec![]), events, notify: Arc::new(|_| {}), pids: PidBook::new(home), data_dir: None, handoff_dir: None })
}

#[tokio::test]
async fn _1918_引擎每輪看名單時_把換班留著的信放回去_給晚上線的新視窗或後來喚醒的舊對話() {
    for (next, back) in [(Some(NEW), NEW), (None, OLD)] {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        let pi = engine(home);
        comes_online(home, OLD);
        write_inbox(home, OLD, LETTER, "小丙", "來信", crate::heartbeat::now_ms()).unwrap();
        assert_eq!(hold_inbox(home, OLD).unwrap(), 1);
        pi.list().await.unwrap();
        assert_eq!(unread(home, OLD), 0, "還在等交接，舊視窗在線也不能搬回去");
        goes_offline(home, OLD);
        mail_goes_to(home, OLD, next).unwrap();
        release_inbox(home, OLD);
        pi.list().await.unwrap();
        assert_eq!((unread(home, OLD), unread(home, NEW)), (0, 0), "都還沒上線先留著");
        comes_online(home, back);
        pi.list().await.unwrap();
        assert_eq!(unread(home, back), 1, "{back}");
    }
}

#[test]
fn _1918_信跟去新視窗以後_用舊的對話編號還查得到_不會當成中斷再送一次() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    let seen = |on: &str| letter_seen(home, OLD, LETTER, |sid| sid == on, |_, _| true);
    comes_online(home, OLD);
    comes_online(home, NEW);
    spool_letter(home, OLD, LETTER, "小丙", "來信", 1).unwrap();
    hold_inbox(home, OLD).unwrap();
    assert_eq!(seen("沒有人"), Some(LetterSeen::Queued), "留著的時候");
    mail_goes_to(home, OLD, Some(NEW)).unwrap();
    release_inbox(home, OLD);
    assert_eq!(settle_held(home, |sid| sid == NEW).unwrap(), 1);
    assert_eq!(seen(NEW), Some(LetterSeen::Queued), "在新視窗的收件匣");
    assert_eq!(unread(home, NEW), 1);
    let (from, done) = (inbox_dir(home).join(NEW).join(format!("{LETTER}.json")), inbox_dir(home).join(NEW).join("done"));
    std::fs::create_dir_all(&done).unwrap();
    std::fs::remove_file(from).unwrap();
    std::fs::write(done.join(format!("{LETTER}.json")), json!({ "ledger": true, "step": "over", "at": 1 }).to_string()).unwrap();
    assert_eq!(seen(NEW), Some(LetterSeen::Over), "新視窗看完了");
}

#[test]
fn _1918_放行後新視窗還沒登記_查信不會把它刪掉_登記了照樣搬過去() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    comes_online(home, OLD);
    comes_online(home, NEW);
    spool_letter(home, OLD, LETTER, "小丙", "來信", 1).unwrap();
    hold_inbox(home, OLD).unwrap();
    mail_goes_to(home, OLD, Some(NEW)).unwrap();
    release_inbox(home, OLD);
    assert_eq!(settle_held(home, |_| false).unwrap(), 0);
    assert_eq!(letter_seen(home, OLD, LETTER, |_| false, |_, _| true), Some(LetterSeen::Queued));
    assert_eq!(settle_held(home, |sid| sid == NEW).unwrap(), 1);
    assert_eq!(unread(home, NEW), 1);
}

#[test]
fn _1918_新視窗沒開成_或等了十分鐘都沒來_信退回帳本照名字重寄_不會一直綁在舊的對話() {
    for never_opened in [true, false] {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        comes_online(home, OLD);
        spool_letter(home, OLD, LETTER, "小丙", "來信", 1).unwrap();
        hold_inbox(home, OLD).unwrap();
        mail_goes_to(home, OLD, Some(NEW)).unwrap();
        release_inbox(home, OLD);
        if never_opened {
            mail_goes_to(home, OLD, None).unwrap();
        } else {
            let note = std::fs::File::options().write(true).open(inbox_dir(home).join(OLD).join(NEXT_FILE)).unwrap();
            note.set_modified(std::time::SystemTime::now() - NEXT_WAIT).unwrap();
        }
        assert_eq!(letter_seen(home, OLD, LETTER, |_| false, |_, _| true), Some(LetterSeen::Cut), "{never_opened}");
        assert_eq!(settle_held(home, |_| true).unwrap(), 0, "退回帳本的那封不能再送一次");
    }
}
