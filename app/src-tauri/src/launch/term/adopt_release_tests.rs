use super::tests::{make_adopt, Rig};

#[test]
fn _7593_接手清單帶著那個窗格的編號_拿它解除後那個窗格又能接手_視窗沒有被關() {
    let rig = make_adopt(100, 9, "grok.exe", false);
    let pane = |rig: &Rig| {
        let c = rig.svc.adopt_candidates(&rig.config).unwrap();
        c.into_iter().find(|c| c.pane_id == 9).map(|c| (c.already_adopted, c.term_id)).unwrap()
    };
    assert_eq!(pane(&rig), (false, String::new()));
    let id = rig.svc.adopt(100, 9, 1_000, &rig.config).unwrap();
    assert_eq!(pane(&rig), (true, id));
    rig.svc.stop(&pane(&rig).1).unwrap();
    assert_eq!(pane(&rig), (false, String::new()));
    assert!(rig.svc.list().is_empty());
    assert!(rig.runner.killed().is_empty());
}
