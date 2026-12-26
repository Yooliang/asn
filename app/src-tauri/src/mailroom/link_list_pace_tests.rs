use super::*;
use tokio::sync::watch;

struct Doorbell {
    url: String,
    cut: watch::Sender<u32>,
}

async fn doorbell() -> Doorbell {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let (cut, cuts) = watch::channel(0);
    tokio::spawn(async move {
        while let Ok((sock, _)) = listener.accept().await {
            let mut cuts = cuts.clone();
            cuts.borrow_and_update();
            tokio::spawn(async move {
                let Ok(mut ws) = tokio_tungstenite::accept_async(sock).await else { return };
                let Some(Ok(Message::Text(join))) = ws.next().await else { return };
                let join: Value = serde_json::from_str(join.as_str()).unwrap();
                ws.send(Message::text(crate::bell::tests::ok_reply(&join))).await.unwrap();
                tokio::select! {
                    _ = cuts.changed() => {}
                    _ = ws.next() => {}
                }
            });
        }
    });
    Doorbell { url, cut }
}

struct Screen {
    said: mpsc::UnboundedReceiver<Value>,
    rings: mpsc::UnboundedReceiver<Ring>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for Screen {
    fn drop(&mut self) {
        self.tasks.iter().for_each(|t| t.abort());
    }
}

impl Screen {
    fn of(far: &Far, bell_url: &str) -> Screen {
        let (say, said) = mpsc::unbounded_channel();
        let (ring, rings) = mpsc::unbounded_channel();
        let r = far.rig.relay.clone();
        let tell = r.link.polls.watch().tell(move |v| drop(say.send(v)));
        let ears = hear_with_bell(r.link.subscribe(), bell_url.into(), "relay-bell-abc".into(), move |up| r.link.polls.bell(up), move |heard| drop(ring.send(heard.clone())));
        Screen { said, rings, tasks: vec![tokio::spawn(tell), tokio::spawn(ears)] }
    }

    async fn until(&mut self, want: &Value) {
        while next(&mut self.said).await != *want {}
    }

    async fn heard_joined(&mut self) {
        while next(&mut self.rings).await != Ring::Joined {}
    }

    fn heard(&mut self) -> Vec<Ring> {
        std::iter::from_fn(|| self.rings.try_recv().ok()).collect()
    }
}

fn mail_only() -> Value {
    json!({"mail_ms": 600_000, "for_ms": 150_000, "pull": false})
}

fn with_list() -> Value {
    json!({"mail_ms": 600_000, "list_ms": 300_000, "for_ms": 150_000, "pull": false})
}

fn back(pull: bool) -> Value {
    json!({"mail_ms": null, "for_ms": 0, "pull": pull})
}

#[tokio::test]
async fn _8011_連線與門鈴都好才讓名單放慢_門鈴斷了立刻回快_收信照慢_接回來再放慢() {
    let mut far = far(slow_on(), false, quick()).await;
    let bell = doorbell().await;
    let mut screen = Screen::of(&far, &bell.url);
    screen.until(&with_list()).await;
    far.refilled().await;
    screen.heard();
    bell.cut.send_modify(|n| *n += 1);
    assert_eq!(next(&mut screen.said).await, mail_only());
    assert!(screen.heard().is_empty(), "門鈴斷掉本身不多叫醒任何迴圈");
    assert!(far.polls.is_slow() && !far.refilled().await, "收信照慢，也不補拉");
    assert_eq!(next(&mut screen.said).await, with_list(), "門鈴接回來就再放慢");
    *far.code.lock().unwrap() = Some(1000);
    assert_eq!(next(&mut screen.said).await, back(true));
}

#[tokio::test]
async fn _8011_連線自己送的接上不算門鈴接著() {
    let far = far(slow_on(), false, quick()).await;
    let mut screen = Screen::of(&far, NO_BELL);
    assert_eq!(next(&mut screen.said).await, mail_only());
    screen.heard_joined().await;
    far.rig.relay.link.ring(Ring::Joined);
    screen.heard_joined().await;
    quiet(&mut screen.said, 200).await;
}

#[tokio::test]
async fn _8011_手機進背景_名單也回原節奏但不補拉_回前景再放慢() {
    let mut far = far(slow_on(), true, quick()).await;
    let bell = doorbell().await;
    let mut screen = Screen::of(&far, &bell.url);
    far.rig.relay.set_foreground(true);
    screen.until(&with_list()).await;
    far.refilled().await;
    far.rig.relay.set_foreground(false);
    assert_eq!(next(&mut screen.said).await, back(false));
    bell.cut.send_modify(|n| *n += 1);
    quiet(&mut screen.said, 300).await;
    far.rig.relay.set_foreground(true);
    screen.until(&with_list()).await;
}

#[tokio::test]
async fn _8011_旗標沒開_門鈴接上斷掉都不對畫面說話_也不多叫醒迴圈() {
    for settings in [on(), None] {
        let far = far(settings.clone(), false, quick()).await;
        let bell = doorbell().await;
        let mut screen = Screen::of(&far, &bell.url);
        screen.heard_joined().await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        screen.heard();
        bell.cut.send_modify(|n| *n += 1);
        quiet(&mut screen.rings, 500).await;
        screen.heard_joined().await;
        quiet(&mut screen.said, 50).await;
        assert!(!far.polls.is_slow(), "{settings:?}");
    }
}
