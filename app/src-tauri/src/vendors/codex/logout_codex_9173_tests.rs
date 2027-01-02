use super::super::logout::{count, CloseFail, OpenCount};
use super::codex_manage_1917::{case_on, Case, T};
use super::*;
use crate::bridge::known::Known;
use crate::launch::logout_list::Row;
use crate::launch::stuck_resume::PartnerRef;

fn in_asn_terminal(on: bool, status: &'static str) -> Case {
    let c = case_on(true, on);
    c.set_look(status);
    c.desk.lets_go.store(true, Ordering::SeqCst);
    c.r.os().mux_sess.lock().unwrap().insert(610, "7".into());
    c.r.env.others.lock().unwrap().push(PartnerRef { id: "7".into(), name: "小寇".into(), session_id: String::new(), mux: true, gui_pid: 500, started_ms: Some(1), cwd: "/w".into() });
    c
}

fn counted(c: &Case) -> OpenCount {
    count(&c.ops.open_now(&Known::default()).unwrap())
}

fn close(c: &Case) -> (Result<(), CloseFail>, Vec<Row>) {
    let saved = Mutex::new(Vec::new());
    let out = c.ops.close_all(&Known::default(), &|rows| {
        assert!(c.r.terminated().is_empty() || !saved.lock().unwrap().is_empty(), "先存名單才關");
        saved.lock().unwrap().push(rows.to_vec());
        Ok(())
    });
    (out, saved.into_inner().unwrap().into_iter().next().unwrap())
}

#[test]
fn _9173_終端裡的_codex_夥伴_算進開著的那幾位_忙著也關_名單記對話編號() {
    let c = in_asn_terminal(true, "busy");
    assert_eq!(counted(&c), OpenCount { open: 1, busy: 1, pi: 0, outside: 0, other: 0 }, "同一個窗格不能再算一次「其他 AI」");
    let (out, saved) = close(&c);
    assert_eq!((out, saved.len()), (Ok(()), 1));
    let row = &saved[0];
    assert_eq!((row.engine.as_str(), row.session.as_str(), row.name.as_str(), row.id.as_ref()), ("codex", T, "小寇", Some(&c.who)));
    assert_eq!(row.cwd, c.r.work.to_string_lossy());
    let mut dead = c.r.terminated();
    dead.sort_unstable();
    assert_eq!(dead, [610, 611], "別人的 Codex 不動");
    assert!(c.r.os().mux_stopped.lock().unwrap().contains(&"7".to_string()));
    assert_eq!(*c.desk.released.lock().unwrap(), [T], "背景服務還佔著的對話要放開，登入才接得回來");
}

#[test]
fn _9173_開關沒開_照舊當成其他_ai_一起關_不說會接回來() {
    let c = in_asn_terminal(false, "idle");
    assert_eq!(counted(&c), OpenCount { open: 0, busy: 0, pi: 0, outside: 0, other: 1 });
    let (out, saved) = close(&c);
    assert_eq!((out, saved[0].engine.as_str()), (Ok(()), "terminal"));
}

#[test]
fn _9173_還沒有對話紀錄的接不回來_照舊當成其他_ai() {
    let c = in_asn_terminal(true, "idle");
    *c.desk.look.lock().unwrap() = Some(Ok(None));
    assert_eq!(counted(&c), OpenCount { open: 0, busy: 0, pi: 0, outside: 0, other: 1 });
}

#[test]
fn _9173_對話讀不到時照樣記下來_不說他閒著() {
    let c = in_asn_terminal(true, "idle");
    *c.desk.look.lock().unwrap() = Some(Err("讀不到".into()));
    let mut known = Known::default();
    known.touch(&c.who, "小寇", "codex", NOW);
    known.set_facts(&c.who, crate::bridge::known::WindowFacts { session: T.into(), cwd: "/專案".into(), asn_opened: true, ..Default::default() });
    let open = c.ops.open_now(&known).unwrap();
    assert_eq!(count(&open), OpenCount { open: 1, busy: 1, pi: 0, outside: 0, other: 0 });
    assert_eq!((open[0].row.session.as_str(), open[0].row.cwd.as_str()), (T, "/專案"));
}

#[test]
fn _9173_自己在終端機開的_codex_不關() {
    let c = case_on(true, true);
    assert_eq!(counted(&c), OpenCount { open: 0, busy: 0, pi: 0, outside: 1, other: 0 });
    assert_eq!(close(&c), (Ok(()), Vec::new()));
    assert!(c.r.terminated().is_empty());
}

#[test]
fn _9173_看不出忙不忙就當成在忙_閒著才算閒著() {
    for (status, busy) in [("unknown", 1), ("idle", 0)] {
        assert_eq!(counted(&in_asn_terminal(true, status)).busy, busy, "{status}");
    }
}

#[test]
fn _9173_同一個視窗剛換過對話_只記新的那一段() {
    let other = "01a2b5d4-1111-7192-893f-f8e5443265ff";
    for newest in [T, other] {
        let c = in_asn_terminal(true, "idle");
        rig_directory(&c.r, vec![rig_seen(&c.r, "codex", "另一段", Some(other), None), rig_seen(&c.r, "codex", "小寇", Some(T), None)]);
        c.ops.set_directory(c.r.ops.directory.lock().unwrap().clone().unwrap());
        c.desk.open.lock().unwrap().push(other.into());
        c.desk.since.lock().unwrap().push((newest.into(), 9));
        c.r.os().talk_at.lock().unwrap().extend([(other.to_string(), 610), (T.to_string(), 610)]);
        let open = c.ops.open_now(&Known::default()).unwrap();
        assert_eq!(open.iter().map(|p| p.row.session.as_str()).collect::<Vec<_>>(), [newest]);
    }
}

#[test]
fn _9173_受保護的那一位不算也不關() {
    let c = in_asn_terminal(true, "idle");
    c.r.env.others.lock().unwrap().clear();
    rig_directory(&c.r, vec![rig_seen(&c.r, "codex", "T-收發室", Some(T), None)]);
    c.ops.set_directory(c.r.ops.directory.lock().unwrap().clone().unwrap());
    c.r.os().talk_at.lock().unwrap().push((T.into(), 610));
    assert_eq!(counted(&c), OpenCount::default());
    assert_eq!(close(&c), (Ok(()), Vec::new()));
    assert!(c.r.terminated().is_empty());
}

#[test]
fn _9173_同一台電腦別人登入時開的_不算也不關() {
    let c = in_asn_terminal(true, "idle");
    c.r.env.others.lock().unwrap().clear();
    c.r.os().talk_at.lock().unwrap().push((T.into(), 610));
    crate::bridge::own_windows::set_for_test(Some(Box::new(|pid, _| ![610, 611].contains(&pid))));
    let (seen, out) = (counted(&c), close(&c));
    crate::bridge::own_windows::set_for_test(None);
    assert_eq!((seen.open, seen.outside, out), (0, 0, (Ok(()), Vec::new())));
    assert!(c.r.terminated().is_empty());
}

#[test]
fn _9173_關不掉的列出名字() {
    let c = in_asn_terminal(true, "idle");
    c.r.os().immortal.lock().unwrap().insert(610);
    assert_eq!(close(&c).0, Err(CloseFail::Left(vec!["小寇".into()])));
}
