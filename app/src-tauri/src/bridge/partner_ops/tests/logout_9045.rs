use super::super::logout::{count, CloseFail, OpenCount};
use super::*;
use crate::bridge::known::Known;
use crate::launch::logout_list::Row;
use crate::launch::stuck_resume::PartnerRef;

fn asn_rig(status: &'static str) -> Rig {
    let r = rig(Opt { allow_first: 0, status, ..Opt::default() });
    r.os().mux_sess.lock().unwrap().insert(220, "7".into());
    for pid in [220, 231] {
        from_cli(&r, pid);
    }
    r
}

fn from_cli(r: &Rig, pid: u32) {
    let file = r.sessions.join(format!("{pid}.json"));
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    v["entrypoint"] = json!("cli");
    std::fs::write(&file, v.to_string()).unwrap();
}

fn close(r: &Rig) -> (Result<(), CloseFail>, Vec<Vec<Row>>) {
    let saved = Mutex::new(Vec::new());
    let out = r.ops.close_all(&Known::default(), &|rows| {
        assert!(r.terminated().is_empty() || !saved.lock().unwrap().is_empty(), "先存名單才關");
        saved.lock().unwrap().push(rows.to_vec());
        Ok(())
    });
    (out, saved.into_inner().unwrap())
}

fn waiting_pane(id: &str, who: &str) -> PartnerRef {
    PartnerRef { id: id.into(), name: who.into(), session_id: "sid-wait".into(), mux: true, gui_pid: 500, started_ms: Some(1), cwd: "/w".into() }
}

#[test]
fn _9045_先存名單再關_遠端管理關著也關得掉_使用者自己開的不碰() {
    let r = asn_rig("busy");
    let open = r.ops.open_now(&Known::default()).unwrap();
    assert_eq!(count(&open), OpenCount { open: 1, busy: 1, pi: 0, outside: 1, other: 0 });

    let (out, saved) = close(&r);
    assert_eq!(out, Ok(()));
    assert_eq!(saved.len(), 1);
    let row = &saved[0][0];
    assert_eq!((saved[0].len(), row.name.as_str(), row.session.as_str(), row.engine.as_str()), (1, "目標", "sid-220", "claude"));
    assert_eq!(row.perm, ["--dangerously-skip-permissions"]);
    assert_eq!(row.cwd, r.work.to_string_lossy());
    assert!(r.terminated().contains(&220) && !r.terminated().contains(&231), "{:?}", r.terminated());
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), ["7"]);
}

#[test]
fn _9045_名單存不進去_一位都不關() {
    let r = asn_rig("idle");
    let out = r.ops.close_all(&Known::default(), &|_| Err("磁碟滿了".into()));
    assert_eq!(out, Err(CloseFail::NotSaved("磁碟滿了".into())));
    assert!(r.terminated().is_empty());
}

#[test]
fn _9045_關不掉的列出名字() {
    let r = asn_rig("idle");
    r.env.partners.lock().unwrap().push(waiting_pane("9", "等按確認"));
    r.env.others.lock().unwrap().push(waiting_pane("11", "小葛"));
    r.os().immortal.lock().unwrap().extend([220, 9, 11]);
    assert_eq!(close(&r).0, Err(CloseFail::Left(vec!["目標".into(), "等按確認".into(), "小葛".into()])));
}

#[test]
fn _9045_換班或別的操作做到一半_先不關() {
    let r = asn_rig("idle");
    let id = rig_partners(&r, &[(220, "目標")]).remove(0);
    r.os().started.lock().unwrap().insert(220, 1_000);
    let key = [super::super::lock_key(&id.to_string())];
    assert!(r.ops.claim(&key));
    assert_eq!(close(&r).0, Err(CloseFail::Left(vec!["目標".into()])));
    assert!(r.terminated().is_empty());
    r.ops.release(&key);
    assert_eq!(close(&r).0, Ok(()));
    assert!(r.ops.claim(&key), "關完要放掉操作位");
}

