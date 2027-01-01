use super::*;

const NONCE: &str = "n0nce";
const DEAD: &str = "agy 登入失效，請重新登入\n[ASN] 程式已結束（結束碼 1）\n[asn-exit n0nce 1]\n";

fn agy_rig() -> Rig {
    TEST_NONCE.with(|n| *n.borrow_mut() = Some(NONCE.to_string()));
    mux_rig().0
}

fn open_agy(rig: &Rig) -> String {
    rig.svc.start("agy", &rig.cwd, &rig.config).unwrap()
}

fn still_visible_and_stoppable(svc: &TermService<FakeRunner, FakeFs>, rig: &Rig, id: &str) {
    assert_eq!(kill_panes(&rig.runner), 0, "結束的 agy 窗格不自動收掉");
    assert_eq!(svc.list().iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), [id], "面板清單還列著");
    assert_eq!(svc.read(id, 10).unwrap(), DEAD, "失敗原因還看得到");
    svc.stop(id).unwrap();
    assert_eq!(kill_panes(&rig.runner), 1, "使用者停得掉");
    assert!(!has_row(svc, id));
}

#[test]
fn _8955_agy_的窗格帶結束暗號_結束後判得出來() {
    let rig = agy_rig();
    let id = open_agy(&rig);
    let rows: Vec<_> = rig.svc.inner.lock().unwrap().sessions.iter().map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone(), s.exit_nonce.clone(), s.kind.clone())).collect();
    let (row, pane, sock, nonce, kind) = rows[0].clone();
    assert_eq!((row, nonce.as_deref(), kind.as_str()), (id, Some(NONCE), ""));
    let dir = rig.svc.dir().unwrap();
    assert_eq!(rig.svc.wez(&dir).pane_exit(&sock, pane, nonce.as_deref()), None, "還在跑");
    *rig.runner.inner.screen.borrow_mut() = DEAD.into();
    assert_eq!(rig.svc.wez(&dir).pane_exit(&sock, pane, nonce.as_deref()), Some(1));
}

#[test]
fn _8955_agy_一開就結束_照樣開成_不盯早退也不收窗格() {
    let rig = agy_rig();
    *rig.runner.inner.screen.borrow_mut() = DEAD.into();
    let id = open_agy(&rig);
    assert!(!rig.runner.inner.sleeps.borrow().contains(&EARLY_EXIT_POLL), "開 agy 不多等");
    still_visible_and_stoppable(&rig.svc, &rig, &id);
}

#[test]
fn _8955_結束的_agy_監看不收_看得到也停得掉() {
    let rig = agy_rig();
    let id = open_agy(&rig);
    *rig.runner.inner.screen.borrow_mut() = DEAD.into();
    let dir = rig.svc.dir().unwrap();
    assert_eq!(rig.svc.sweep_exited(&dir), 0);
    snap(&rig.svc);
    still_visible_and_stoppable(&rig.svc, &rig, &id);
}

#[test]
fn _8955_重開認領不關已結束的_agy_窗格() {
    let rig = agy_rig();
    let id = open_agy(&rig);
    *rig.runner.inner.screen.borrow_mut() = DEAD.into();
    let svc2 = restarted(&rig, true);
    svc2.reclaim().unwrap();
    still_visible_and_stoppable(&svc2, &rig, &id);
}

#[test]
fn _8955_開窗回應不確定時_已結束的_agy_窗格照樣找回登記() {
    let rig = agy_rig();
    *rig.runner.inner.spawn_out.borrow_mut() = "不是編號".into();
    *rig.runner.inner.screen.borrow_mut() = DEAD.into();
    let id = open_agy(&rig);
    still_visible_and_stoppable(&rig.svc, &rig, &id);
}
