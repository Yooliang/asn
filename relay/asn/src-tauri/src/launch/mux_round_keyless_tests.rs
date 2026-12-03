// #2479：事故發生時，終端對照表裡還有沒認到代號的夥伴列，事故紀錄要補一句數量（它們不在名單內、沒有接回）。
// 這支檔案由 mux_round.rs 用 include! 放進它的 tests 模組（共用上面的 Rig／Env／obs；所以不能有 //! 內層註解）

use crate::launch::mux_watch::keyless_incident_line;

#[test]
fn _2479_事故時有還沒認到代號的視窗_紀錄補一句數量_沒有就不補() {
    // 對照組：服務中斷、沒有沒認到代號的列，不補那一句
    let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
    e.warm(&rig);
    assert_eq!(e.round(&obs(None, Hb::NotSupported), 2 * TICK_MS, &rig), None, "第一輪只是懷疑");
    assert!(e.round(&obs(None, Hb::NotSupported), 3 * TICK_MS, &rig).is_some(), "第二輪成事故");
    assert!(!rig.log().contains("還沒認到是誰"), "沒有就不補：{}", rig.log());

    // 服務中斷：紀錄在事故那一行之後補一句數量，只有數量、沒有名字
    let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
    e.warm(&rig);
    let gone = Observed { keyless: 2, ..obs(None, Hb::NotSupported) };
    assert_eq!(e.round(&gone, 2 * TICK_MS, &rig), None, "第一輪只是懷疑");
    let inc = e.round(&gone, 3 * TICK_MS, &rig).expect("第二輪成事故");
    assert_eq!(inc.partners, s(&["甲", "乙"]), "事故名單不受影響：沒認到代號的不在內");
    assert_eq!(*rig.resumes.borrow(), vec![(s(&["甲", "乙"]), true)], "接回的行為不變");
    let records = rig.records.borrow().clone();
    assert_eq!(records.len(), 2, "事故一行加數量一行：{records:?}");
    assert!(records[0].contains("終端服務中斷"), "{records:?}");
    assert_eq!(records[1], keyless_incident_line(2));
    assert_eq!(records[1], "另有 2 個視窗還沒認到是誰，沒有接回");

    // 卡死處置成功的事故（另一條走 report 的路）也要補
    let (mut e, rig) = (Env::new(), Rig::new(Disposal::Done));
    e.warm(&rig);
    let stuck = Observed { keyless: 3, ..obs(Some(M1), Hb::Stale { secs: 120 }) };
    e.round(&stuck, STALE_AT, &rig).expect("處置成功，這一輪就是事故");
    assert!(rig.log().contains(&keyless_incident_line(3)), "{}", rig.log());
}