#[test]
fn _9045_停在確認畫面還沒進對話的窗格也關_同一位不算兩次() {
    let r = asn_rig("idle");
    r.env.partners.lock().unwrap().extend([waiting_pane("7", "目標"), waiting_pane("9", "等按確認")]);
    assert_eq!(count(&r.ops.open_now(&Known::default()).unwrap()).open, 2);
    let (out, saved) = close(&r);
    assert_eq!(out, Ok(()));
    let mut names: Vec<&str> = saved[0].iter().map(|p| p.name.as_str()).collect();
    names.sort();
    assert_eq!(names, ["目標", "等按確認"]);
    assert!(r.os().mux_stopped.lock().unwrap().contains(&"9".to_string()));
}

#[test]
fn _9045_asn_開的_pi_也關_記下對話編號() {
    let r = asn_rig("idle");
    put_pi_window(&r, "小丙", 4001);
    r.os().alive.lock().unwrap().insert(4001);
    r.os().table.lock().unwrap().push(p(4001, 1, "node.exe"));
    r.os().started.lock().unwrap().insert(4001, NOW - 60_000);
    r.os().mux_sess.lock().unwrap().insert(4001, "8".into());
    let (out, saved) = close(&r);
    assert_eq!(out, Ok(()));
    let pi = saved[0].iter().find(|p| p.engine == "pi").unwrap();
    assert_eq!((pi.name.as_str(), pi.session.is_empty()), ("小丙", false));
    assert!(r.terminated().contains(&4001));
}

#[test]
fn _9045_關到一半又冒出一位而名單存不進去_講還有誰沒關_不說都沒關() {
    let r = asn_rig("idle");
    let times = std::cell::Cell::new(0);
    let out = r.ops.close_all(&Known::default(), &|_| {
        times.set(times.get() + 1);
        if times.get() > 1 {
            return Err("磁碟滿了".into());
        }
        r.env.partners.lock().unwrap().push(waiting_pane("9", "晚到"));
        Ok(())
    });
    assert_eq!((out, times.get()), (Err(CloseFail::Left(vec!["晚到".into()])), 2));
}

#[test]
fn _9045_終端裡的_grok_codex_另外算_一起關() {
    let r = asn_rig("idle");
    r.env.others.lock().unwrap().extend([PartnerRef { session_id: String::new(), ..waiting_pane("11", "小葛") }, waiting_pane("7", "目標")]);
    assert_eq!(count(&r.ops.open_now(&Known::default()).unwrap()), OpenCount { open: 1, busy: 0, pi: 0, outside: 1, other: 1 });
    let (out, saved) = close(&r);
    assert_eq!(out, Ok(()));
    assert!(r.os().mux_stopped.lock().unwrap().contains(&"11".to_string()), "窗格要關掉");
    let engines: Vec<&str> = saved[0].iter().map(|p| p.engine.as_str()).collect();
    assert_eq!(engines, ["claude", "terminal"], "這版接不回來，不能當成 Claude 去接");
}

#[test]
fn _9045_收發室和_asn_自己的視窗不算也不關() {
    let r = asn_rig("idle");
    for (pid, name) in [(777, "收信的"), (778, "T-收發室")] {
        write_session(&r.sessions, pid, &format!("sid-{pid}"), name, "idle", "/w");
        from_cli(&r, pid);
        r.os().alive.lock().unwrap().insert(pid);
        r.os().table.lock().unwrap().push(p(pid, 1, "claude.exe"));
        r.os().started.lock().unwrap().insert(pid, NOW - 60_000);
        r.os().mux_sess.lock().unwrap().insert(pid, pid.to_string());
    }
    put_pi_window(&r, "T-ASN", 4002);
    r.os().alive.lock().unwrap().insert(4002);
    r.os().table.lock().unwrap().push(p(4002, 1, "node.exe"));
    r.os().mux_sess.lock().unwrap().insert(4002, "12".into());
    r.env.partners.lock().unwrap().extend([waiting_pane("777", "收信的"), waiting_pane("13", "T-收發室")]);
    r.env.others.lock().unwrap().push(waiting_pane("12", "T-ASN"));
    assert_eq!(count(&r.ops.open_now(&Known::default()).unwrap()), OpenCount { open: 1, busy: 0, pi: 0, outside: 1, other: 0 });
    let (out, saved) = close(&r);
    assert_eq!((out, saved[0].len()), (Ok(()), 1));
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), ["7"]);
    assert!([777, 778, 4002].iter().all(|pid| !r.terminated().contains(pid)), "{:?}", r.terminated());
}
