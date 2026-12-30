use super::*;

#[test]
fn 讀不到窗格而結束_結束原因送給手機_2518() {
    let (a, b) = pair();
    let mut f = Fake { frames: vec![Err(SECRET.into())], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    assert_eq!(end_code(&f, b).as_deref(), Some("read_failed"));
    assert!(f.logs.iter().any(|l| l.contains("end read_failed")), "原本的紀錄照舊");
    assert!(f.ends.iter().all(|w| !w.contains(SECRET)), "結束訊號不帶畫面");
}

#[test]
fn _7740_看到一半那個視窗關掉或重開_說視窗沒了_不說讀不到畫面() {
    let (a, b) = pair();
    let mut f = Fake { frames: vec![Ok(frame("甲")), Err(SECRET.into())], gone: true, ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    let mut r = DReceiver::new(b, "s1");
    f.sent.iter().for_each(|w| assert!(matches!(r.receive(w), Received::Frame(..))));
    let code = r.receive_end(&f.ends[0]).unwrap();
    assert_eq!(code, END_WINDOW_GONE);
    assert!(!crate::view_remote::end_text(&code).contains("終端服務"), "重新啟動終端服務會把其他夥伴一起關掉");
    assert!(f.logs.iter().any(|l| l.contains("end window_gone")) && f.logs.iter().all(|l| !l.contains(SECRET)));
}

#[test]
fn 結束訊號的序號比送過的畫面新_d_收得下來_2518() {
    let (a, b) = pair();
    let mut f = Fake { frames: vec![Ok(frame("甲")), Ok(frame("乙")), Err("x".into())], ..fake() };
    run_t(&session(), a, &mut f);
    let mut r = DReceiver::new(b, "s1");
    for w in &f.sent {
        assert!(matches!(r.receive(w), Received::Frame(..)));
    }
    assert_eq!(r.receive_end(&f.ends[0]).as_deref(), Some("read_failed"));
    assert_eq!(r.receive_end(&f.ends[0]), None, "重放不算");
}

#[test]
fn 結束被後台拒絕_要看內容不只看連線() {
    let refused: Result<serde_json::Value, String> = Ok(serde_json::json!({ "error": "bad_request" }));
    assert!(stop_refused(&refused), "舊後台不認得：Ok 但帶 error，要退回");
    let ok: Result<serde_json::Value, String> = Ok(serde_json::json!({ "ok": true }));
    assert!(!stop_refused(&ok), "正常成功：不退回");
    let down: Result<serde_json::Value, String> = Err("term_view_stop 連線失敗".into());
    assert!(stop_refused(&down), "連線失敗：退回");
    for body in [serde_json::json!({ "ok": true, "error": null }), serde_json::json!({ "error": "" }), serde_json::Value::Null] {
        assert!(!stop_refused(&Ok::<_, String>(body.clone())), "{body}");
    }
    assert!(stop_refused(&Ok::<_, String>(serde_json::json!({ "error": "not_found" }))));
}
