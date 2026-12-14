use super::*;

#[test]
fn _2358_開窗格逾時已記成暫時接不回_不走退路_不套登記失敗那句_立旗標_其他失敗不立() {
    let spec = spec_for("小乙", "claude.exe", &sv(&["-n", "小乙", "--resume", "sid-1"]), false, BTreeMap::new());
    let said = "終端服務回應得比較慢，這位夥伴的終端稍後會自己接回來，不用重開";
    clear_native_why();
    let noted = AtomicBool::new(false);
    let h = host(true, Err(WinOpenError::Parked(said.into())));
    let fb = std::cell::Cell::new(0);
    let e = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| {
        fb.set(fb.get() + 1);
        Ok(77)
    })
    .unwrap_err();
    assert_eq!(fb.get(), 0, "窗格多半已經開好：不能再開原生主控台（同一個 --resume 會有兩份）");
    assert_eq!(e, said);
    assert!(!e.contains(STARTED_BUT_FAILED) && !e.contains("沒能記下"), "{e}");
    assert!(!noted.load(Ordering::SeqCst) && h.got.lock().unwrap().len() == 1, "沒改用一般終端、只開過一次");
    assert!(take_parked(), "立了「暫時接不回」旗標");
    assert!(!take_parked(), "讀了就清掉");
    for err in [WinOpenError::Started("無法設定終端標題：假的失敗".into()), WinOpenError::Exited("一開就結束".into())] {
        let h = host(true, Err(err));
        let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();
        assert!(!take_parked(), "真的失敗不立旗標");
    }
    // 上一個窗留下、沒被讀走的旗標，不能串到下一次：下一次開窗不論回 Started／Exited／關著直接走退路，旗標都必須是 false
    // （open_window 與 open_window_gated 入口自己歸零，不靠呼叫端記得先清）
    for err in [WinOpenError::Started("無法設定終端標題：假的失敗".into()), WinOpenError::Exited("一開就結束".into())] {
        let h = host(true, Err(WinOpenError::Parked(said.into())));
        let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();   // 立了旗標、故意不讀
        let h = host(true, Err(err));
        let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();
        assert!(!take_parked(), "上一次沒讀走的旗標串到這一次了");
    }
    let h = host(true, Err(WinOpenError::Parked(said.into())));
    let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();   // 立了旗標、故意不讀
    let _ = open_window_gated(false, None, Path::new("D:\\p"), &spec, &noted, &|| Err("原生主控台也開不起來".into())).unwrap_err();
    assert!(!take_parked(), "開關關著走退路，也不能讀到上一次的旗標");
    // clear_native_why 也清旗標
    let h = host(true, Err(WinOpenError::Parked(said.into())));
    let _ = open_window(Some(&h), Path::new("D:\\p"), &spec, &noted, &|| Ok(77)).unwrap_err();
    clear_native_why();
    assert!(!take_parked(), "clear_native_why 也清這個旗標");
}
