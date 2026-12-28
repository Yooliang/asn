use super::*;
use std::sync::mpsc;

fn phone() -> Arc<Relay> {
    Arc::new(Relay::new("http://127.0.0.1:9".into(), "fake-test-key".into(), "node-a".into(), "手機".into()).with_foreground_report())
}

#[test]
fn _8775_回前景時剛好在讀狀態_同一次切換不會被算成兩次() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let relay = phone();
    let mut front = Front::of(relay.clone());
    let (stored, wait_stored) = mpsc::channel::<()>();
    let (go, wait_go) = mpsc::channel::<()>();
    let wait_go = Mutex::new(wait_go);
    *lock(&relay.link.mid_turn) = Some(Arc::new(move || {
        stored.send(()).ok();
        lock(&wait_go).recv_timeout(Duration::from_millis(500)).ok();
    }));
    let setter = relay.clone();
    let back = std::thread::spawn(move || setter.set_foreground(true));
    wait_stored.recv().unwrap();
    rt.block_on(front.here());
    go.send(()).ok();
    back.join().unwrap();
    *lock(&relay.link.mid_turn) = None;
    let again = rt.block_on(async { tokio::time::timeout(Duration::from_millis(300), front.gone()).await });
    assert!(again.is_err(), "同一次回前景，看完狀態後又被叫醒一次，會多補收一次信、多重連一次");
}

#[test]
fn _8775_切到背景再回前景_各叫醒一次() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let relay = phone();
    let mut front = Front::of(relay.clone());
    relay.set_foreground(true);
    rt.block_on(front.here());
    relay.set_foreground(true);
    let same = rt.block_on(async { tokio::time::timeout(Duration::from_millis(100), front.gone()).await });
    assert!(same.is_err(), "已經在前景再報一次前景，不算切換");
    relay.set_foreground(false);
    rt.block_on(async { tokio::time::timeout(Duration::from_secs(2), front.gone()).await }).expect("切到背景要叫醒");
    relay.set_foreground(true);
    rt.block_on(async { tokio::time::timeout(Duration::from_secs(2), front.here()).await }).expect("回前景要叫醒");
}
