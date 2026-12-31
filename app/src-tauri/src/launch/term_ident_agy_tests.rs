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
