use super::typed::{acked, own_letter, steps};
use super::super::owner_submit_it::{book, count, notices, own, put_status, ready_with, submitter, Calls, A, MIN, SID};
use super::*;
use crate::bridge::partner_ops::SubmitOutcome;
use crate::launch::typing::letter::{type_letter, Landing, LETTER_BOOK};
use crate::launch::typing::samples::claude;
use crate::launch::term_port::{TermListed, TermPort, ViewMeta};

const NEW: &str = "asn@0.5.0";

#[derive(Default)]
struct Claude {
    boxed: Mutex<String>,
    sent: Mutex<Vec<String>>,
    pids: Mutex<Vec<u32>>,
    asks_after_paste: std::sync::atomic::AtomicBool,
    asking: std::sync::atomic::AtomicBool,
    gone: std::sync::atomic::AtomicBool,
}

use std::sync::atomic::Ordering::SeqCst;

impl TermPort for Claude {
    fn term_id_of(&self, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn list(&self) -> Vec<TermListed> {
        unreachable!()
    }
    fn text(&self, _: &str) -> Result<String, String> {
        if self.asking.load(SeqCst) {
            return Ok(claude("permission"));
        }
        let text = self.boxed.lock().unwrap();
        let shown = if text.contains('\n') { format!("[Pasted text #1 +{} lines]", text.matches('\n').count()) } else { text.clone() };
        Ok(claude("idle").replace("❯\u{a0}", &format!("❯\u{a0}{shown}")))
    }
    fn meta(&self, _: &str, _: std::time::Duration) -> Result<ViewMeta, String> {
        unreachable!()
    }
    fn send(&self, _: &str, data: &str, paste: bool) -> Result<(), String> {
        let mut boxed = self.boxed.lock().unwrap();
        if paste {
            boxed.push_str(data);
            self.asking.store(self.asks_after_paste.load(SeqCst), SeqCst);
        } else {
            self.sent.lock().unwrap().push(std::mem::take(&mut boxed));
        }
        Ok(())
    }
    fn stop(&self, _: &str) -> Result<(), String> {
        unreachable!()
    }
}

impl Claude {
    fn sent(&self) -> Vec<String> {
        self.sent.lock().unwrap().clone()
    }

