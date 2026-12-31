use super::*;
use crate::launch::term::term_state::TermState;

const THREAD: &str = "00000000-0000-7000-8000-00000000000a";

fn codex_spec(thread: &str) -> crate::launch::win_term::WinSpec {
    let args: Vec<String> = ["-s", "workspace-write", "resume", thread].iter().map(|s| s.to_string()).collect();
    let env: EnvVars = [("PATH".to_string(), "C:/bin".to_string())].into();
    crate::launch::win_term::spec_for("小乙", "C:/bin/codex.exe", &args, false, env)
}

fn open_codex(rig: &Rig) -> String {
    let (id, _) = rig.svc.start_window(Path::new(&rig.cwd), &codex_spec(THREAD)).unwrap();
    *rig.runner.inner.list_json.borrow_mut() = one_pane(&format!("asn-{id}"), &format!("ASN:{id} 小乙"), 9, 0);
    id
}

#[test]
fn _6434_codex_視窗的列記下引擎與對話代號_存檔讀得回來() {
    let (rig, _) = mux_rig();
    open_codex(&rig);
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    let row = &v["terms"][0];
    assert_eq!((row["kind"].as_str(), row["engine"].as_str(), row["session_id"].as_str()), (Some("window"), Some("codex"), Some(THREAD)));
    let back: StoreTerm = serde_json::from_value(row.clone()).unwrap();
    assert_eq!((back.engine.as_str(), back.session_id.as_deref()), ("codex", Some(THREAD)));
}

#[test]
fn _6434_claude_視窗的列不帶引擎_沒有這一欄的舊對照表照讀() {
    let (rig, _) = mux_rig();
    open_partner(&rig);
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    let row = &v["terms"][0];
    assert!(row.get("engine").is_none(), "{row}");
    let old: StoreTerm = serde_json::from_value(row.clone()).unwrap();
    assert_eq!(old.engine, "");
}

