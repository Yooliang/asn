use super::*;

const SID: &str = "sid-220";

fn never_talked(r: &Rig) {
    std::fs::remove_file(r.projects.join("D--Github-工作").join(format!("{SID}.jsonl"))).unwrap();
}

fn untouched(r: &Rig) {
    assert!(r.terminated().is_empty(), "原視窗不能被關");
    assert!(r.launched().is_empty(), "不能開新視窗");
}

#[test]
fn _4039_還沒講過話的夥伴切換模型_不關原視窗_白話說沒換() {
    let r = rig(Opt::default());
    never_talked(&r);
    let res = r.run("model", json!({ "model": "haiku" }));
    assert_eq!(res.status, "failed");
    assert_eq!(res.detail, crate::launch::switch::NEVER_TALKED_MODEL);
    untouched(&r);
}

#[test]
fn _4039_還沒講過話的夥伴改名走重開這條路_同樣不關原視窗() {
    let r = rig(Opt::default());
    never_talked(&r);
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.starts_with("這位夥伴還沒講過話，沒有對話可以接著開，名字沒換"), "{}", res.detail);
    untouched(&r);
}

#[test]
fn _4039_講過話的夥伴照舊切換與改名() {
    let r = rig(Opt::default());
    assert_eq!(r.run("model", json!({ "model": "haiku" })).status, "ok");
    let r = rig(Opt::default());
    assert_eq!(r.run("rename", json!({ "new_name": "新名字" })).status, "ok");
}

#[test]
fn _4039_有外掛的視窗還沒講過話也能切換_不走重開所以不需要對話紀錄() {
    let r = rig(Opt::default());
    never_talked(&r);
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "已切換" } }));
    let res = r.run("model", json!({ "model": "haiku" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    untouched(&r);
}

const CLOSED: &str = super::SID;

fn closed_without_talking(r: &Rig, engine: &str, session: &str) -> PartnerId {
    let id = rig_closed(r, "claude", "離線夥伴", CLOSED);
    let file = r.env.pi_home.with_file_name(crate::bridge::known::KNOWN_FILE);
    let now = crate::heartbeat::now_ms();
    let mut k = crate::bridge::known::Known::load(&file, now);
    k.touch(&id, "離線夥伴", engine, now);
    k.set_facts(&id, crate::bridge::known::WindowFacts { session: session.into(), cwd: r.work.to_string_lossy().into(), asn_opened: true, ..Default::default() });
    k.note_mode(CLOSED, &["--permission-mode".to_string(), "plan".to_string()]);
    if engine == "claude" {
        k.note_home(session, &id, &r.work.to_string_lossy());
    }
    k.save_if_dirty(&file, now).unwrap();
    k.forget(&id);
    k.save_if_dirty(&file, now).unwrap();
    id
}

fn never_talked_closed(engine: &str, session: &str) -> (Rig, PartnerId) {
    let r = resume_rig(Opt::default());
    std::fs::remove_file(r.projects.join("D--Github-工作").join(format!("{CLOSED}.jsonl"))).unwrap();
    let id = closed_without_talking(&r, engine, session);
    (r, id)
}

#[test]
fn _7892_還沒講過話就關掉的夥伴_喚醒用同一個編號重新開() {
    let (r, id) = never_talked_closed("claude", CLOSED);
    let empty = r.projects.join("D--Github-工作").join(format!("{CLOSED}.jsonl"));
    std::fs::write(&empty, "").unwrap();
    let res = resume_as(&r, &id, "離線夥伴", CLOSED);
    assert_eq!((res.status, res.detail.as_str()), ("ok", "視窗已喚醒"));
    assert_eq!(res.result.unwrap()["fresh"], true);
    let l = r.launched();
    assert_eq!(l.len(), 1);
    assert!(argv_has(&l[0].2, &["--session-id", CLOSED]) && argv_has(&l[0].2, &["-n", "離線夥伴"]) && argv_has(&l[0].2, &["--permission-mode", "plan"]), "{:?}", l[0].2);
    assert!(!l[0].2.iter().any(|a| a == "--resume"), "{:?}", l[0].2);
    assert!(!empty.exists(), "空的對話檔要先移開，不然 Claude 說編號用過了");
}

#[test]
fn _7892_講過話的照舊接回原本那段() {
    let r = resume_rig(Opt::default());
    let id = closed_without_talking(&r, "claude", CLOSED);
    let res = resume_as(&r, &id, "離線夥伴", CLOSED);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(res.result.unwrap().get("fresh").is_none());
    assert!(argv_has(&r.launched()[0].2, &["--resume", CLOSED]));
}

#[test]
fn _7892_記著的不是這一段_不是_claude_或對話檔讀不出資料夾_照舊說找不到() {
    for (engine, session) in [("claude", "bbbbbbbb-1111-2222-3333-444444444444"), ("pi", CLOSED)] {
        let (r, id) = never_talked_closed(engine, session);
        assert_eq!(resume_as(&r, &id, "離線夥伴", CLOSED).detail, NO_RECORD, "{engine} {session}");
        untouched(&r);
    }
    let (r, id) = never_talked_closed("claude", CLOSED);
    std::fs::write(r.projects.join("D--Github-工作").join(format!("{CLOSED}.jsonl")), "{\"type\":\"summary\"}").unwrap();
    assert_eq!(resume_as(&r, &id, "離線夥伴", CLOSED).detail, NO_RECORD);
    untouched(&r);
}

#[test]
fn _7892_記著的是別位夥伴_不替他開() {
    let (r, id) = never_talked_closed("claude", CLOSED);
    let file = r.env.pi_home.with_file_name(crate::bridge::known::KNOWN_FILE);
    let now = crate::heartbeat::now_ms();
    let mut k = crate::bridge::known::Known::load(&file, now);
    k.note_home(CLOSED, &crate::bridge::known::test_id("同名的別位"), &r.work.to_string_lossy());
    k.save_if_dirty(&file, now).unwrap();
    assert_eq!(resume_as(&r, &id, "離線夥伴", CLOSED).detail, NO_RECORD);
    untouched(&r);
}

#[test]
fn _7892_還沒講過話的_有資料夾讀不開可能正開在那邊_一樣不開第二個() {
    let (r, id) = never_talked_closed("claude", CLOSED);
    let other = r.tmp.path().join("other").join("sessions");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::remove_dir_all(&r.sessions).unwrap();
    std::fs::write(&r.sessions, "x").unwrap();
    let dirs = OpsDirs { sessions: vec![r.sessions.clone(), other].into(), status: r.status.clone(), control: r.control.clone(), projects: (&r.projects).into() };
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), dirs, Arc::new(|_, _| false));
    ops.set_directory(r.ops.directory.lock().unwrap().clone().unwrap());
    let res = ops.execute(&mk_op("resume", json!({ "name": "離線夥伴", "session_id": CLOSED, "partner_id": id.to_string() })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", crate::claude_dirs::UNSEEN_REFUSAL));
    untouched(&r);
}
