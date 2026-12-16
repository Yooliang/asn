use super::*;
use crate::launch::term::RemoteGuard;

const TRUST: &str = include_str!("../../tests/fixtures/term-screens/claude-trust-folder.txt");
const BYPASS: &str = include_str!("../../tests/fixtures/term-screens/claude-bypass-warning.synthetic.txt");

fn sent(rig: &Rig) -> Vec<String> {
    rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.last().cloned()).collect()
}

#[test]
fn _3786_從別台開的窗_停在信任或略過權限畫面_有授權_數字_方向鍵_enter_都送得進去() {
    for screen in [TRUST, BYPASS] {
        let (rig, _) = mux_rig();
        let id = open_partner(&rig);
        assert!(rig.svc.view_snapshot(&id).unwrap().send_granted, "ASN 開的窗一開始就有資料夾授權");
        *rig.runner.inner.screen.borrow_mut() = screen.replace("\r\n", "\n");
        assert_eq!(rig.svc.remote_input_guard(&id), RemoteGuard::Normal, "只有外來訊息的確認框才擋，確認畫面不擋");
        for key in ["1", "\x1b[B", "\r"] {
            rig.svc.view_input(&id, key, false).unwrap();
        }
        assert_eq!(sent(&rig), vec!["1", "\x1b[B", "\r"], "按鍵原樣送到窗格");
    }
}

#[test]
fn _3786_資料夾沒有授權_不能打字_回白話說明_一個字都不送() {
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == id).unwrap().send_granted = false;
    let err = rig.svc.view_input(&id, "\r", false).unwrap_err();
    assert_eq!(err, "這個工作資料夾還沒有使用者的授權，不能打字");
    assert!(sent(&rig).is_empty());
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == id).unwrap().send_granted = true;
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == id).unwrap().cwd = String::new();
    assert_eq!(rig.svc.view_input(&id, "\r", false).unwrap_err(), err, "資料夾是空的也當沒有授權");
    assert!(sent(&rig).is_empty());
}

#[test]
fn _3857_舊紀錄回復出來沒授權的窗_關掉重開後一開就有授權_打字放行() {
    let (rig, _) = mux_rig();
    let old = open_partner(&rig);
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == old).unwrap().send_granted = false;
    assert!(rig.svc.view_input(&old, "\r", false).is_err(), "回復出來的舊列沒有授權");
    rig.svc.stop_partner(&old).unwrap();
    let reopened = open_partner(&rig);
    assert_ne!(reopened, old);
    let snap = rig.svc.view_snapshot(&reopened).unwrap();
    assert!(snap.send_granted && snap.cwd == rig.cwd, "重開走開窗入口：有授權，資料夾是啟動資料夾");
    rig.svc.view_input(&reopened, "\r", false).unwrap();
    assert_eq!(sent(&rig), vec!["\r"]);
}
