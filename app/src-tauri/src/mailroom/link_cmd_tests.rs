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

const COMMANDS: [(&str, bool, BellAction); 8] = [
    ("perm_req", true, BellAction::WakePerm),
    ("term_req", true, BellAction::WakeTerm),
    ("fp_show", true, BellAction::WakeFpShow),
    ("secret_req", false, BellAction::WakeSecret),
    ("acct_switch", false, BellAction::WakeAcctSwitch),
    ("view_req", false, BellAction::WakeView),
    ("acct_ask", true, BellAction::WakeAcctReport),
    ("screen_read", true, BellAction::WakeScreenRead),
];

pub(crate) struct Line {
    _rig: Rig,
    _far: Option<Server>,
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
    let (rig, far, bell_url) = match way {
        Way::Link => {
            let s = server(vec![token("tok-1")], once(vec![cmd(kind)])).await;
            (rig(&s.base, on(), pace()), Some(s), NO_BELL.to_string())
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
            (rig(NO_BELL, None, pace()), None, url)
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
    Line { _rig: rig, _far: far, ear }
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
    assert_eq!(Seen::Text(texts[0].clone()), hello("app"));
    assert_eq!(texts.split_off(1), vec![r#"{"v":1,"t":"resume","cursor":0}"#.to_string(), PING.to_string()], "沒帶序號的指令不算跳號，不多要一次補漏");
}

#[tokio::test]
async fn _8821_來問在線的指令_只叫醒在線回報_不當成門鈴_別的指令不叫醒它() {
    for (kinds, woke) in [(["presence_ask", "perm_req"], true), (["acct_ask", "perm_req"], false)] {
        let s = server(vec![token("tok-1")], once(kinds.map(cmd).to_vec())).await;
        let rig = rig(&s.base, on(), pace());
        let mut rings = listen(&rig);
        assert_eq!(next(&mut rings).await, Ring::Joined);
        if !woke {
            assert_eq!(next(&mut rings).await, scoped("acct_ask"));
        }
        assert_eq!(next(&mut rings).await, scoped("perm_req"), "來問在線的不再往下傳");
        let waked = futures_util::FutureExt::now_or_never(rig.relay.presence_wake.notified()).is_some();
        assert_eq!(waked, woke, "{kinds:?}");
    }
}

#[tokio::test]
async fn _6187_開新夥伴與夥伴操作從連線來_叫醒橋去領_不順便去問別種指令() {
    let s = server(vec![token("tok-1")], once(vec![cmd("partner_op"), cmd("launch")])).await;
    let rig = rig(&s.base, on(), pace());
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    for kind in ["partner_op", "launch"] {
        let ring = next(&mut rings).await;
        assert_eq!((ring_actions(&ring), bridge_pull(&ring)), (vec![], BridgePull::Full), "{kind}");
    }
}

#[tokio::test]
async fn _6222_6223_6224_六種指令_門鈴與連線兩條路徑都在秒級內叫醒對應的迴圈() {
    for way in Way::BOTH {
        for (kind, ..) in COMMANDS {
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
fn _8860_無畫面版的帳號切換_連線和沒帶種類的門鈴都叫得醒_別的指令與信不叫() {
    let rung = |ring: Ring| {
        let wake = tokio::sync::Notify::new();
        crate::bell::wake_acct(&ring, &wake);
        let woke = futures_util::FutureExt::now_or_never(wake.notified()).is_some();
        woke
    };
    for ring in [scoped("acct_switch"), Ring::Joined, Ring::Bell(BellKind::Legacy), scoped("something_new")] {
        assert!(rung(ring.clone()), "後台敲的門鈴沒帶種類，保底一小時才問一次，不能只靠連線：{ring:?}");
    }
    for ring in [Ring::Down, scoped("mail"), scoped("room"), scoped("roster"), scoped("perm_req"), scoped("view_req")] {
        assert!(!rung(ring.clone()), "{ring:?}");
    }
}

#[tokio::test]
async fn _6956_別台來問登入狀態_連線一叫就立刻回報一次_不等定時_別的指令與一般門鈴不會多回報() {
    let wake = Arc::new(tokio::sync::Notify::new());
    let (tx, mut reports) = mpsc::unbounded_channel();
    let waits = wake.clone();
    let task = tokio::spawn(async move {
        crate::acct_remote::report_loop_with(&waits, Duration::from_millis(1), Duration::from_secs(3600), move || {
            tx.send(()).ok();
            async { Ok::<(), String>(()) }
        })
        .await
    });
    next(&mut reports).await;
    for ring in [Ring::Joined, Ring::Down, Ring::Bell(BellKind::Legacy), scoped("mail"), scoped("acct_switch"), scoped("something_new")] {
        crate::bell::wake_acct_report(&ring, &wake);
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(reports.try_recv().is_err(), "只有來問的才多回報");
    let to = wake.clone();
    let _line = command(Way::Link, "acct_ask", move |ring| crate::bell::wake_acct_report(ring, &to)).await;
    next(&mut reports).await;
    task.abort();
}

#[tokio::test]
async fn _6956_當場問_旗標沒開一個請求都不送_開了才帶著問去讀() {
    let backend = FakeBackend::start(vec![]);
    let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
    assert_eq!(relay.acct_ask_signed("PC1", Some("token")).await.unwrap(), Value::Null);
    assert_eq!(backend.count("acct_list"), 0);
    let dir = tempfile::tempdir().unwrap();
    crate::settings::update_in::<crate::settings::NamesDoc, _>(dir.path(), |d| d.link_enabled = true).unwrap();
    let _run = start_with(relay.clone(), dir.path(), pace()).expect("旗標開了就啟動");
    relay.acct_ask_signed("PC1", Some("token")).await.ok();
    assert_eq!(backend.count("acct_list"), 1);
    assert!(relay.acct_ask_signed("PC1", None).await.is_err(), "沒登入不送");
    assert_eq!(backend.count("acct_list"), 1);
    assert_eq!(crate::relay::build_acct_ask_body("PC1").unwrap(), json!({"node": "PC1", "ask": true}));
    assert!(crate::relay::build_acct_ask_body("a b").is_err());
}

#[tokio::test]
async fn _9256_來問步驟與送來的步驟_各走各的_不當成門鈴() {
    let ask = json!({"v": 1, "t": "cmd", "kind": "doing_ask", "partner": "p_1", "to": "PHONE", "fresh": true});
    let steps = json!({"v": 1, "t": "doing", "node": "PC1", "partner": "p_2", "all": true, "runs": []});
    let s = server(vec![token("tok-1")], once(vec![ask.clone(), steps, cmd("perm_req")])).await;
    let rig = rig(&s.base, on(), pace());
    let (mut asks, mut news) = (rig.relay.link.doing.asks(), rig.relay.link.doing.news());
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    assert_eq!(next(&mut rings).await, scoped("perm_req"), "中間兩則不往下傳");
    assert_eq!(asks.recv().await.unwrap(), ask);
    assert_eq!(news.recv().await.unwrap(), json!({"up": true}));
    assert_eq!(news.recv().await.unwrap(), json!({"node": "PC1", "partner_id": "p_2", "all": true, "runs": []}));
}
