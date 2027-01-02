use super::*;
use std::sync::mpsc;

fn phone() -> Arc<Relay> {
    Arc::new(Relay::new("http://127.0.0.1:9".into(), "fake-test-key".into(), "node-a".into(), "手機".into()).with_foreground_report())
}

fn stall(at: &Mutex<Option<Arc<dyn Fn() + Send + Sync>>>) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (stored, wait_stored) = mpsc::channel::<()>();
    let (go, wait_go) = mpsc::channel::<()>();
    let wait_go = Mutex::new(wait_go);
    let once = AtomicBool::new(false);
    *lock(at) = Some(Arc::new(move || {
        if once.swap(true, Ordering::SeqCst) {
            return;
        }
        stored.send(()).ok();
        lock(&wait_go).recv_timeout(Duration::from_millis(500)).ok();
    }));
    (wait_stored, go)
}

#[test]
fn _8775_讀到一半回前景_同一次切換不會被算成兩次() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let relay = phone();
    let mut front = Front::of(relay.clone());
    let (reading, go) = stall(&relay.link.mid_read);
    let setter = relay.clone();
    let back = std::thread::spawn(move || {
        reading.recv().unwrap();
        setter.set_foreground(true);
        go.send(()).ok();
    });
    rt.block_on(async { tokio::time::timeout(Duration::from_secs(3), front.here()).await }).expect("回前景要叫醒");
    back.join().unwrap();
    let again = rt.block_on(async { tokio::time::timeout(Duration::from_millis(300), front.gone()).await });
    assert!(again.is_err(), "看狀態看到一半回前景：看完又被同一次切換叫醒，會多補收一次信、多重連一次");
}

#[test]
fn _8775_已經在前景再報一次前景不算切換_真的切換才叫醒() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let relay = phone();
    let mut front = Front::of(relay.clone());
    relay.set_foreground(true);
    rt.block_on(front.here());
    let again = relay.clone();
    let same = rt.block_on(async {
        tokio::join!(tokio::time::timeout(Duration::from_millis(100), front.gone()), async move {
            tokio::task::yield_now().await;
            again.set_foreground(true);
        })
        .0
    });
    assert!(same.is_err(), "已經在前景再報一次前景，不算切換，不該叫醒");
    relay.set_foreground(false);
    rt.block_on(async { tokio::time::timeout(Duration::from_secs(2), front.gone()).await }).expect("切到背景要叫醒");
    relay.set_foreground(true);
    rt.block_on(async { tokio::time::timeout(Duration::from_secs(2), front.here()).await }).expect("回前景要叫醒");
}

#[test]
fn _8775_寫的一方停在改狀態和通知之間_看完狀態已經在等也不會被叫醒() {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let relay = phone();
    let mut front = Front::of(relay.clone());
    let (wait_stored, go) = stall(&relay.link.mid_turn);
    let setter = relay.clone();
    let back = std::thread::spawn(move || setter.set_foreground(true));
    wait_stored.recv_timeout(Duration::from_secs(5)).expect("改前景狀態要經過 turn_foreground");
    rt.block_on(front.here());
    let again = rt.block_on(async {
        tokio::join!(tokio::time::timeout(Duration::from_millis(300), front.gone()), async {
            tokio::task::yield_now().await;
            go.send(()).ok();
        })
        .0
    });
    back.join().unwrap();
    assert!(again.is_err(), "改狀態和通知之間被讀到：看完狀態後又被同一次切換叫醒，會多補收一次信、多重連一次");
}
