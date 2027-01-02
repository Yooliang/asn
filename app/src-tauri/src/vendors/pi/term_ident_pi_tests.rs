use super::*;

#[test]
fn _7886_共用終端服務裡_asn_開的_pi_窗格認得是夥伴窗格_終端面板的窗格照舊不算() {
    let (_d, mut svc) = service();
    svc.set_use_mux(true);
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    add_row(&svc, "2", (100, Some(1000), true), Some("bbbb"));
    {
        let mut g = svc.inner.lock().unwrap();
        g.sessions[0].profile = "pi".into();
        g.sessions[0].kind = String::new();
        g.sessions[1].profile = "agy".into();
        g.sessions[1].kind = String::new();
    }
    let mut os = Fake::default();
    os.host(100, 1000);
    os.wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "node.exe", Some("node pi"));
    os.wrapper(300, 100, &ps_line("bbbb")).add(301, 300, "agy.exe", Some("agy"));
    assert_eq!(svc.mux_row_of_process(&os, 201), Some("1".to_string()), "ASN 開的 pi 沒有夥伴種類，照樣認得是夥伴窗格");
    assert_eq!(svc.mux_row_of_process(&os, 301), None, "終端面板開的窗格不是夥伴窗格");
}