    fn holds(&self) -> String {
        self.boxed.lock().unwrap().clone()
    }
}

fn joins(h: &mut H, pane: &Arc<Claude>) -> Calls {
    let pane = pane.clone();
    h.core.set_owner_typer(Arc::new(move |book, _, pid, letter| {
        pane.pids.lock().unwrap().push(pid);
        let seat = if pane.gone.load(SeqCst) { Err("找不到這個夥伴視窗".to_string()) } else { Ok((&*pane as &dyn TermPort, "t1".to_string())) };
        type_letter(seat, book, letter, &|| {})
    }));
    submitter(h, vec![SubmitOutcome::Resolved])
}

fn says(h: &H, state: &str, turn: &str, at: u64) {
    put_status(h, json!({"state": state, "plugin": NEW, "turnId": turn, "mailFormat": 2, "at": at}));
}

async fn ready() -> (H, Arc<Claude>, Calls) {
    let mut h = ready_with("idle", NEW).await;
    says(&h, "idle", "t1", T0);
    let pane = Arc::new(Claude::default());
    let calls = joins(&mut h, &pane);
    (h, pane, calls)
}

async fn pull(h: &mut H, n: u32, now: u64) {
    h.fr.put(own(n, A, true));
    h.core.pull("test", now).await;
}

fn bodies(pane: &Claude) -> Vec<String> {
    pane.sent().iter().map(|t| crate::bridge::mail::frame::read(t).unwrap().body).collect()
}

#[tokio::test]
async fn _9015_本人的話整封打進終端_不經外掛也不經收發室_收下一次() {
    let (mut h, pane, calls) = ready().await;
    pull(&mut h, 1, T0).await;
    let sent = pane.sent();
    let read = crate::bridge::mail::frame::read(&sent[0]).unwrap();
    assert_eq!((read.trust.as_str(), read.id, read.reply, read.body.as_str()), ("owner", Some(uid(1)), Some(true), "內文-1"), "{sent:?}");
    assert_eq!((sent.len(), count(&calls), h.said().len()), (1, 0, 0));
    assert_eq!((h.fr.acked(), notices(&h).len()), (vec![uid(1)], 0));
    assert_eq!(*pane.pids.lock().unwrap(), [5000]);
    assert!(book(&h).contains("\"sent\""));
    h.core.tick(T0 + 35 * MIN).await;
    h.core.pull("poll", T0 + 35 * MIN).await;
    assert_eq!((pane.sent().len(), count(&calls), h.said().len(), notices(&h).len()), (1, 0, 0, 0));
}

#[tokio::test]
async fn _9015_開關關著_照舊交給外掛() {
    assert!(!Config::from_env("T", std::env::temp_dir()).type_owner_mail, "預設關著");
    let (mut h, pane, calls) = ready().await;
    h.core.cfg.type_owner_mail = false;
    pull(&mut h, 1, T0).await;
    assert_eq!((pane.sent().len(), count(&calls)), (0, 1));
}

#[tokio::test]
async fn _9015_外掛讀不懂新格式或沒有外掛_不打進終端() {
    let (mut h, pane, calls) = ready().await;
    put_status(&h, json!({"state": "idle", "plugin": NEW, "turnId": "t1"}));
    pull(&mut h, 1, T0).await;
    assert_eq!((pane.sent().len(), count(&calls), h.said().len()), (0, 1, 0), "照舊交給外掛");
    std::fs::remove_file(h.core.cfg.status_dir.join(format!("{SID}.json"))).unwrap();
    pull(&mut h, 2, T0 + 1).await;
    assert_eq!((pane.sent().len(), count(&calls), h.said().len()), (0, 1, 1), "照舊由收發室轉交");
}

#[tokio::test]
async fn _9015_不是本人的信不打進終端() {
    let (mut h, pane, _) = ready().await;
    for (n, m) in [(1, json!({})), (2, json!({"trust": "owner", "from_agent": A}))] {
        h.fr.put(mail(n, m));
        h.core.pull("test", T0).await;
        assert_eq!((pane.sent().len(), h.said().len()), (0, n as usize));
    }
}

#[tokio::test]
async fn _9015_不在_asn_終端裡_或本人正在框裡打字_照舊交給外掛() {
    let (mut h, pane, calls) = ready().await;
    pane.gone.store(true, SeqCst);
    pull(&mut h, 1, T0).await;
    assert_eq!((pane.sent().len(), count(&calls)), (0, 1));
    pane.gone.store(false, SeqCst);
    *pane.boxed.lock().unwrap() = "我打到一半".into();
    pull(&mut h, 2, T0 + 1).await;
    assert_eq!((pane.sent().len(), count(&calls), pane.holds().as_str()), (0, 2, "我打到一半"));
}

#[tokio::test]
async fn _9015_貼上後跳出權限框_信留在信箱_後面的排著_框關了照順序各送一次() {
    let (mut h, pane, calls) = ready().await;
    pane.asks_after_paste.store(true, SeqCst);
    pull(&mut h, 1, T0).await;
    assert!(h.core.retry_due(T0 + 10_000) && !h.core.retry_due(T0 + 9_999), "十秒後自己再看");
    pull(&mut h, 2, T0 + 10_000).await;
    assert_eq!((pane.sent().len(), count(&calls), h.said().len(), h.fr.acked().len(), notices(&h).len()), (0, 0, 0, 0, 0));
    pane.asks_after_paste.store(false, SeqCst);
    pane.asking.store(false, SeqCst);
    h.core.pull("retry", T0 + 20 * MIN).await;
    assert_eq!(bodies(&pane), ["內文-1", "內文-2"]);
    assert_eq!((count(&calls), h.said().len(), h.fr.acked(), notices(&h).len()), (0, 0, vec![uid(1), uid(2)], 0));
}

#[tokio::test]
async fn _9015_字一直留在框裡_滿三十分鐘跟寄件人說一次_不改走別條() {
    let (mut h, pane, calls) = ready().await;
    pane.asks_after_paste.store(true, SeqCst);
    pull(&mut h, 1, T0).await;
    h.core.pull("retry", T0 + 30 * MIN - 1).await;
    assert!(notices(&h).is_empty());
    for at in [30 * MIN, 31 * MIN] {
        h.core.pull("retry", T0 + at).await;
    }
    let said = notices(&h);
    assert!(said.len() == 1 && said[0].contains("已經打進它的終端") && !said[0].contains("外掛"), "{said:?}");
    assert_eq!((pane.sent().len(), count(&calls), h.said().len(), h.fr.acked()), (0, 0, 0, vec![uid(1)]));
}

#[tokio::test]
async fn _9015_打到一半程式結束_開關關了或終端沒了也不重送_只說一次() {
    for (on, gone) in [(true, false), (true, true), (false, false)] {
        let (h, ..) = ready().await;
        std::fs::write(h.work.path().join(LETTER_BOOK), json!({ (uid(1)): {"state": "typing", "at": T0} }).to_string()).unwrap();
        let mut h = h.reopened(T0).await;
        let pane = Arc::new(Claude::default());
        let calls = joins(&mut h, &pane);
        h.core.cfg.type_owner_mail = on;
        pane.gone.store(gone, SeqCst);
        pull(&mut h, 1, T0).await;
        assert_eq!((pane.sent().len(), count(&calls), h.said().len(), notices(&h).len()), (0, 0, 0, 1), "{on} {gone}");
        assert_eq!(h.fr.acked(), [uid(1)]);
    }
}

#[tokio::test]
async fn _9015_打字紀錄讀不了_之前寄的不重送只說一次_之後寄的照舊交給外掛() {
    for on in [true, false] {
        let (h, ..) = ready().await;
        std::fs::write(h.work.path().join(LETTER_BOOK), "壞掉").unwrap();
        let mut h = h.reopened(T0).await;
        let pane = Arc::new(Claude::default());
        let calls = joins(&mut h, &pane);
        h.core.cfg.type_owner_mail = on;
        let sent_at = |n: u32, ms: u64| {
            let mut m = own(n, A, true);
            m["created_at"] = json!(crate::quota_core::iso_secs(ms as i64));
            m
        };
        h.fr.put(sent_at(1, T0 - MIN));
        h.fr.put(own(2, A, true));
        h.core.pull("test", T0 + 1).await;
        let said = notices(&h);
        assert!(said.len() == 2 && said.iter().all(|s| s.contains("打字紀錄讀不了") && !s.contains("外掛")), "{said:?}");
        assert_eq!((pane.sent().len(), count(&calls), h.said().len(), h.fr.acked()), (0, 0, 0, vec![uid(1), uid(2)]), "{on}");
        h.fr.put(sent_at(3, T0 + 5 * MIN));
        h.core.pull("test", T0 + 5 * MIN).await;
        assert_eq!((pane.sent().len(), count(&calls), notices(&h).len()), (0, 1, 2), "{on}");
    }
}

#[tokio::test]
async fn _9015_打字的程式當掉_還沒打的照舊交給外掛() {
    let (mut h, _, calls) = ready().await;
    h.core.set_owner_typer(Arc::new(|_, _, _, _| -> Landing { panic!("打字時當掉") }));
    pull(&mut h, 1, T0).await;
    assert_eq!((count(&calls), h.fr.acked()), (1, vec![uid(1)]));
}

async fn on_the_ledger() -> (H, Arc<Claude>, Calls) {
    let (mut h, pane, calls) = ready().await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    (h, pane, calls)
}

#[tokio::test]
async fn _9015_帳本上的信打進終端_那一輪做完才算做完() {
    let (mut h, pane, calls) = on_the_ledger().await;
    assert_eq!((pane.sent().len(), count(&calls), steps(&h)), (1, 0, vec!["claimed".to_string(), "injected".into()]));
    says(&h, "busy", "t2", T0 + 6_000);
    h.core.tick(T0 + 3 * MIN).await;
    assert_eq!(acked(&h), 0);
    says(&h, "idle", "t2", T0 + 4 * MIN);
    h.core.tick(T0 + 4 * MIN + 6_000).await;
    assert_eq!((acked(&h), pane.sent().len(), count(&calls), h.said().len()), (json!(1), 1, 0, 0));
}

#[tokio::test]
async fn _9015_那一輪做到一半當掉_接回來後重打一次() {
    let (mut h, pane, calls) = on_the_ledger().await;
    says(&h, "busy", "t2", T0 + 6_000);
    h.core.tick(T0 + 7_000).await;
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    std::fs::write(h.sessions.path().join("5001.json"), json!({"pid": 5001, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    says(&h, "idle", "", T0 + MIN);
    h.core.refresh_roster(T0 + MIN).await;
    h.core.tick(T0 + MIN).await;
    h.core.pull("retry", T0 + MIN + 1).await;
    assert_eq!(bodies(&pane), ["內文-1", "內文-1"]);
    assert_eq!((count(&calls), h.said().len(), pane.pids.lock().unwrap().clone()), (0, 0, vec![5000, 5001]));
}
