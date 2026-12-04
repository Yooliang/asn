// #2479：認不出鍵（沒代號也沒對話編號）的視窗，每扇只記一行，而且仍然不計時、不通知。
// 這支檔案由 stuck_prompt.rs 用 include! 放進它的 tests 模組（共用上面的 T／BOX／S1；所以不能有 //! 內層註解）

#[test]
fn _2479_認不出鍵的視窗_每扇只記一行_仍不計時() {
    let _g = QUEUE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = take_pending();
    let mut w = StuckWatch::default();
    let log = std::cell::RefCell::new(Vec::<String>::new());
    let note = |l: &str| log.borrow_mut().push(l.to_string());
    // 兩扇都沒代號也沒對話編號：不管讀幾輪、不管畫面停多久，每扇各一行，不通知
    for round in 0..3 {
        w.tick_session("7", &shown("甲"), None, None, Some(BOX), T + round * STUCK_AFTER_MS, &note);
        w.tick_session("8", &shown("乙"), None, None, Some(BOX), T + round * STUCK_AFTER_MS, &note);
    }
    assert_eq!(*log.borrow(), vec![unkeyed_line("7"), unkeyed_line("8")], "每扇視窗只記一行");
    assert!(take_pending().is_empty(), "認不出鍵就不計時、不通知");
    assert!(!log.borrow().iter().any(|l| l.contains('甲') || l.contains('乙') || l.contains("Do you")), "只有終端編號，不放名字與畫面：{:?}", log.borrow());
}

#[test]
fn _2479_有代號或有對話編號的視窗_不記認不出鍵那一行_照常計時() {
    let _g = QUEUE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = take_pending();
    let mut w = StuckWatch::default();
    let log = std::cell::RefCell::new(Vec::<String>::new());
    let note = |l: &str| log.borrow_mut().push(l.to_string());
    let who = crate::bridge::alert_key::test_partner("丙");
    // 只有代號、只有對話編號：都認得出鍵
    for round in 0..2 {
        w.tick_session("9", &shown("丙"), Some(&who), None, Some(BOX), T + round * STUCK_AFTER_MS, &note);
    }
    w.tick_session("10", &shown("丁"), None, Some(S1), Some(BOX), T, &note);
    assert!(!log.borrow().iter().any(|l| l == &unkeyed_line("9") || l == &unkeyed_line("10")), "認得出鍵的不記：{:?}", log.borrow());
    let sent = take_pending();
    assert_eq!(sent.len(), 1, "有代號的視窗停滿五分鐘照常通知：{sent:?}");
}

#[test]
fn _2479_認不出鍵那一行只有終端編號() {
    assert_eq!(unkeyed_line("12"), "保底通知：終端第 12 號窗格還沒認到是哪位夥伴、也沒有對話編號，先不計時");
}
