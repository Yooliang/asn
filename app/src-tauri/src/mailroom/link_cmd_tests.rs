use super::*;
use crate::bell::tests::{fake_server, ok_reply};
use crate::view_poll::tests::FakeBackend;

pub(crate) static ACCT_WAKE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Way {
    Bell,
    Link,
}

impl Way {
    pub(crate) const BOTH: [Way; 2] = [Way::Bell, Way::Link];
}

const COMMANDS: [(&str, bool, BellAction); 6] = [
    ("perm_req", true, BellAction::WakePerm),
    ("term_req", true, BellAction::WakeTerm),
    ("fp_show", true, BellAction::WakeFpShow),
    ("secret_req", false, BellAction::WakeSecret),
    ("acct_switch", false, BellAction::WakeAcctSwitch),
    ("view_req", false, BellAction::WakeView),
];

pub(crate) struct Line {
    _rig: Rig,
    ear: tokio::task::JoinHandle<()>,
}

impl Drop for Line {
    fn drop(&mut self) {
        self.ear.abort();
    }
}

fn cmd(kind: &str) -> Value {
    json!({"v": 1, "t": "cmd", "kind": kind})
}

pub(crate) async fn command(way: Way, kind: &'static str, on_ring: impl Fn(&Ring) + Send + 'static) -> Line {
    let named = COMMANDS.iter().any(|(k, named, _)| *k == kind && *named);
    let (rig, bell_url) = match way {
        Way::Link => {
            let s = server(vec![token("tok-1")], once(vec![cmd(kind)])).await;
            (rig(&s.base, on(), pace()), NO_BELL.to_string())
        }
        Way::Bell => {
            let (url, _) = fake_server(move |v| {
                if v["event"] != "phx_join" {
                    return vec![];
                }
                let payload = if named { json!({ "kind": kind }) } else { json!({}) };
                vec![ok_reply(v), json!({"event": "broadcast", "topic": v["topic"], "payload": {"event": "bell", "payload": payload}}).to_string()]
            })
            .await;
            (rig(NO_BELL, None, pace()), url)
        }
    };
    let (tx, mut heard) = mpsc::unbounded_channel();
    let ear = tokio::spawn(hear(rig.relay.link.subscribe(), bell_url, "relay-bell-abc".into(), move |ring| {
        if let Ring::Bell(_) = ring {
            on_ring(ring);
            tx.send(()).ok();
        }
    }));
    next(&mut heard).await;
    Line { _rig: rig, ear }
}

pub(crate) async fn wake_by(way: Way, kind: &'static str, wake: Arc<tokio::sync::Notify>) -> Line {
    let mine = COMMANDS.into_iter().find(|(k, ..)| *k == kind).expect("有登記的指令").2;
    command(way, kind, move |ring| {
        if ring_actions(ring).contains(&mine) {
            wake.notify_one();
        }
    })
    .await
}

async fn woken(way: Way, kind: &'static str) -> Line {
    let wake = Arc::new(tokio::sync::Notify::new());
    let line = wake_by(way, kind, wake.clone()).await;
    tokio::time::timeout(Duration::from_secs(5), wake.notified()).await.unwrap_or_else(|_| panic!("{way:?} {kind}：五秒內要叫醒"));
    line
}

#[tokio::test]
async fn _6222_6223_6224_每種指令從連線來只叫醒自己那個迴圈_不收信_不動序號() {
    let frames = COMMANDS.iter().map(|(k, ..)| cmd(k)).chain([msg(1, "mail")]).collect();
    let mut s = server(vec![token("tok-1")], once(frames)).await;
    let rig = rig(&s.base, on(), Pace { core: LinkConfig { ping_ms: 300, ..pace().core }, ..pace() });
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    for (kind, _, mine) in COMMANDS {
        let ring = next(&mut rings).await;
        assert_eq!(ring_actions(&ring), vec![mine], "{kind}");
        assert_eq!(bridge_pull(&ring), BridgePull::None, "{kind} 不是信");
    }
    assert_eq!(next(&mut rings).await, scoped("mail"));
    let mut texts = vec![];
    while !texts.iter().any(|t: &String| t == PING) {
        if let Seen::Text(t) = next(&mut s.seen).await {
            texts.push(t);
        }
    }
    assert_eq!(texts, vec![r#"{"v":1,"t":"resume","cursor":0}"#.to_string(), PING.to_string()], "沒帶序號的指令不算跳號，不多要一次補漏");
}

#[tokio::test]
async fn _6222_6224_六種指令_門鈴與連線兩條路徑都在秒級內叫醒對應的迴圈() {
    for way in Way::BOTH {
        for (kind, ..) in COMMANDS {
            if way == Way::Bell && !matches!(kind, "perm_req" | "view_req") {
                continue;
            }
            woken(way, kind).await;
        }
    }
}

#[tokio::test]
async fn _6222_遠端密碼_叫醒後沒有本人登入就不問後台_登入了才問() {
    struct Nobody;
    impl crate::askpass::server::Confirmer for Nobody {
        fn ask(&self, _: crate::askpass::server::ConfirmRequest) -> crate::askpass::server::BoxFut<'_, crate::askpass::server::Verdict> {
            panic!("沒有請求就不該跳窗")
        }
    }
    for way in Way::BOTH {
        let backend = FakeBackend::start(vec![]);
        let relay = Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into());
        let _line = woken(way, "secret_req").await;
        let seen = crate::secret_remote::confirm::Seen::default();
        assert!(crate::secret_remote::confirm::run_round(&relay, None, &Nobody, &seen).await.is_err());
        assert_eq!(backend.count("secret_pending"), 0, "{way:?}");
        crate::secret_remote::confirm::run_round(&relay, Some("token"), &Nobody, &seen).await.unwrap();
        assert_eq!(backend.count("secret_pending"), 1, "{way:?}");
    }
}

#[test]
fn _6223_無畫面版只有指名帳號切換才叫醒_一般門鈴與接上時照舊等輪詢() {
    let rung = |ring: Ring| {
        let wake = tokio::sync::Notify::new();
        crate::bell::wake_acct(&ring, &wake);
        let woke = futures_util::FutureExt::now_or_never(wake.notified()).is_some();
        woke
    };
    assert!(rung(scoped("acct_switch")));
    for ring in [Ring::Joined, Ring::Down, Ring::Bell(BellKind::Legacy), scoped("mail"), scoped("perm_req"), scoped("something_new")] {
        assert!(!rung(ring.clone()), "{ring:?}");
    }
}
