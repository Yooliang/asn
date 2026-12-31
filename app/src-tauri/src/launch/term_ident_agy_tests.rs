use super::*;

#[test]
fn _8955_agy_列認得程序_代號寫得進去_但不算夥伴窗格() {
    let (_d, mut svc) = service();
    svc.set_use_mux(true);
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    {
        let mut g = svc.inner.lock().unwrap();
        g.sessions[0].profile = "agy".into();
        g.sessions[0].kind = String::new();
    }
    let mut os = Fake::default();
    os.host(100, 1000);
    os.wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "agy.exe", None);
    let who: PartnerId = "p_00000000000000000001".parse().unwrap();
    svc.note_partners(&os, &[TermSeen { pid: 201, session: None, partner: who.clone(), waiting: false, before: vec![] }]).unwrap();
    assert_eq!(svc.row_partners(), [("1".to_string(), who.clone())]);
    assert_eq!(svc.mux_row_of_process(&os, 201), None);
    assert!(!svc.in_service_of_partner(Some(&who)));
    assert_eq!(svc.partner_term_state(Some(&who)).state, TermState::Gone);
    assert_eq!(svc.partner_term_counts(), (0, 0));
    assert_eq!(svc.list().len(), 1, "終端面板照舊列著");
}

fn agy_row(svc: &Svc, id: &str, nonce: &str) {
    add_row(svc, id, (100, Some(1000), true), Some(nonce));
    let mut g = svc.inner.lock().unwrap();
    let last = g.sessions.last_mut().unwrap();
    last.profile = "agy".into();
    last.kind = String::new();
}

#[test]
fn _8955_每列終端找得出自己的_agy_程序_裡面再開的和同列兩支都不認() {
    let (_d, svc) = service();
    for (id, nonce) in [("1", "aaaa"), ("2", "bbbb"), ("3", "cccc")] {
        agy_row(&svc, id, nonce);
    }
    let mut os = Fake::default();
    os.host(100, 1000);
    os.wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "agy.exe", None).add(202, 201, "powershell.exe", None).add(203, 202, "agy.exe", None);
    os.wrapper(300, 100, &ps_line("bbbb")).add(301, 300, "agy.exe", None).add(302, 300, "agy.exe", None);
    os.wrapper(400, 100, &ps_line("cccc")).add(401, 400, "node.exe", Some("node x"));
    os.add(501, 1, "agy.exe", None);
    assert_eq!(svc.agent_pids_in(&os, "agy"), [("1".to_string(), 201)]);
}

#[test]
fn _8955_找不到終端資料夾_同一個原因只記一次() {
    use crate::launch::typing::AgentTerms;
    let (_d, mut svc) = service();
    agy_row(&svc, "1", "aaaa");
    svc.source = crate::launch::term::Source::Absent;
    let (found, said) = crate::elog::capture(|| (0..3).map(|_| svc.agent_terms("agy").len()).sum::<usize>());
    assert_eq!(found, 0);
    assert_eq!(said.iter().filter(|line| line.contains("cannot look for agy terminals")).count(), 1, "{said:?}");
}