#[test]
fn _6434_重開後認回的_codex_列還記得引擎與對話代號() {
    let mut rig = make(default_profiles(), vec![]);
    rig.svc.set_hold_config(true);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-4", "ASN:4 小乙", 7, 1);
    write_store(&rig.store, 7, &row("4", "window", "1000", &format!(r#","kind":"window","engine":"codex","session_id":"{THREAD}""#)));
    rig.svc.reclaim().unwrap();
    let g = rig.svc.inner.lock().unwrap();
    let got: Vec<_> = g.sessions.iter().map(|s| (s.engine.as_str(), s.session_id.as_deref())).collect();
    assert_eq!(got, [("codex", Some(THREAD))]);
}

#[test]
fn _6434_codex_夥伴照對話代號認到自己的終端_同名的兩位不互換() {
    let (rig, _) = mux_rig();
    let first = open_codex(&rig);
    let other = "00000000-0000-7000-8000-00000000000b";
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
    let (second, _) = rig.svc.start_window(Path::new(&rig.cwd), &codex_spec(other)).unwrap();
    let (a, b) = (code_of("小乙"), code_of("同名的另一位"));
    let seen = |session: &str, who: &crate::partner::id::PartnerId| crate::launch::term::term_ident::TermSeen { pid: 0, session: Some(session.into()), partner: who.clone(), waiting: false, before: vec![] };
    rig.svc.note_partners(&NoProcs, &[seen(THREAD, &a), seen(other, &b)]).unwrap();
    assert_eq!(rig.svc.term_id_of_partner(Some(&a)), Ok(first.clone()));
    assert_eq!(rig.svc.term_id_of_partner(Some(&b)), Ok(second.clone()));
    assert_eq!(rig.svc.partner_term_state(Some(&a)).state, TermState::Ok);
    let mut noticed = rig.svc.notice_partners();
    noticed.sort_by(|x, y| x.0.cmp(&y.0));
    assert_eq!(noticed, [(first, a), (second, b)]);
}

#[test]
fn _6434_codex_認到了也不進終端服務監看的名單_接回與退信照舊() {
    let (rig, _) = mux_rig();
    open_codex(&rig);
    note_by_session(&rig.svc, THREAD, "小乙", false);
    assert!(rig.svc.in_service_of_partner(Some(&code_of("小乙"))));
    assert_eq!(rig.svc.inner.lock().unwrap().sessions[0].partner_id, None);
    let seen = rig.svc.mux_snapshot().expect("監看快照");
    assert!(seen.partners.is_empty());
    assert_eq!(seen.keyless, 1);
}

#[test]
fn _7743_codex_在視窗裡開了新對話_還是認得到原本那個終端_存檔也跟著換() {
    let (rig, _) = mux_rig();
    let id = open_codex(&rig);
    let (mid, now) = ("00000000-0000-7000-8000-00000000000c", "00000000-0000-7000-8000-00000000000d");
    let who = code_of("小乙");
    let seen = |before: &[&str]| crate::launch::term::term_ident::TermSeen { pid: 0, session: Some(now.into()), partner: who.clone(), waiting: false, before: before.iter().map(|b| b.to_string()).collect() };
    rig.svc.note_partners(&NoProcs, &[seen(&[])]).unwrap();
    assert!(rig.svc.term_id_of_partner(Some(&who)).is_err(), "不知道換過對話就不猜");
    rig.svc.note_partners(&NoProcs, &[seen(&[mid, THREAD])]).unwrap();
    assert_eq!(rig.svc.term_id_of_partner(Some(&who)), Ok(id));
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&rig.store).unwrap()).unwrap();
    assert_eq!(v["terms"][0]["session_id"], now);
    rig.svc.note_partners(&NoProcs, &[seen(&[])]).unwrap();
    assert!(rig.svc.term_id_of_partner(Some(&who)).is_ok(), "ASN 重開後不用再靠換過的紀錄");
}

#[test]
fn _7743_換了對話_暫時接不回的列也跟著換_別家的列不動() {
    let (rig, _) = mux_rig();
    let now = "00000000-0000-7000-8000-00000000000d";
    let kept = |id: &str, engine: &str| serde_json::from_str::<StoreTerm>(&row(id, "window", "1000", &format!(r#","kind":"window","engine":"{engine}","session_id":"{THREAD}""#))).unwrap();
    rig.svc.inner.lock().unwrap().parked.extend([kept("8", "codex"), kept("9", "grok")]);
    let seen = crate::launch::term::term_ident::TermSeen { pid: 0, session: Some(now.into()), partner: code_of("小乙"), waiting: false, before: vec![THREAD.into()] };
    rig.svc.note_partners(&NoProcs, &[seen]).unwrap();
    let g = rig.svc.inner.lock().unwrap();
    let got: Vec<_> = g.parked.iter().map(|r| (r.engine.as_str(), r.session_id.as_deref())).collect();
    assert_eq!(got, [("codex", Some(now)), ("grok", Some(THREAD))]);
}

#[test]
fn _9045_登出要關的其他_ai_窗格_codex_和終端面板都算_claude_不算_關得掉() {
    let (rig, _) = mux_rig();
    let claude = open_partner(&rig);
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
    let (codex, _) = rig.svc.start_window(Path::new(&rig.cwd), &codex_spec(THREAD)).unwrap();
    *rig.runner.inner.spawn_out.borrow_mut() = "11\n".into();
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-3", "ASN:3", 11, 0);
    let grok = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let got: Vec<(String, String)> = rig.svc.other_ai_rows().into_iter().map(|p| (p.id, p.name)).collect();
    assert_eq!(got, [(codex.clone(), "小乙".to_string()), (grok.clone(), "grok".to_string())]);
    for id in [&codex, &grok] {
        rig.svc.stop_other_ai(id).unwrap();
    }
    assert!(rig.svc.other_ai_rows().is_empty());
    assert!(rig.svc.stop_other_ai(&claude).is_err(), "Claude 走自己的那條");
}
